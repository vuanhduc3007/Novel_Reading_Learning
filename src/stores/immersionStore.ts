import { create } from 'zustand';
import { db } from '../db/database';
import { loadHanViet } from '../features/immersion/hanVietData';
import { buildBookWordStats, freeWordsOf, STATS_VERSION } from '../features/immersion/wordStats';
import { markManyDirty, markSettingsChanged } from '../features/sync/localChanges';
import { countUpcomingWords } from '../features/immersion/upcomingWords';
import { currentReadPosition, type ReadingPosition, type ReadMarks } from '../features/immersion/exposureTracker';
import { activePairings, parsePairings, PAIRINGS_KEY, serializePairings, type Pairings } from '../features/immersion/pairings';
import { isCompound, matchWords, userPairingIndex, type HanVietData, type HanVietIndex, type WordMatch } from '../features/immersion/wordMatcher';
import type { BookWordStats, WordLearningStatus, WordProgress } from '../types';

/**
 * Vietnamese-first reading ("diglot weave").
 *
 * The learner reads the Vietnamese translation. A small set of Chinese words
 * appear in Chinese in place of their Vietnamese counterpart:
 *  - new words are the ones occurring most in the next chapters to be read,
 *    so they come back again and again right after being introduced, and
 *    they appear only from the point where they were introduced (text read
 *    in earlier sessions never shows new words);
 *  - first with the Vietnamese meaning shown above them,
 *  - after HINT_EXPOSURES encounters without it: the reader must recall the
 *    meaning (tap to peek; peeking brings the hint back for a while),
 *  - known after RECALL_STREAK encounters in a row recalled without peeking
 *    (or when the learner says so); known words stay in Chinese everywhere.
 * The learning size limits only the words still shown with their meaning: a
 * word being recalled frees its slot, so new words keep coming.
 * Over time the text turns more and more Chinese at the learner's own pace.
 */

/** Encounters with the hint before it is removed (at most 3 count per chapter). */
export const HINT_EXPOSURES = 8;
/** Encounters in a row with the meaning hidden and not peeked at → known. */
export const RECALL_STREAK = 15;
/** After peeking at a hidden meaning, the meaning shows for this many encounters. */
const HINT_AGAIN_AFTER_PEEK = 3;
/** Words that occur fewer times in the book are not worth a learning slot. */
const MIN_OCCURRENCES = 3;
export const LEARNING_SIZES = [5, 10, 20, 40] as const;
const DEFAULT_LEARNING_SIZE = 10;
const STATS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Pairings the reader made (see features/immersion/pairings.ts). */
function readPairings(): Pairings {
  try {
    return parsePairings(localStorage.getItem(PAIRINGS_KEY));
  } catch {
    return {};
  }
}

function savePairings(pairings: Pairings): void {
  try { localStorage.setItem(PAIRINGS_KEY, serializePairings(pairings)); } catch { /* still used this session */ }
  markSettingsChanged();
}

function readLearningSize(): number {
  try {
    const value = Number(localStorage.getItem('immersion-learning-size'));
    return (LEARNING_SIZES as readonly number[]).includes(value) ? value : DEFAULT_LEARNING_SIZE;
  } catch {
    return DEFAULT_LEARNING_SIZE;
  }
}

export interface OpenWordCard {
  word: string;
  /** Vietnamese span the word replaced in this sentence. */
  vi: string;
  kind: WordMatch['kind'];
  anchor: { x: number; y: number; width: number; height: number };
}

interface ImmersionState {
  ready: boolean;
  bookId: string | null;
  data: HanVietData | null;
  index: HanVietIndex | null;
  stats: BookWordStats | null;
  /** Free words of the book (see isCompound), from its word statistics. */
  freeWords: Set<string>;
  statsBuilding: boolean;
  progress: Map<string, WordProgress>;
  learningSize: number;
  /** Words currently being learned (shown in Chinese with/without hint). */
  learning: Set<string>;
  /** Known words: always shown in Chinese. */
  known: Set<string>;
  card: OpenWordCard | null;
  /** Word frequencies in the chapters about to be read, and where they start. */
  upcoming: Map<string, number> | null;
  upcomingFrom: number;
  /** Per-chapter read marks when this reading session started: text at or before them was read before. */
  sessionStart: ReadMarks | null;
  /** Learning words introduced during this session, visible only after this point. */
  visibleFrom: Map<string, ReadingPosition>;
  /** Words met (seen woven in) before this session: shown everywhere, like known words. */
  metBefore: Set<string>;

