import type { HanVietData } from './wordMatcher';

export interface RelatedWord {
  /** The shared character and its Hán-Việt reading. */
  char: string;
  reading: string;
  word: string;
  meaning: string;
}

/**
 * Words the reader has already met that share a character with `word`
 * (元石 → 真元, 元海): something familiar to attach a new word to. Only
 * characters of a word whose meaning is its Hán-Việt reading count: there the
 * character really carries that syllable (真元 chân nguyên).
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
  const found: RelatedWord[] = [];
  const perChar = new Map<string, number>();
  for (const other of met) {
    if (other === word || other.includes(word) || word.includes(other)) continue;
    const otherChars = Array.from(other);
    if (otherChars.length < 2) continue;
    const char = chars.find(candidate => otherChars.includes(candidate));
    if (!char) continue;
    const meaning = meaningOf(other);
    const syllables = meaning?.split(/\s+/) ?? [];
    if (!meaning || syllables.length !== otherChars.length) continue;
    const readings = data.readings[char]?.split('|') ?? [];
    const reading = syllables[otherChars.indexOf(char)]!.toLowerCase();
    if (!readings.includes(reading)) continue;
    // One per character first, so both characters of a word get a link.
    const rank = perChar.get(char) ?? 0;
    perChar.set(char, rank + 1);
    if (rank < limit) found.push({ char, reading, word: other, meaning });
  }
  const seen = new Set<string>();
  const first = found.filter(item => !seen.has(item.char) && seen.add(item.char));
  return [...first, ...found.filter(item => !first.includes(item))].slice(0, limit);
}
