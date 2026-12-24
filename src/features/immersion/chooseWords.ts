import type { BookWordStats, WordKind } from '../../types';
import type { UpcomingWord } from './upcomingWords';

/**
 * Which word to learn next.
 *
 * Counting alone picks badly: a word that fills one scene beats one the reader
 * meets for the rest of the book, names and pronouns take most places, and
 * two words with the same meaning arrive together. So words are ranked by how
 * steadily they come back in the next chapters and how useful they are in the
 * whole book, and the best one that keeps the mix balanced is taken.
 */

/** Words worth fewer sightings than this are chosen only when nothing better is ahead. */
const MIN_OCCURRENCES = 3;
/** Of the words met, at most this share are function words (是, 也, 因为). */
const FUNCTION_SHARE = 0.4;
/** While fewer words than this were met, Hán-Việt and native-word renderings alternate… */
const MIXED_START = 20;
/** …so that neither leads by more than this. */
const MIX_LEAD = 2;
/** A three-character unit is a word plus a neighbour (女蛊师) when the word alone is this much commoner. */
const GLUED_RATIO = 5;

/** Grammar words of Chinese: needed, but a page of nothing else is dull. */
const FUNCTION_WORDS = new Set((
  '是 不是 就是 还是 只是 这 那 哪 这样 那样 这么 那么 如此 什么 怎么 怎样 为什么 如何 谁 '
  + '我 你 他 她 它 我们 你们 他们 她们 它们 自己 人家 不 没有 没 有 在 和 与 但 但是 因为 所以 因此 如果 虽然 '
  + '只要 只有 只能 然后 而且 或者 对 对于 给 被 把 从 向 也 都 还 就 才 又 再 很 最 更 太 非常 已经 正在 '
  + '会 能 可以 可能 应该 必须 要 不要 不能 能够 才能 当然 上 下 里 外 中 后 前 一 二 两 三 四 五 六 七 八 九 十 一个 一些 '
  + '这时 这里 那里 必定 一定 不管 每次 所有 立即 忽然 突然 终于'
).split(' '));

/** Every dialogue needs these: not held back by FUNCTION_SHARE at the start. */
const FIRST_PRONOUNS = new Set(['我', '你', '他']);

/** Words easily taken for each other: one is learned before the next one starts. */
const CONTRASTS = [
  ['他', '她', '它'], ['我们', '你们', '他们', '她们', '它们'], ['初阶', '中阶', '高阶'],
  ['这', '那'], ['这里', '那里'], ['里', '外'], ['里', '中'], ['前', '后'], ['上', '下'],
  ['能', '能够', '可以', '可能'], ['但', '但是'],
].map(words => new Set(words));

const NUMERALS = new Set('一二三四五六七八九十百千万几每半两数');
const MEASURES = new Set('块声位次道个只条名股片把口步句种些点番阵段刻方身层份圈手成座套堆朵杯丈招');

export function isFunctionWord(word: string): boolean {
  return FUNCTION_WORDS.has(word);
}

const isContrast = (a: string, b: string) => CONTRASTS.some(set => set.has(a) && set.has(b));

/** A number, or a number with its measure word (一块, 三位): learned as 一, 块… or not at all. */
function isCounted(chars: string[]): boolean {
  if (chars.length < 2 || !NUMERALS.has(chars[0]!)) return false;
  if (chars.every(char => NUMERALS.has(char))) return chars.join('') !== '一半';
  return chars.length === 2 && MEASURES.has(chars[1]!);
}

export interface WordFacts {
  count: (word: string) => number;
  rendering: (word: string) => string | undefined;
  kind: (word: string) => WordKind | undefined;
}

export function wordFacts(stats: BookWordStats | null): WordFacts {
  const facts = new Map((stats?.words ?? []).map(entry => [entry[0], entry]));
  return {
    count: word => facts.get(word)?.[1] ?? 0,
    rendering: word => facts.get(word)?.[2] || undefined,
    kind: word => facts.get(word)?.[3],
  };
}

/** Words ahead, the best one to learn first. */
export function rankUpcoming(upcoming: Map<string, UpcomingWord>, facts: WordFacts): string[] {
  const ranked = [...upcoming].map(([word, { count, spread }]) => ({
    word,
    count,
    often: spread >= MIN_OCCURRENCES,
    score: spread * Math.log10(Math.max(facts.count(word), MIN_OCCURRENCES) / MIN_OCCURRENCES + 1),
  }));
  return ranked
    .filter(item => item.often || facts.count(item.word) >= MIN_OCCURRENCES)
    .sort((a, b) => Number(b.often) - Number(a.often) || b.score - a.score || b.count - a.count)
    .map(item => item.word);
}

/** Whether `word` is a unit worth learning, whatever else is being learned. */
export function isLearnable(word: string, facts: WordFacts, isFreeWord: (word: string) => boolean, ahead?: UpcomingWord): boolean {
  const chars = Array.from(word);
  // 翠 seen only in 沈翠: a piece of a name, not a word.
  if (ahead?.piece) return false;
  if (isFunctionWord(word)) return true;
  if (isCounted(chars)) return false;
  if (chars.length !== 3 || facts.kind(word) === 'name') return true;
  return ![chars.slice(1), chars.slice(0, 2)].some(part => {
    const rest = part.join('');
    return isFreeWord(rest) && facts.count(rest) >= GLUED_RATIO * facts.count(word);
  });
}

/**
 * Keeps the words being learned varied. `fresh` are the words still shown with
 * their meaning and coming back soon: a new word must not look or read like
 * one of them.
 */
export class WordMix {
  private total = 0;
  private functions = 0;
  private hanViet = 0;
  private native = 0;
  private readonly fresh = new Set<string>();

  constructor(private readonly facts: WordFacts) {}

  add(word: string, isFresh: boolean): void {
    this.total++;
    if (isFunctionWord(word)) this.functions++;
    const kind = this.facts.kind(word);
    if (kind === 'hanviet') this.hanViet++;
    else if (kind === 'native') this.native++;
    if (isFresh) this.fresh.add(word);
  }

  allows(word: string): boolean {
    const kind = this.facts.kind(word);
    const rendering = this.facts.rendering(word);
    for (const other of this.fresh) {
      if (isContrast(word, other)) return false;
      if (rendering && rendering === this.facts.rendering(other)) return false;
      if (kind === 'name' && this.facts.kind(other) === 'name') return false;
    }
    const early = this.total < MIXED_START;
    if (isFunctionWord(word) && this.total >= 2 && !(early && FIRST_PRONOUNS.has(word))
      && this.functions + 1 > FUNCTION_SHARE * (this.total + 1) + 0.5) return false;
    if (early) {
      if (kind === 'hanviet' && this.hanViet - this.native >= MIX_LEAD) return false;
      if (kind === 'native' && this.native - this.hanViet >= MIX_LEAD) return false;
    }
    return true;
  }
}