  init: (bookId: string) => Promise<void>;
  /** The reader is now in this chapter: refresh the upcoming-word counts if needed. */
  setReadingChapter: (chapterIndex: number) => Promise<void>;
  setSessionStart: (marks: ReadMarks | null) => void;
  rebuildStats: () => Promise<void>;
  setLearningSize: (size: number) => void;
  setStatus: (word: string, status: WordLearningStatus) => void;
  recordExposures: (words: string[]) => void;
  peek: (word: string) => void;
  openCard: (card: OpenWordCard) => void;
  closeCard: () => void;
  showsHint: (word: string) => boolean;
  /** Re-read word progress from IndexedDB (after a sync). */
  reloadProgress: () => Promise<void>;
  reloadSettings: () => void;
  /** Pairings the reader made (担心 ↔ "lo lắng"); synced with the settings. */
  pairings: Pairings;
  /** Lookup for MatchOptions.userLexicon. */
  userLexicon: (word: string) => string[][] | undefined;
  /** Remember that `word` is rendered as `vietnamese` in the translation. */
  addPairing: (word: string, vietnamese: string) => void;
  /** Forget the reader's pairing for `word` (it was wrong). */
  removePairing: (word: string) => void;
  /** Whether `word` pairs with part of this sentence's translation. */
  pairsInSentence: (word: string, chinese: string, vietnamese: string) => boolean;
}

let initSession = 0;
// Words whose first encounter happened in this reading session: they stay
// limited to text after where they were introduced, even after a reload.
let firstMetThisSession = new Set<string>();

function wordsMetBefore(progress: Map<string, WordProgress>): Set<string> {
  const met = new Set<string>();
  for (const entry of progress.values()) {
    if (entry.exposures > 0 && !firstMetThisSession.has(entry.word)) met.add(entry.word);
  }
  return met;
}
let pendingWrites = new Map<string, WordProgress>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function writePending(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const rows = [...pendingWrites.values()];
  if (rows.length === 0) return Promise.resolve();
  pendingWrites = new Map();
  return db.wordProgress.bulkPut(rows)
    .then(() => markManyDirty('word', rows.map(row => row.word)))
    .catch(error => console.error('Failed to save word progress', error));
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => void writePending(), 2000);
}

/**
 * Save word progress changed in the last two seconds now (the page is being
 * left: a mobile browser freezes it right away, and "Đã thuộc" would be lost).
 */
export function flushWordProgress(): Promise<void> {
  return writePending();
}

/** Streak of an entry; rows synced from another device carry none (see recordExposures). */
export function streakOf(entry: WordProgress | undefined): number {
  if (!entry) return 0;
  return entry.streak ?? Math.max(0, entry.exposures - HINT_EXPOSURES);
}

function persist(entry: WordProgress) {
  pendingWrites.set(entry.word, entry);
  scheduleFlush();
}

/**
 * Known words, and the words being learned: those already started stay (so
 * nothing disappears mid-way); free slots go to the words that occur most in
 * the upcoming chapters, then to the book's most frequent words.
 */
