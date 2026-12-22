import { db } from '../../db/database';
import { hintStage, streakOf } from '../../stores/immersionStore';
import type { WordProgress } from '../../types';
import { loadHanViet } from '../immersion/hanVietData';
import { readingUnits } from '../immersion/readingUnits';
import { matchWords, type HanVietIndex } from '../immersion/wordMatcher';

export type WordGroup = 'new' | 'recalling' | 'known' | 'ignored';

/** The group a word belongs to (null: not met yet). */
export function groupOf(entry: WordProgress): WordGroup | null {
  if (entry.status === 'known') return 'known';
  if (entry.status === 'ignored') return 'ignored';
  if (entry.exposures === 0) return null;
  return hintStage(entry.exposures) === 'full' ? 'new' : 'recalling';
}

/** Words by group: closest to being known first, then the latest met. */
export function groupWords(rows: WordProgress[]): Record<WordGroup, WordProgress[]> {
  const groups: Record<WordGroup, WordProgress[]> = { new: [], recalling: [], known: [], ignored: [] };
  for (const row of rows) {
    const group = groupOf(row);
    if (group) groups[group].push(row);
  }
  for (const list of Object.values(groups)) list.sort((a, b) => b.updatedAt - a.updatedAt);
  groups.recalling.sort((a, b) => streakOf(b) - streakOf(a) || b.updatedAt - a.updatedAt);
  return groups;
}

/** The usual Vietnamese rendering of each word, from the books' statistics. */
export async function loadMeanings(): Promise<Map<string, string>> {
  const [allStats, books] = await Promise.all([db.wordStats.toArray(), db.books.toArray()]);
  const opened = new Map(books.map(book => [book.id, book.lastOpenedAt ?? 0]));
  const meanings = new Map<string, string>();
  // The book opened last wins.
  allStats.sort((a, b) => (opened.get(a.bookId) ?? 0) - (opened.get(b.bookId) ?? 0));
  for (const stats of allStats) for (const [word, , meaning] of stats.words) if (meaning) meanings.set(word, meaning);
  // No statistics on this device yet (words synced from another one), or the
  // book was deleted: the usual rendering, or the Hán-Việt reading.
  const missing = (await db.wordProgress.toCollection().primaryKeys()).map(String).filter(word => !meanings.has(word));
  if (missing.length > 0) {
    const loaded = await loadHanViet().catch(() => null);
    for (const word of loaded ? missing : []) {
      const lexicon = loaded!.data.lexicon[word]?.split('|')[0];
      const readings = Array.from(word).map(char => loaded!.data.readings[char]?.split('|')[0]);
      const meaning = lexicon ?? (readings.every(Boolean) ? readings.join(' ') : '');
      if (meaning) meanings.set(word, meaning);
    }
  }
  return meanings;
}

export interface ExampleSentence {
  chinese: string;
  vietnamese: string;
  /** Span of `vietnamese` that translates the word. */
  from: number;
  to: number;
}

/** How many chapters back from the reading position to look for an example. */
const EXAMPLE_CHAPTERS = 12;

/** The latest sentence read that contains the word and its translation. */
export async function findExample(
  word: string,
  index: HanVietIndex,
  userLexicon?: (word: string) => string[][] | undefined,
): Promise<ExampleSentence | null> {
  const books = (await db.books.toArray()).sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
  for (const book of books.slice(0, 3)) {
    const last = book.lastReadChapterIndex ?? 0;
    const resume = book.lastReadSentenceId ? await db.sentences.get(book.lastReadSentenceId) : undefined;
    const chapters = await db.chapters
      .where('[bookId+index]')
      .between([book.id, Math.max(0, last - EXAMPLE_CHAPTERS + 1)], [book.id, last], true, true)
      .toArray();
    for (const chapter of chapters.sort((a, b) => b.index - a.index)) {
      const sentences = await db.sentences
        .where('[chapterId+index]')
        .between([chapter.id, -Infinity], [chapter.id, Infinity])
        .toArray();
      const units = readingUnits(sentences);
      for (let at = units.length - 1; at >= 0; at--) {
        const unit = units[at]!;
        if (!unit.vietnamese || !unit.chinese.includes(word)) continue;
        // Nothing from ahead of the reader.
        if (chapter.index === last && (!resume || unit.sentence.index > resume.index)) continue;
        const match = matchWords(unit.chinese, unit.vietnamese, index, { prefer: w => w === word, userLexicon }).find(item => item.zh === word);
        if (match) return { chinese: unit.chinese, vietnamese: unit.vietnamese, from: match.viStart, to: match.viEnd };
      }
    }
  }
  return null;
}
