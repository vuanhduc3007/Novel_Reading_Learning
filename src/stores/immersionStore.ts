import { create } from 'zustand';
import { db } from '../db/database';
import { loadHanViet } from '../features/immersion/hanVietData';
import { buildBookWordStats, buildStatsAhead, freeWordsOf, isCurrent } from '../features/immersion/wordStats';
import { markManyDirty, markSettingsChanged } from '../features/sync/localChanges';
import { isLearnable, rankUpcoming, wordFacts, WordMix } from '../features/immersion/chooseWords';
import { countUpcomingWords, UPCOMING_CHAPTERS, type UpcomingWord } from '../features/immersion/upcomingWords';
import { currentReadPosition, introducedIn, noteIntroduced, readMarks, type ReadingPosition, type ReadMarks } from '../features/immersion/exposureTracker';
import { activePairings, parsePairings, PAIRINGS_KEY, serializePairings, type Pairings } from '../features/immersion/pairings';
import { isCompound, matchWords, userPairingIndex, type HanVietData, type HanVietIndex, type WordMatch } from '../features/immersion/wordMatcher';
import type { BookWordStats, WordLearningStatus, WordProgress } from '../types';

/**
 * Vietnamese-first reading ("diglot weave").
 *
 * The learner reads the Vietnamese translation. A small set of Chinese words
 * appear in Chinese in place of their Vietnamese counterpart:
 *  - new words are useful ones that keep coming back in the next chapters to
 *    be read (see features/immersion/chooseWords.ts), and
 *    they appear only from the point where they were introduced (text read
 *    in earlier sessions never shows new words);
 *  - first with the Vietnamese meaning shown above them,
 *  - after HINT_EXPOSURES encounters only its first letters, for
 *    FADE_EXPOSURES more, then nothing: the reader recalls the meaning. A tap
 *    asks for it first and shows the answer second; "Nhớ đúng" speeds the word
 *    up, "Chưa nhớ" brings the hint back for a while (see answerRecall),
 *  - known after RECALL_STREAK encounters in a row recalled without a miss
 *    (or when the learner says so); known words stay in Chinese everywhere.
 * New words come a few per chapter (newWordsPerChapter). The learning size
 * also limits the words still shown with their meaning: a word being recalled
 * frees its slot, so new words keep coming.
 * Over time the text turns more and more Chinese at the learner's own pace.
 */

/** Encounters with the hint before it is removed (at most 3 count per chapter). */
export const HINT_EXPOSURES = 8;
/** Encounters after that showing only the first letters of the meaning. */
export const FADE_EXPOSURES = 6;
/** What a correct answer is worth, in encounters. */
export const RECALL_BONUS = 3;
/** Encounters in a row with the meaning hidden and not peeked at → known. */
export const RECALL_STREAK = 15;
/** After peeking at a hidden meaning, the meaning shows for this many encounters. */
const HINT_AGAIN_AFTER_PEEK = 3;
/** Words that occur fewer times in the book are not worth a learning slot. */
const MIN_OCCURRENCES = 3;
export const LEARNING_SIZES = [5, 10, 20, 40] as const;
const DEFAULT_LEARNING_SIZE = 10;
const RECAP_KEY = 'immersion-recap';

/**
 * New words introduced per chapter: a steady few instead of a burst followed
 * by chapters without any. The very first chapter of a learner gets double.
 */
export function newWordsPerChapter(size: number, firstChapter = false): number {
  return Math.max(1, Math.round(size / 5)) * (firstChapter ? 2 : 1);
}

/** How much of the meaning is shown above a woven word. */
export type HintStage = 'full' | 'letters' | 'none';

function readRecapEnabled(): boolean {
  try { return localStorage.getItem(RECAP_KEY) !== 'off'; } catch { return true; }
}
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
  /** The tapped element: the card closes when it moves (scrolling). */
  element?: HTMLElement;
  chapterIndex: number;
  /** The meaning was not visible in the text: ask for it before showing it. */
  quiz: boolean;
  /** Its hint was cut to the first letters here (see repeatedHint). */
  shortened?: boolean;
  revealed?: boolean;
}