export function computeSets(
  stats: BookWordStats | null,
  progress: Map<string, WordProgress>,
  size: number,
  upcoming: Map<string, number> | null = null,
) {
  // Compounds (古月方源 = 古月 + 方源) are never words to learn; one marked
  // known or started before this rule counts for its parts.
  const free = freeWordsOf(stats?.words ?? []);
  const compound = (word: string) => isCompound(word, part => free.has(part));
  const partsOf = (word: string) => {
    const chars = Array.from(word);
    return [chars.slice(0, 2).join(''), chars.slice(2).join('')];
  };
  const known = new Set<string>();
  for (const entry of progress.values()) {
    if (entry.status !== 'known') continue;
    if (!compound(entry.word)) known.add(entry.word);
    else for (const part of partsOf(entry.word)) if (progress.get(part)?.status !== 'ignored') known.add(part);
  }
  const learning = new Set<string>();
  const available = (word: string) => {
    const status = progress.get(word)?.status;
    return status !== 'known' && status !== 'ignored' && !known.has(word) && !compound(word);
  };
  const words = stats?.words ?? [];
  const inBook = new Set(words.map(([word]) => word));
  // `size` limits the new words, those still shown with their meaning (green).
  // A word past that stage stays in Chinese until it is known but no longer
  // takes a slot, so new words keep coming while older ones are being
  // recalled.
  const withHint = (word: string) => (progress.get(word)?.exposures ?? 0) < HINT_EXPOSURES;
  // A started word still with its hint keeps its slot only while it occurs in
  // the chapters ahead; otherwise rare words would fill every slot. Its
  // progress is kept and it comes back when it occurs again.
  const ahead = (word: string) => (upcoming ? (upcoming.get(word) ?? 0) > 0 : inBook.has(word));
  let slots = 0;
  const keepStarted = (word: string) => {
    if (learning.has(word) || !available(word)) return;
    if (!withHint(word)) learning.add(word);
    else if (ahead(word)) {
      learning.add(word);
      slots++;
    }
  };
  for (const entry of progress.values()) {
    if (entry.status !== 'learning' || entry.exposures === 0) continue;
    if (!compound(entry.word)) keepStarted(entry.word);
    else for (const part of partsOf(entry.word)) keepStarted(part);
  }
  const addNew = (word: string) => {
    if (learning.has(word) || !available(word)) return;
    learning.add(word);
    slots++;
  };
  if (upcoming) {
    const soon = [...upcoming].filter(([, count]) => count >= MIN_OCCURRENCES).sort((a, b) => b[1] - a[1]);
    for (const [word] of soon) {
      if (slots >= size) break;
      addNew(word);
    }
  }
  for (const [word, count] of words) {
    if (slots >= size) break;
    if (count < MIN_OCCURRENCES) break;
    addNew(word);
  }
  return { known, learning };
}

/**
 * Whether `word` is shown in Chinese at (chapter, sentence). Known words and
 * words already met in earlier sessions: everywhere, so the same word never
 * shows in Chinese in one sentence and in Vietnamese in the one above. Words
 * new in this session: only in text not read before, and only from the
 * position where the word was introduced.
 */
export function canWeave(
  word: string,
  chapter: number,
  sentence: number,
  state: Pick<ImmersionState, 'known' | 'learning' | 'visibleFrom' | 'sessionStart'> & { metBefore?: Set<string> },
): boolean {
  if (state.known.has(word)) return true;
  if (!state.learning.has(word)) return false;
  if (state.metBefore?.has(word)) return true;
  const readBefore = state.sessionStart?.[chapter];
  if (readBefore !== undefined && sentence <= readBefore) return false;
  const from = state.visibleFrom.get(word);
  return !from || chapter > from.chapter || (chapter === from.chapter && sentence > from.sentence);
}

/**
 * computeSets, plus: a word that becomes a learning word now is shown only
 * from the current reading position on, never in text already read.
 */
function withSets(
  get: () => ImmersionState,
  stats: BookWordStats | null,
  progress: Map<string, WordProgress>,
  size: number,
  upcoming: Map<string, number> | null,
) {
  const sets = computeSets(stats, progress, size, upcoming);
  const { learning: before, visibleFrom, bookId, sessionStart } = get();
  const here = bookId ? currentReadPosition(bookId) : null;
  let nextVisible = visibleFrom;
  if (here && sessionStart) {
    for (const word of sets.learning) {
      if (before.has(word) || visibleFrom.has(word)) continue;
      if (nextVisible === visibleFrom) nextVisible = new Map(visibleFrom);
      nextVisible.set(word, here);
    }
  }
  return { ...sets, visibleFrom: nextVisible };
}

