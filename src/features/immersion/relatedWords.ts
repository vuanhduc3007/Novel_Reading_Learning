import { displayReading, type HanVietData } from './wordMatcher';

export interface RelatedWord {
  /** The shared character and its Hán-Việt reading. */
  char: string;
  reading: string;
  word: string;
  meaning: string;
}

/**
 * Words the reader has already met that share a character with `word`:
 * something familiar to attach a new word to.
 *  - One contained in the other (蛊 → 蛊师, 我 → 我们): the closest relatives.
 *  - Another word with the same character (元石 → 真元), when its meaning is its
 *    Hán-Việt reading: there the character really carries that syllable
 *    (真元 chân nguyên).
 */
export function relatedWords(
  word: string,
  met: Iterable<string>,
  meaningOf: (word: string) => string | undefined,
  data: HanVietData | null,
  limit = 2,
): RelatedWord[] {
  if (!data) return [];
  const chars = [...new Set(Array.from(word))];
  const contained: RelatedWord[] = [];
  const sharing: RelatedWord[] = [];
  for (const other of met) {
    if (other === word) continue;
    const otherChars = Array.from(other);
    const char = chars.find(candidate => otherChars.includes(candidate));
    const meaning = char && meaningOf(other);
    if (!char || !meaning) continue;
    if (other.includes(word) || word.includes(other)) {
      contained.push({ char, reading: displayReading(char, data) ?? '', word: other, meaning });
      continue;
    }
    const syllables = meaning.split(/\s+/);
    if (syllables.length !== otherChars.length) continue;
    const reading = syllables[otherChars.indexOf(char)]!.toLowerCase();
    if ((data.readings[char]?.split('|') ?? []).includes(reading)) sharing.push({ char, reading, word: other, meaning });
  }
  // The word inside this one before longer ones around it; then one word per
  // character first, so both characters of a word get a link.
  contained.sort((a, b) => a.word.length - b.word.length);
  const seen = new Set<string>();
  const first = sharing.filter(item => !seen.has(item.char) && seen.add(item.char));
  return [...contained, ...first, ...sharing.filter(item => !first.includes(item))].slice(0, limit);
}