/** What answering a recall question did. */
export type RecallResult = 'known' | 'counted' | 'repeated' | 'forgotten';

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
  upcoming: Map<string, UpcomingWord> | null;
  upcomingFrom: number;
  /** Statistics of those chapters only, while the book's are missing or outdated. */
  aheadStats: BookWordStats | null;
  /** Per-chapter read marks when this reading session started: text at or before them was read before. */
  sessionStart: ReadMarks | null;
  /** Where the reader came back to when it started. */
  resumedAt: ReadingPosition | null;
  /** Learning words chosen during this session, visible only after what had been read then. */
  visibleFrom: Map<string, ReadMarks>;
  /** Words met (seen woven in) before this session: shown everywhere, like known words. */
  metBefore: Set<string>;

  init: (bookId: string) => Promise<void>;
  /** The reader is now in this chapter: refresh the upcoming-word counts if needed. */
  setReadingChapter: (chapterIndex: number) => Promise<void>;
  setSessionStart: (marks: ReadMarks | null, resumedAt?: ReadingPosition | null) => void;
  rebuildStats: () => Promise<void>;
  setLearningSize: (size: number) => void;
  setStatus: (word: string, status: WordLearningStatus) => void;
  recordExposures: (words: string[]) => void;
  /** The meaning was needed: the hint comes back and the streak restarts. */
  peek: (word: string) => void;
  /**
   * The reader tried to recall the word and then checked. Remembered: worth
   * RECALL_BONUS encounters, once per word and chapter. Not remembered: like
   * peek; a known word goes back to learning.
   */
  answerRecall: (word: string, remembered: boolean, chapterIndex: number) => RecallResult;
  /** Whether a correct answer for this word still counts in this chapter. */
  canAnswer: (word: string, chapterIndex: number) => boolean;
  /** Words that became known in this visit, with the chapter it happened in. */
  graduated: Map<string, number>;
  /** Words whose meaning was asked for in this visit: their hint is not shortened (see repeatedHint). */
  asked: Set<string>;
  recapEnabled: boolean;
  setRecapEnabled: (enabled: boolean) => void;
  openCard: (card: OpenWordCard) => void;
  /** Show the meaning on an open quiz card. */
  revealCard: () => void;
  closeCard: () => void;
  showsHint: (word: string) => boolean;
  /** Re-read word progress from IndexedDB (after a sync). */
  reloadProgress: () => Promise<void>;
  reloadSettings: () => void;
  /** Pairings the reader made (讨厌 ↔ "chán ghét"); synced with the settings. */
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
/** Correct answers already counted ("book|chapter|word"), in this visit only. */
const answered = new Set<string>();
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

/** Rows from IndexedDB, plus changes made here that are not written yet. */
function withPending(rows: WordProgress[]): Map<string, WordProgress> {
  const progress = new Map(rows.map(row => [row.word, row]));
  for (const entry of pendingWrites.values()) {
    const stored = progress.get(entry.word);
    if (!stored || stored.updatedAt <= entry.updatedAt) progress.set(entry.word, entry);
  }
  return progress;
}

/** How much of the meaning a word being learned shows after `exposures` encounters. */
export function hintStage(exposures: number): HintStage {
  if (exposures < HINT_EXPOSURES) return 'full';
  return exposures < HINT_EXPOSURES + FADE_EXPOSURES ? 'letters' : 'none';
}

/**
 * The hint of a word already shown several times just above: one step less. A
 * new word keeps its first letters, one past that stage shows nothing.
 */
export function repeatedHint(stage: HintStage): HintStage {
  return stage === 'full' ? 'letters' : 'none';
}

function persist(entry: WordProgress) {
  pendingWrites.set(entry.word, entry);
  scheduleFlush();
}

/**
 * Known words, and the words being learned: those already started stay (so
 * nothing disappears mid-way); free slots go to the best words of the upcoming
 * chapters (rankUpcoming) that keep the mix balanced (WordMix), or to the
 * book's most frequent words while the chapters ahead are unknown. At most
 * `maxNew` words not met yet are included; those in `keep` (chosen before and
 * still ahead) come first, so a choice does not change before it is met.
 * `factsFrom` are the statistics that tell what kind of word each one is.
 */
