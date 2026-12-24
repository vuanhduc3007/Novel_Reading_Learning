import { db } from '../../db/database';
import type { BookWordStats, Sentence, WordKind } from '../../types';
import { loadHanViet } from './hanVietData';
import { readingUnits } from './readingUnits';
import { yieldToMain } from '../../utils/yieldToMain';
import { isCompound, matchWords, type HanVietIndex } from './wordMatcher';

const MAX_WORDS = 3000;
/** Bump when the counting changes: stored statistics are then rebuilt. */
export const STATS_VERSION = 3;
/** A word of 2+ characters seen on its own this often is a free word (see isCompound). */
export const FREE_WORD_MIN = 5;

/** Free words of a book: multi-character words that occur on their own. */
export function freeWordsOf(words: Iterable<[string, number, ...unknown[]]>): Set<string> {
  const free = new Set<string>();
  for (const [word, count] of words) if (count >= FREE_WORD_MIN && Array.from(word).length >= 2) free.add(word);
  return free;
}

/** A name: this often capitalized syllable by syllable in the middle of a sentence… */
const NAME_SHARE = 0.8;
/** …in at least this many sightings. */
const NAME_MIN = 3;

interface Counted {
  count: number;
  renderings: Map<string, number>;
  /** Sightings matched by the Hán-Việt reading. */
  hanViet: number;
  /** Sightings inside a sentence, where a capital letter means a name. */
  inside: number;
  capitalized: number;
}

const newEntry = (): Counted => ({ count: 0, renderings: new Map(), hanViet: 0, inside: 0, capitalized: 0 });

const SENTENCE_START = /(^|[.!?…:“”"‘’'«»\-–—])\s*$/u;

function kindOf(word: string, entry: Counted): WordKind {
  if (entry.hanViet * 2 < entry.count) return 'native';
  const name = Array.from(word).length >= 2 && entry.inside >= NAME_MIN && entry.capitalized >= NAME_SHARE * entry.inside;
  return name ? 'name' : 'hanviet';
}

/** Accumulates word occurrences across chapters. */
export class WordCounter {
  private readonly counts = new Map<string, Counted>();

  private entryOf(word: string): Counted {
    let entry = this.counts.get(word);
    if (!entry) {
      entry = newEntry();
      this.counts.set(word, entry);
    }
    return entry;
  }

  addSentences(sentences: Sentence[], index: HanVietIndex): void {
    for (const unit of readingUnits(sentences)) {
      if (!unit.vietnamese) continue;
      for (const match of matchWords(unit.chinese, unit.vietnamese, index)) {
        const entry = this.entryOf(match.zh);
        entry.count++;
        if (match.kind === 'hanviet') entry.hanViet++;
        if (!SENTENCE_START.test(unit.vietnamese.slice(Math.max(0, match.viStart - 4), match.viStart))) {
          entry.inside++;
          if (match.vi.split(/\s+/).every(syllable => /^\p{Lu}/u.test(syllable))) entry.capitalized++;
        }
        const rendering = match.vi.toLowerCase();
        entry.renderings.set(rendering, (entry.renderings.get(rendering) ?? 0) + 1);
      }
    }
  }

  toStats(bookId: string): BookWordStats {
    // A compound (古月方源 = 古月 + 方源) is two words: its occurrences count
    // for each part, and it is never offered as a word to learn.
    const free = freeWordsOf([...this.counts].map(([word, entry]): [string, number] => [word, entry.count]));
    for (const [word, entry] of [...this.counts]) {
      if (!isCompound(word, w => free.has(w))) continue;
      this.counts.delete(word);
      const chars = Array.from(word);
      const parts = [chars.slice(0, 2).join(''), chars.slice(2).join('')];
      for (const part of parts) {
        const target = this.entryOf(part);
        target.count += entry.count;
        target.hanViet += entry.hanViet;
      }
    }
    const words = [...this.counts]
      .map(([word, entry]): [string, number, string, WordKind] => {
        const rendering = [...entry.renderings].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
        return [word, entry.count, rendering, kindOf(word, entry)];
      })
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_WORDS);
    return { bookId, words, builtAt: Date.now(), version: STATS_VERSION };
  }
}

async function countChapters(bookId: string, from: number, to: number): Promise<BookWordStats> {
  const { index } = await loadHanViet();
  const counter = new WordCounter();
  const chapters = await db.chapters.where('[bookId+index]').between([bookId, from], [bookId, to], true, true).toArray();
  for (let position = 0; position < chapters.length; position++) {
    const chapter = chapters[position]!;
    const sentences = await db.sentences
      .where('[chapterId+index]')
      .between([chapter.id, -Infinity], [chapter.id, Infinity])
      .toArray();
    counter.addSentences(sentences, index);
    if (position % 5 === 4) await yieldToMain();
  }
  return counter.toStats(bookId);
}

/** Count matchable words over every translated sentence of a book. */
export async function buildBookWordStats(bookId: string): Promise<BookWordStats> {
  const stats = await countChapters(bookId, -Infinity, Infinity);
  await db.wordStats.put(stats);
  return stats;
}

/**
 * The same for the chapters about to be read only, not stored. Counting a long
 * book takes a while, and a new reader's first words are chosen before that:
 * without it nothing would tell names from everyday words.
 */
export function buildStatsAhead(bookId: string, fromChapter: number, chapters: number): Promise<BookWordStats> {
  return countChapters(bookId, fromChapter, fromChapter + chapters - 1);
}

/** Whether stored statistics were counted by the present rules. */
export function isCurrent(stats: BookWordStats | null | undefined): stats is BookWordStats {
  return stats?.version === STATS_VERSION;
}
