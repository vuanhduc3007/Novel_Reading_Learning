import { db } from '../../db/database';
import { loadHanViet } from '../immersion/hanVietData';
import { isFunctionWord } from '../immersion/chooseWords';

/** What a word is good for: any Chinese text, this story's world, or a name. */
export type WordTopic = 'common' | 'story' | 'name';

/**
 * Sorts words into topics. Everyday words are the native-word lexicon and a
 * hand-checked list (data/commonWords.json); names come from the books'
 * statistics (capitalized inside sentences); the rest belongs to the story.
 */
export async function loadWordTopics(): Promise<(word: string) => WordTopic> {
  const [allStats, common, hanViet] = await Promise.all([
    db.wordStats.toArray(),
    import('../../data/commonWords.json').then(module => new Set(module.default.words.split(' '))),
    loadHanViet(),
  ]);
  const names = new Set<string>();
  for (const stats of allStats) for (const [word, , , kind] of stats.words) if (kind === 'name') names.add(word);
  return word => {
    if (names.has(word)) return 'name';
    return common.has(word) || isFunctionWord(word) || hanViet.data.lexicon[word] ? 'common' : 'story';
  };
}