export function computeSets(
  stats: BookWordStats | null,
  progress: Map<string, WordProgress>,
  size: number,
  upcoming: Map<string, UpcomingWord> | null = null,
  { maxNew = Infinity, keep, factsFrom = stats }: { maxNew?: number; keep?: Set<string>; factsFrom?: BookWordStats | null } = {},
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
  // A started word always stays in Chinese, but one still with its hint takes
  // a slot only while it occurs in the chapters ahead; otherwise rare words
  // would fill every slot.
  const ahead = (word: string) => (upcoming ? upcoming.has(word) : inBook.has(word));
  let slots = 0;
  const keepStarted = (word: string) => {
    if (learning.has(word) || !available(word)) return;
    learning.add(word);
    if (withHint(word) && ahead(word)) slots++;
  };
  for (const entry of progress.values()) {
    if (entry.status !== 'learning' || entry.exposures === 0) continue;
    if (!compound(entry.word)) keepStarted(entry.word);
    else for (const part of partsOf(entry.word)) keepStarted(part);
  }
  let added = 0;
  const full = () => slots >= size || added >= maxNew;
  if (full()) return { known, learning };
  const facts = wordFacts(factsFrom);
  const mix = new WordMix(facts);
  for (const word of known) mix.add(word, false);
  for (const word of learning) mix.add(word, withHint(word) && ahead(word));
  const addNew = (word: string) => {
    learning.add(word);
    mix.add(word, true);
    slots++;
    added++;
  };
  for (const word of keep ?? []) {
    if (full()) break;
    if (upcoming?.has(word) && !learning.has(word) && available(word)) addNew(word);
  }
  const candidates = (upcoming ? rankUpcoming(upcoming, facts) : words.filter(([, count]) => count >= MIN_OCCURRENCES).map(([word]) => word))
    .filter(word => !learning.has(word) && available(word) && isLearnable(word, facts, part => free.has(part), upcoming?.get(word)));
  // From the top again for every place: a word passed over because two of its
  // kind were just added may fit after the next one.
  while (!full()) {
    const next = candidates.findIndex(word => mix.allows(word));
    if (next < 0) break;
    addNew(candidates.splice(next, 1)[0]!);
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
  // Per chapter, so a word chosen while looking at a later chapter still shows
  // in the chapters before it.
  const readThen = state.visibleFrom.get(word)?.[chapter];
  return readThen === undefined || sentence > readThen;
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(item => b.has(item));

/**
 * computeSets with this chapter's allowance of new words, plus: a word that
 * becomes a learning word now is shown only from the current reading position
 * on, never in text already read. Unchanged sets keep their identity, so
 * nothing is matched or rendered again.
 */
function withSets(
  get: () => ImmersionState,
  stats: BookWordStats | null,
  progress: Map<string, WordProgress>,
  size: number,
  upcoming: Map<string, UpcomingWord> | null,
) {
  const { learning: before, known: knownBefore, visibleFrom, bookId, sessionStart, upcomingFrom } = get();
  // No new words until it is known where the reader is and what comes next.
  const introduced = bookId && upcoming ? introducedIn(bookId, upcomingFrom) : null;
  let maxNew = 0;
  if (introduced) {
    let started = 0;
    for (const entry of progress.values()) if (entry.exposures > 0 || entry.status === 'known') started++;
    maxNew = Math.max(0, newWordsPerChapter(size, started <= introduced.length) - introduced.length);
  }
  const aheadStats = isCurrent(stats) ? null : get().aheadStats;
  const sets = computeSets(stats ?? aheadStats, progress, size, upcoming, { maxNew, keep: before, factsFrom: aheadStats ?? stats });
  if (sameSet(sets.learning, before)) sets.learning = before;
  if (sameSet(sets.known, knownBefore)) sets.known = knownBefore;
  const here = bookId ? readMarks(bookId) : null;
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
  graduated: new Map(),
  asked: new Set(),
  recapEnabled: readRecapEnabled(),
  upcoming: null,
  upcomingFrom: -1,
  aheadStats: null,
  sessionStart: null,
  resumedAt: null,
  visibleFrom: new Map(),
  metBefore: new Set(),

  init: async (bookId) => {
    const session = ++initSession;
    if (get().bookId !== bookId) {
      // sessionStart/visibleFrom belong to the reader session (setSessionStart).
      set({ ready: false, bookId, stats: null, card: null, upcoming: null, upcomingFrom: -1, aheadStats: null });
    }
    const [{ data, index }, rows, stats] = await Promise.all([
      loadHanViet(),
      db.wordProgress.toArray(),
      db.wordStats.get(bookId),
    ]);
    if (session !== initSession) return;
    const progress = withPending(rows);
    set({ data, index, progress, metBefore: wordsMetBefore(progress), stats: stats ?? null, freeWords: freeWordsOf(stats?.words ?? []), ready: true, ...withSets(get, stats ?? null, progress, get().learningSize, get().upcoming) });
    const stale = !isCurrent(stats) || stats.words.length < 200 || Date.now() - stats.builtAt > STATS_MAX_AGE_MS;
    if (stale) await get().rebuildStats();
  },

  rebuildStats: async () => {
    const { bookId, statsBuilding } = get();
    if (!bookId || statsBuilding) return;
    set({ statsBuilding: true });
    try {
      const stats = await buildBookWordStats(bookId);
      if (get().bookId !== bookId) return;
      set({ stats, aheadStats: null, freeWords: freeWordsOf(stats.words), ...withSets(get, stats, get().progress, get().learningSize, get().upcoming) });
    } catch (error) {
      console.error('Failed to build word statistics', error);
    } finally {
      set({ statsBuilding: false });
      // Another book was opened meanwhile: its own build was skipped.
      const now = get();
      if (now.ready && now.bookId && now.bookId !== bookId && !now.stats) void now.rebuildStats();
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
    // "Bỏ qua" taken back: the word goes on where it was.
    const restored = status === 'learning' && previous?.status === 'ignored' && previous.exposures > 0;
    const entry: WordProgress = {
      word,
      status,
      // Learning again: started (so it keeps a slot) with the hint shown again.
      exposures: restored ? previous.exposures : status === 'learning' ? 1 : previous?.exposures ?? 0,
      streak: status === 'ignored' || restored ? streakOf(previous) : 0,
      updatedAt: Date.now(),
    };
    progress.set(word, entry);
    persist(entry);
    // A word the reader chose to learn again stays in Chinese where it is.
    const metBefore = status === 'learning' && !get().metBefore.has(word) ? new Set([...get().metBefore, word]) : get().metBefore;
    const asked = status === 'learning' ? new Set(get().asked).add(word) : get().asked;
    set({ progress, metBefore, asked, ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) });
  },

  recordExposures: (words) => {
    if (words.length === 0) return;
    const { learning } = get();
    let progress: Map<string, WordProgress> | null = null;
    const graduated: string[] = [];
    const met: string[] = [];
    let hintEnded = false;
    for (const word of words) {
      if (!learning.has(word)) continue;
      progress ??= new Map(get().progress);
      const previous = progress.get(word);
      const before = previous?.exposures ?? 0;
      if (before === 0) {
        met.push(word);
        if (!get().metBefore.has(word)) firstMetThisSession.add(word);
      }
      const exposures = before + 1;
      if (exposures === HINT_EXPOSURES) hintEnded = true;
      // Seen with the meaning hidden (peeking resets this): one more recall in a
      // row. A row synced from another device has no streak: it equals the
      // encounters past the hint (peeking lowers the encounters below it).
      const streak = before >= HINT_EXPOSURES ? streakOf(previous) + 1 : 0;
      const status: WordLearningStatus = streak >= RECALL_STREAK ? 'known' : 'learning';
      if (status === 'known') graduated.push(word);
      const entry: WordProgress = { word, status, exposures, streak, updatedAt: Date.now() };
      progress.set(word, entry);
      persist(entry);
    }
    if (!progress) return;
    const { bookId } = get();
    if (bookId) noteIntroduced(bookId, met);
    if (graduated.length > 0) {
      const chapter = (bookId && currentReadPosition(bookId)?.chapter) ?? -1;
      set({ graduated: new Map([...get().graduated, ...graduated.map((word): [string, number] => [word, Number(chapter)])]) });
    }
    // A word known, or past its full hint, may free a slot for a new one.
    set(graduated.length > 0 || hintEnded
      ? { progress, ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) }
      : { progress });
  },

  canAnswer: (word, chapterIndex) => !answered.has(`${get().bookId}|${chapterIndex}|${word}`),

  answerRecall: (word, remembered, chapterIndex) => {
    const { known, learning, canAnswer, bookId } = get();
    if (!remembered) {
      if (known.has(word)) {
        get().setStatus(word, 'learning');
        // Back with its hint for a few encounters, not from the beginning.
        const progress = new Map(get().progress);
        const entry: WordProgress = { word, status: 'learning', exposures: HINT_EXPOSURES - HINT_AGAIN_AFTER_PEEK, streak: 0, updatedAt: Date.now() };
        progress.set(word, entry);
        persist(entry);
        set({ progress, asked: new Set(get().asked).add(word) });
      } else get().peek(word);
      return 'forgotten';
    }
    const previous = get().progress.get(word);
    if (!learning.has(word) || !previous || previous.exposures < HINT_EXPOSURES || !canAnswer(word, chapterIndex)) return 'repeated';
    answered.add(`${bookId}|${chapterIndex}|${word}`);
    // Encounters and streak move together: other devices derive one from the
    // other (see streakOf).
    const streak = streakOf(previous) + RECALL_BONUS;
    const status: WordLearningStatus = streak >= RECALL_STREAK ? 'known' : 'learning';
    const entry: WordProgress = { word, status, exposures: previous.exposures + RECALL_BONUS, streak, updatedAt: Date.now() };
    const progress = new Map(get().progress).set(word, entry);
    persist(entry);
    if (status !== 'known') {
      set({ progress });
      return 'counted';
    }
    set({
      progress,
      graduated: new Map(get().graduated).set(word, chapterIndex),
      ...withSets(get, get().stats, progress, get().learningSize, get().upcoming),
    });
    return 'known';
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
    set({ progress, asked: new Set(get().asked).add(word) });
  },

  reloadProgress: async () => {
    const progress = withPending(await db.wordProgress.toArray());
    set({ progress, metBefore: wordsMetBefore(progress), ...withSets(get, get().stats, progress, get().learningSize, get().upcoming) });
  },

  setRecapEnabled: (enabled) => {
    try { localStorage.setItem(RECAP_KEY, enabled ? 'on' : 'off'); } catch { /* optional */ }
    markSettingsChanged();
    set({ recapEnabled: enabled });
  },

  reloadSettings: () => {
    set({ recapEnabled: readRecapEnabled() });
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
    if (upcoming && chapterIndex === upcomingFrom) return;
    const session = initSession;
    set({ upcomingFrom: chapterIndex });
    if (!isCurrent(get().stats)) {
      const aheadStats = await buildStatsAhead(bookId, chapterIndex, UPCOMING_CHAPTERS);
      if (session !== initSession || get().bookId !== bookId || get().upcomingFrom !== chapterIndex) return;
      set({ aheadStats, ...(get().stats ? {} : { freeWords: freeWordsOf(aheadStats.words) }) });
    }
    const free = get().freeWords;
    const counts = await countUpcomingWords(bookId, chapterIndex, index, word => free.has(word));
    if (session !== initSession || get().bookId !== bookId || get().upcomingFrom !== chapterIndex) return;
    set({ upcoming: counts, ...withSets(get, get().stats, get().progress, get().learningSize, counts) });
  },

  setSessionStart: (marks, resumedAt = null) => {
    // Everything met so far now counts as met before the new session.
    firstMetThisSession = new Set();
    set({ sessionStart: marks, resumedAt, visibleFrom: new Map(), metBefore: wordsMetBefore(get().progress), graduated: new Map(), asked: new Set() });
    if (marks) set(withSets(get, get().stats, get().progress, get().learningSize, get().upcoming));
  },

  openCard: (card) => {
    get().closeCard();
    // The letters left of the hint were not enough: show it in full again. (A
    // quiz card asks first; see closeCard.)
    const needed = card.shortened && !card.quiz && get().learning.has(card.word);
    set(needed ? { card, asked: new Set(get().asked).add(card.word) } : { card });
  },
  revealCard: () => {
    const { card } = get();
    if (card) set({ card: { ...card, revealed: true } });
  },
  closeCard: () => {
    const { card, learning } = get();
    if (!card) return;
    set({ card: null });
    // The meaning was looked at and no answer given: it was needed.
    if (card.quiz && card.revealed && learning.has(card.word)) get().peek(card.word);
  },

  showsHint: (word) => {
    const { learning, progress } = get();
    if (!learning.has(word)) return false;
    return (progress.get(word)?.exposures ?? 0) < HINT_EXPOSURES;
  },
}));