export const useImmersionStore = create<ImmersionState>((set, get) => ({
  ready: false,
  bookId: null,
  data: null,
  index: null,
  stats: null,
  freeWords: new Set(),
  statsBuilding: false,
  progress: new Map(),
  learningSize: readLearningSize(),
  pairings: readPairings(),
  userLexicon: userPairingIndex(activePairings(readPairings())),
  learning: new Set(),
  known: new Set(),
  card: null,
  upcoming: null,
  upcomingFrom: -1,
  sessionStart: null,
  visibleFrom: new Map(),
  metBefore: new Set(),

  init: async (bookId) => {
    const session = ++initSession;
    if (get().bookId !== bookId) {
      // sessionStart/visibleFrom belong to the reader session (setSessionStart).
      set({ ready: false, bookId, stats: null, card: null, upcoming: null, upcomingFrom: -1 });
    }
    const [{ data, index }, rows, stats] = await Promise.all([
      loadHanViet(),
      db.wordProgress.toArray(),
      db.wordStats.get(bookId),
    ]);
    if (session !== initSession) return;
    const progress = new Map(rows.map(row => [row.word, row]));
    set({ data, index, progress, metBefore: wordsMetBefore(progress), stats: stats ?? null, freeWords: freeWordsOf(stats?.words ?? []), ready: true, ...withSets(get, stats ?? null, progress, get().learningSize, get().upcoming) });
    const stale = !stats || stats.version !== STATS_VERSION || stats.words.length < 200 || Date.now() - stats.builtAt > STATS_MAX_AGE_MS;
    if (stale) await get().rebuildStats();
  },

  rebuildStats: async () => {
    const { bookId, statsBuilding } = get();
    if (!bookId || statsBuilding) return;
    const session = initSession;
    set({ statsBuilding: true });
    try {
      const stats = await buildBookWordStats(bookId);
      if (session !== initSession || get().bookId !== bookId) return;
      set({ stats, freeWords: freeWordsOf(stats.words), ...withSets(get, stats, get().progress, get().learningSize, get().upcoming) });
    } catch (error) {
      console.error('Failed to build word statistics', error);
    } finally {
      if (session === initSession) set({ statsBuilding: false });
    }
  },

  setLearningSize: (size) => {
    if (!(LEARNING_SIZES as readonly number[]).includes(size)) return;
    try { localStorage.setItem('immersion-learning-size', String(size)); } catch { /* optional */ }
    markSettingsChanged();
    const { stats, progress } = get();
    set({ learningSize: size, ...withSets(get, stats, progress, size, get().upcoming) });
  },

  setStatus: (word, status) => {
    const progress = new Map(get().progress);
    const previous = progress.get(word);
    const entry: WordProgress = {
      word,
      status,
      // Learning again: started (so it keeps a slot) with the hint shown again.
      exposures: status === 'learning' ? 1 : previous?.exposures ?? 0,
      streak: 0,
      updatedAt: Date.now(),
    };
    progress.set(word, entry);
    persist(entry);
    // A word the reader chose to learn again stays in Chinese where it is.
    const metBefore = status === 'learning' && !get().metBefore.has(word) ? new Set([...get().metBefore, word]) : get().metBefore;
    set({ progress, metBefore, ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) });
  },

  recordExposures: (words) => {
    if (words.length === 0) return;
    const { learning } = get();
    let progress: Map<string, WordProgress> | null = null;
    let graduated = false;
    for (const word of words) {
      if (!learning.has(word)) continue;
      progress ??= new Map(get().progress);
      const previous = progress.get(word);
      const before = previous?.exposures ?? 0;
      if (before === 0 && !get().metBefore.has(word)) firstMetThisSession.add(word);
      const exposures = before + 1;
      // Seen with the meaning hidden (peeking resets this): one more recall in a
      // row. A row synced from another device has no streak: it equals the
      // encounters past the hint (peeking lowers the encounters below it).
      const streak = before >= HINT_EXPOSURES ? streakOf(previous) + 1 : 0;
      const status: WordLearningStatus = streak >= RECALL_STREAK ? 'known' : 'learning';
      if (status === 'known') graduated = true;
      const entry: WordProgress = { word, status, exposures, streak, updatedAt: Date.now() };
      progress.set(word, entry);
      persist(entry);
    }
    if (!progress) return;
    set(graduated
      ? { progress, ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) }
      : { progress });
  },

  peek: (word) => {
    const previous = get().progress.get(word);
    if (!previous || previous.status !== 'learning' || previous.exposures < HINT_EXPOSURES) return;
    const progress = new Map(get().progress);
    const entry: WordProgress = {
      ...previous,
      exposures: HINT_EXPOSURES - HINT_AGAIN_AFTER_PEEK,
      streak: 0,
      updatedAt: Date.now(),
    };
    progress.set(word, entry);
    persist(entry);
    set({ progress });
  },

  reloadProgress: async () => {
    const rows = await db.wordProgress.toArray();
    const progress = new Map(rows.map(row => [row.word, row]));
    // Changes made here in the last two seconds are not written yet.
    for (const entry of pendingWrites.values()) {
      const stored = progress.get(entry.word);
      if (!stored || stored.updatedAt <= entry.updatedAt) progress.set(entry.word, entry);
    }
    set({ progress, metBefore: wordsMetBefore(progress), ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) });
  },

  reloadSettings: () => {
    const size = readLearningSize();
    if (size !== get().learningSize) set({ learningSize: size, ...withSets(get, get().stats, get().progress, size, get().upcoming) });
    const pairings = readPairings();
    if (serializePairings(pairings) !== serializePairings(get().pairings)) set({ pairings, userLexicon: userPairingIndex(activePairings(pairings)) });
  },

  addPairing: (word, vietnamese) => {
    const rendering = vietnamese.trim().toLowerCase();
    if (!word || !rendering) return;
    const current = get().pairings[word]?.v.split('|').filter(Boolean) ?? [];
    if (current.includes(rendering)) return;
    const pairings = { ...get().pairings, [word]: { v: [...current, rendering].join('|'), t: Date.now() } };
    savePairings(pairings);
    set({ pairings, userLexicon: userPairingIndex(activePairings(pairings)) });
  },

  removePairing: (word) => {
    if (!get().pairings[word]?.v) return;
    const pairings = { ...get().pairings, [word]: { v: '', t: Date.now() } };
    savePairings(pairings);
    set({ pairings, userLexicon: userPairingIndex(activePairings(pairings)) });
  },

  pairsInSentence: (word, chinese, vietnamese) => {
    const { index, userLexicon } = get();
    if (!index || !chinese.includes(word)) return false;
    return matchWords(chinese, vietnamese, index, { prefer: w => w === word, userLexicon }).some(match => match.zh === word);
  },

  setReadingChapter: async (chapterIndex) => {
    const { bookId, index, upcomingFrom, upcoming } = get();
    if (!bookId || !index || chapterIndex < 0) return;
    // Recount when the reader has moved a few chapters (or jumped).
    if (upcoming && chapterIndex >= upcomingFrom && chapterIndex < upcomingFrom + 3) return;
    const session = initSession;
    set({ upcomingFrom: chapterIndex });
    const free = get().freeWords;
    const counts = await countUpcomingWords(bookId, chapterIndex, index, word => free.has(word));
    if (session !== initSession || get().bookId !== bookId || get().upcomingFrom !== chapterIndex) return;
    set({ upcoming: counts, ...withSets(get, get().stats, get().progress, get().learningSize, counts) });
  },

  setSessionStart: (marks) => {
    // Everything met so far now counts as met before the new session.
    firstMetThisSession = new Set();
    set({ sessionStart: marks, visibleFrom: new Map(), metBefore: wordsMetBefore(get().progress) });
  },

  openCard: (card) => set({ card }),
  closeCard: () => set({ card: null }),

  showsHint: (word) => {
    const { learning, progress } = get();
    if (!learning.has(word)) return false;
    return (progress.get(word)?.exposures ?? 0) < HINT_EXPOSURES;
  },
}));
