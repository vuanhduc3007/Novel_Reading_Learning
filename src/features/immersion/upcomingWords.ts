import { db } from '../../db/database';
import { readingUnits } from './readingUnits';
import { MAX_PER_CHAPTER } from './exposureTracker';
import { matchWords, MAX_SPAN_CHARS, type HanVietIndex } from './wordMatcher';
import { yieldToMain } from '../../utils/yieldToMain';

/**
 * How many chapters new words are chosen from (the current one included).
 * Few, so that a chosen word is met right away: counted over ten chapters, a
 * word could hold its place for many chapters before it first appeared.
 */
export const UPCOMING_CHAPTERS = 3;

export interface UpcomingWord {
  /** Sightings in the chapters ahead. */
  count: number;
  /** The same with at most MAX_PER_CHAPTER per chapter, as encounters are counted. */
  spread: number;
  /** A single character that mostly has the same neighbour (翠 in 沈翠): part of a longer word, not a word. */
  piece?: boolean;
}

/** A character is a piece when one neighbour takes this share of its places outside words… */
const PIECE_SHARE = 0.5;
/** …of at least this many. */
const PIECE_MIN = 3;
/** Neighbours that say nothing: grammar and measure words stand next to anything. */
const LOOSE = new Set('的了着是在一这那不有个就也都和与两只块声条');
const HAN = /\p{Script=Han}/u;

/** Which of `words` (single characters) are pieces of longer words in these texts. */
export function findPieces(texts: string[], words: Set<string>, isWord: (word: string) => boolean): Set<string> {
  const seen = new Map<string, { places: number; neighbours: Map<string, number> }>();
  for (const text of texts) {
    const chars = Array.from(text);
    chars.forEach((char, at) => {
      if (!words.has(char)) return;
      for (let length = 2; length <= MAX_SPAN_CHARS; length++) {
        for (let start = Math.max(0, at - length + 1); start <= at && start + length <= chars.length; start++) {
          if (isWord(chars.slice(start, start + length).join(''))) return;
        }
      }
      let entry = seen.get(char);
      if (!entry) seen.set(char, entry = { places: 0, neighbours: new Map() });
      entry.places++;
      for (const [side, other] of [['<', chars[at - 1]], ['>', chars[at + 1]]] as const) {
        if (other && HAN.test(other) && !LOOSE.has(other)) entry.neighbours.set(side + other, (entry.neighbours.get(side + other) ?? 0) + 1);
      }
    });
  }
  const pieces = new Set<string>();
  for (const [char, { places, neighbours }] of seen) {
    if (places >= PIECE_MIN && Math.max(0, ...neighbours.values()) >= PIECE_SHARE * places) pieces.add(char);
  }
  return pieces;
}

/**
 * How often each matchable word occurs in the chapters about to be read
 * (the current one and the next UPCOMING_CHAPTERS - 1). New words are chosen
 * from these, so a word just introduced keeps coming back right away.
 */
export async function countUpcomingWords(
  bookId: string,
  fromChapter: number,
  index: HanVietIndex,
  isFreeWord?: (word: string) => boolean,
): Promise<Map<string, UpcomingWord>> {
  const chapters = await db.chapters
    .where('[bookId+index]')
    .between([bookId, fromChapter], [bookId, fromChapter + UPCOMING_CHAPTERS - 1], true, true)
    .toArray();
  const upcoming = new Map<string, UpcomingWord>();
  const texts: string[] = [];
  for (const chapter of chapters) {
    const counts = new Map<string, number>();
    const sentences = await db.sentences
      .where('[chapterId+index]')
      .between([chapter.id, -Infinity], [chapter.id, Infinity])
      .toArray();
    for (const unit of readingUnits(sentences)) {
      if (!unit.vietnamese) continue;
      texts.push(unit.chinese);
      for (const match of matchWords(unit.chinese, unit.vietnamese, index, { isFreeWord })) {
        counts.set(match.zh, (counts.get(match.zh) ?? 0) + 1);
      }
    }
    for (const [word, count] of counts) {
      const total = upcoming.get(word);
      const spread = Math.min(count, MAX_PER_CHAPTER);
      if (total) {
        total.count += count;
        total.spread += spread;
      } else upcoming.set(word, { count, spread });
    }
    await yieldToMain();
  }
  // A character with its own native rendering (脸 "mặt") is matched by its meaning: a word.
  const singles = new Set([...upcoming.keys()].filter(word => Array.from(word).length === 1 && !index.lexiconPhrases(word)));
  const isWord = (word: string) => Boolean(isFreeWord?.(word) || index.lexiconPhrases(word) || index.isPhrase(word));
  for (const word of findPieces(texts, singles, isWord)) upcoming.get(word)!.piece = true;
  return upcoming;
}
