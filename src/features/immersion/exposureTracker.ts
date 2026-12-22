import { db } from '../../db/database';
import type { ExposureMark } from '../../types';

/**
 * Decides which sightings of a word count as a new encounter.
 *
 * Only text read for the first time counts: each book keeps, per chapter, the
 * furthest sentence whose words were counted, and anything at or before it
 * (re-reading, the screen shown again when resuming) is ignored. Marks are per
 * chapter, so looking at a later chapter (contents, a bookmark) does not make
 * the chapters in between count as read. Within one chapter a word counts at
 * most MAX_PER_CHAPTER times, so learning comes from encounters spread over
 * many chapters rather than one page. Both survive reloads.
 */

export const MAX_PER_CHAPTER = 3;
const SAVE_DELAY_MS = 1000;
/** Per-word counts are kept for this many chapters (the most recently read). */
const COUNTED_CHAPTERS_KEPT = 6;

let bookId: string | null = null;
let mark: ExposureMark | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Marks saved before per-chapter tracking had one furthest position for the book. */
function normalize(stored: ExposureMark | undefined): ExposureMark {
  if (stored && stored.read && stored.counts && stored.last) {
    return { read: { ...stored.read }, counts: { ...stored.counts }, introduced: { ...stored.introduced }, last: { ...stored.last } };
  }
  const legacy = stored as unknown as { chapter?: number; sentence?: number; counts?: Record<string, number> } | undefined;
  if (legacy && typeof legacy.chapter === 'number' && legacy.chapter >= 0) {
    return {
      read: { [legacy.chapter]: legacy.sentence ?? -1 },
      counts: { [legacy.chapter]: legacy.counts ?? {} },
      last: { chapter: legacy.chapter, sentence: legacy.sentence ?? -1 },
    };
  }
  return { read: {}, counts: {}, last: { chapter: -1, sentence: -1 } };
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  const id = bookId;
  const snapshot = mark;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (id && snapshot) void db.books.update(id, { exposureMark: snapshot }).catch(() => undefined);
  }, SAVE_DELAY_MS);
}

/** Flush a pending save (e.g. when leaving the reader or the page). */
export function flushExposureMark(): void {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  if (bookId && mark) void db.books.update(bookId, { exposureMark: mark }).catch(() => undefined);
}

/**
 * Start counting for a book. Up to the position the reader resumes at, the
 * resumed chapter was read already (possibly on another device).
 */
export async function startExposureTracking(id: string): Promise<void> {
  flushExposureMark();
  bookId = id;
  mark = null;
  const book = await db.books.get(id);
  if (bookId !== id || !book) return;
  const current = normalize(book.exposureMark);
  const resumeChapter = book.lastReadChapterIndex ?? 0;
  const resumeSentence = book.lastReadSentenceId ? (await db.sentences.get(book.lastReadSentenceId))?.index ?? 0 : 0;
  if (bookId !== id) return;
  current.read[resumeChapter] = Math.max(current.read[resumeChapter] ?? -1, resumeSentence);
  current.last = { chapter: resumeChapter, sentence: resumeSentence };
  mark = current;
}

export function stopExposureTracking(): void {
  flushExposureMark();
  bookId = null;
  mark = null;
}

/**
 * A sentence at (chapter, sentence) of the tracked book was seen with these
 * words woven in. Returns the words that count as a new encounter.
 */
export function countEncounters(forBookId: string, chapter: number, sentence: number, words: string[]): string[] {
  if (forBookId !== bookId || !mark) return [];
  if (sentence <= (mark.read[chapter] ?? -1)) return [];
  const chapterCounts = { ...(mark.counts[chapter] ?? {}) };
  const counted: string[] = [];
  for (const word of new Set(words)) {
    const seen = chapterCounts[word] ?? 0;
    if (seen >= MAX_PER_CHAPTER) continue;
    chapterCounts[word] = seen + 1;
    counted.push(word);
  }
  const counts = { ...mark.counts, [chapter]: chapterCounts };
  const kept = Object.keys(counts).map(Number).sort((a, b) => Math.abs(a - chapter) - Math.abs(b - chapter));
  const introduced = { ...mark.introduced };
  for (const old of kept.slice(COUNTED_CHAPTERS_KEPT)) {
    delete counts[old];
    delete introduced[old];
  }
  mark = { read: { ...mark.read, [chapter]: sentence }, counts, introduced, last: { chapter, sentence } };
  scheduleSave();
  return counted;
}

/** These words were just met for the first time, at the current position. */
export function noteIntroduced(forBookId: string, words: string[]): void {
  if (forBookId !== bookId || !mark || words.length === 0) return;
  const { chapter } = mark.last;
  const before = mark.introduced?.[chapter] ?? [];
  mark = { ...mark, introduced: { ...mark.introduced, [chapter]: [...new Set([...before, ...words])] } };
  scheduleSave();
}

/** Words met for the first time in this chapter (null before tracking starts). */
export function introducedIn(forBookId: string, chapter: number): string[] | null {
  if (forBookId !== bookId || !mark) return null;
  return mark.introduced?.[chapter] ?? [];
}

export interface ReadingPosition {
  chapter: number;
  sentence: number;
}

/** Furthest sentence read per chapter (chapter index → sentence index). */
export type ReadMarks = Record<number, number>;

/** Where words were last counted in the tracked book (null before tracking starts). */
export function currentReadPosition(forBookId: string): ReadingPosition | null {
  if (forBookId !== bookId || !mark) return null;
  return { ...mark.last };
}

/** A copy of the per-chapter read marks (text at or before them was read). */
export function readMarks(forBookId: string): ReadMarks | null {
  if (forBookId !== bookId || !mark) return null;
  return { ...mark.read };
}

export function isAfterPosition(chapter: number, sentence: number, position: ReadingPosition): boolean {
  return chapter > position.chapter || (chapter === position.chapter && sentence > position.sentence);
}

/** Test helper. */
export function exposureMarkForTests(): ExposureMark | null {
  return mark;
}
