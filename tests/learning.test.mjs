import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import Dexie from 'dexie';
import { createServer } from 'vite';

let vite;
let store;

before(async () => {
  Dexie.dependencies.indexedDB = new IDBFactory();
  Dexie.dependencies.IDBKeyRange = IDBKeyRange;
  globalThis.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  vite = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false }, logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] } });
  store = await vite.ssrLoadModule('/src/stores/immersionStore.ts');
});

after(async () => {
  await new Promise(resolve => setTimeout(resolve, 2200)); // pending progress flush
  await vite?.close();
});

const stats = { bookId: 'b', builtAt: 0, words: [['方源', 900, ''], ['他', 500, ''], ['蛊', 300, ''], ['古月', 200, '']] };

/** Upcoming counts, as if spread evenly over the three chapters ahead. */
const ahead = entries => new Map(entries.map(([word, count]) => [word, { count, spread: Math.min(count, 9) }]));

test('new words come from the upcoming chapters first; started words stay', () => {
  const progress = new Map([['他', { word: '他', status: 'learning', exposures: 3, updatedAt: 0 }]]);
  const upcoming = ahead([['古月', 40], ['蛊', 12], ['方源', 2], ['他', 1]]);
  const { learning } = store.computeSets(stats, progress, 3, upcoming);
  assert.deepEqual([...learning], ['他', '蛊', '古月'], 'started 他, then steady words, the commoner in the book first; 方源 is rare ahead');
  const { learning: whole } = store.computeSets(stats, new Map(), 2, null);
  assert.deepEqual([...whole], ['方源', '他'], 'without upcoming counts: whole-book frequency');
});

test('a word is known after 15 recalls in a row without peeking; peeking resets the streak', () => {
  const { useImmersionStore, HINT_EXPOSURES, RECALL_STREAK } = store;
  useImmersionStore.setState({
    learning: new Set(['方源']),
    known: new Set(),
    progress: new Map([['方源', { word: '方源', status: 'learning', exposures: HINT_EXPOSURES, updatedAt: 0 }]]),
  });
  const state = () => useImmersionStore.getState().progress.get('方源');
  for (let i = 0; i < 10; i++) useImmersionStore.getState().recordExposures(['方源']);
  assert.equal(state().streak, 10);
  useImmersionStore.getState().peek('方源');
  assert.equal(state().streak, 0);
  assert.ok(state().exposures < HINT_EXPOSURES, 'hint shows again after peeking');
  // Back above the hint threshold, then a clean run of RECALL_STREAK.
  while (state().exposures < HINT_EXPOSURES) useImmersionStore.getState().recordExposures(['方源']);
  for (let i = 0; i < RECALL_STREAK - 1; i++) useImmersionStore.getState().recordExposures(['方源']);
  assert.equal(state().status, 'learning');
  useImmersionStore.getState().recordExposures(['方源']);
  assert.equal(state().status, 'known');
});

test('learning words never appear in text read before; known words always do', () => {
  const state = {
    known: new Set(['他']),
    learning: new Set(['方源', '古月']),
    sessionStart: { 5: 20 },
    visibleFrom: new Map([['古月', { 6: 3 }]]),
  };
  assert.equal(store.canWeave('他', 1, 0, state), true);
  assert.equal(store.canWeave('方源', 5, 20, state), false, 'read in an earlier session');
  assert.equal(store.canWeave('方源', 5, 21, state), true);
  assert.equal(store.canWeave('方源', 3, 50, state), true, 'a chapter not read before');
  assert.equal(store.canWeave('古月', 6, 3, state), false, 'introduced at 6:3');
  assert.equal(store.canWeave('古月', 6, 4, state), true);
  assert.equal(store.canWeave('蛊', 9, 9, state), false, 'not being learned');
});

test('a word met in an earlier session shows in Chinese in text read before too', () => {
  const state = {
    known: new Set(),
    learning: new Set(['元石', '古月']),
    sessionStart: { 17: 40 },
    visibleFrom: new Map(),
    metBefore: new Set(['元石']),
  };
  assert.equal(store.canWeave('元石', 17, 39, state), true, 'met before: everywhere');
  assert.equal(store.canWeave('古月', 17, 39, state), false, 'new this session: not in text read before');
  assert.equal(store.canWeave('古月', 17, 41, state), true);
});

test('a compound is never a word to learn; one known before counts for its parts', () => {
  const compoundStats = { bookId: 'b', builtAt: 0, words: [['古月方源', 950, ''], ['方源', 900, ''], ['古月', 200, ''], ['他', 100, '']] };
  const { learning } = store.computeSets(compoundStats, new Map(), 2, ahead([['古月方源', 50], ['古月', 30]]));
  assert.ok(!learning.has('古月方源'));
  const progress = new Map([['古月方源', { word: '古月方源', status: 'known', exposures: 30, updatedAt: 0 }]]);
  const { known, learning: rest } = store.computeSets(compoundStats, progress, 2, null);
  assert.ok(known.has('古月') && known.has('方源') && !known.has('古月方源'));
  assert.deepEqual([...rest], ['他']);
});

test('only words still shown with their meaning, and occurring ahead, take a slot', () => {
  const words = { bookId: 'b', builtAt: 0, words: [['方源', 900, ''], ['他', 500, ''], ['蛊', 300, ''], ['古月', 200, ''], ['学堂', 100, '']] };
  const progress = new Map([
    // Being recalled (past the hint): stays, but frees its slot.
    ['方源', { word: '方源', status: 'learning', exposures: store.HINT_EXPOSURES + 2, updatedAt: 0 }],
    // Started with its hint, but not in the chapters ahead: takes no slot.
    ['学堂', { word: '学堂', status: 'learning', exposures: 2, updatedAt: 0 }],
  ]);
  const upcoming = ahead([['他', 30], ['蛊', 20], ['古月', 10], ['方源', 5]]);
  const { learning } = store.computeSets(words, progress, 2, upcoming);
  assert.ok(learning.has('方源'), 'a word being recalled stays in Chinese');
  assert.ok(learning.has('学堂'), 'a started word stays in Chinese where it occurs');
  assert.deepEqual([...learning].filter(word => word !== '方源' && word !== '学堂'), ['他', '蛊'], 'both slots go to new words ahead');
});

test('"Học lại" keeps the word in Chinese even when every slot is taken', () => {
  const { useImmersionStore } = store;
  const book = { bookId: 'b', builtAt: 0, version: 2, words: [['方源', 900, ''], ['他', 500, ''], ['蛊', 300, ''], ['古月', 200, ''], ['学堂', 150, ''], ['家老', 140, '']] };
  useImmersionStore.setState({
    bookId: 'b', stats: book, learningSize: 5, metBefore: new Set(),
    upcoming: ahead([['他', 50], ['蛊', 40], ['古月', 30], ['学堂', 20], ['家老', 10], ['方源', 9]]),
    progress: new Map([['方源', { word: '方源', status: 'known', exposures: 30, updatedAt: 0 }]]),
  });
  useImmersionStore.getState().setLearningSize(5);
  useImmersionStore.getState().setStatus('方源', 'learning');
  const state = useImmersionStore.getState();
  assert.ok(state.learning.has('方源'));
  assert.ok(state.showsHint('方源'), 'the meaning is shown again');
  assert.ok(store.canWeave('方源', 0, 0, { ...state }), 'shown where the reader is');
});

test('the recall streak survives a sync (rows from another device have no streak)', () => {
  const { HINT_EXPOSURES } = store;
  assert.equal(store.streakOf({ word: 'x', status: 'learning', exposures: HINT_EXPOSURES + 10, updatedAt: 0 }), 10);
  assert.equal(store.streakOf({ word: 'x', status: 'learning', exposures: 3, updatedAt: 0 }), 0);
  assert.equal(store.streakOf({ word: 'x', status: 'learning', exposures: HINT_EXPOSURES + 10, streak: 2, updatedAt: 0 }), 2);
});

test('pairings: added, removed, and merged word by word', async () => {
  const pairings = await vite.ssrLoadModule('/src/features/immersion/pairings.ts');
  const { useImmersionStore } = store;
  useImmersionStore.getState().addPairing('担心', 'Lo lắng');
  assert.equal(useImmersionStore.getState().userLexicon('担心')?.length, 1);
  useImmersionStore.getState().removePairing('担心');
  assert.equal(useImmersionStore.getState().userLexicon('担心'), undefined, 'removed');

  const phone = { 担心: { v: 'lo lắng', t: 10 }, 害怕: { v: 'sợ hãi', t: 30 } };
  const laptop = { 担心: { v: 'lo lắng', t: 10 }, 事情: { v: '', t: 40 } };
  const merged = pairings.mergePairings(laptop, phone);
  assert.equal(merged['害怕'].v, 'sợ hãi', 'a pairing made on the other device is kept');
  assert.equal(merged['事情'].v, '', 'a removal is kept');
  assert.deepEqual(pairings.parsePairings('{"担心":"lo lắng"}'), { 担心: { v: 'lo lắng', t: 0 } }, 'older format');
});

test('new words come a few at a time; a choice stays until the word is met', () => {
  const upcoming = ahead([['古月', 40], ['蛊', 12], ['方源', 9], ['他', 5]]);
  const { learning } = store.computeSets(stats, new Map(), 10, upcoming, { maxNew: 2 });
  assert.deepEqual([...learning], ['方源', '蛊']);
  const { learning: later } = store.computeSets(stats, new Map(), 10, upcoming, { maxNew: 2, keep: new Set(['他']) });
  assert.deepEqual([...later], ['他', '方源'], 'chosen before and still ahead');
  const { learning: gone } = store.computeSets(stats, new Map(), 10, ahead([['蛊', 12]]), { maxNew: 1, keep: new Set(['他']) });
  assert.deepEqual([...gone], ['蛊'], 'no longer ahead: replaced');
  assert.equal(store.newWordsPerChapter(10), 2);
  assert.equal(store.newWordsPerChapter(10, true), 4);
  assert.equal(store.newWordsPerChapter(5), 1);
});

test('the meaning fades: full, first letters, nothing', () => {
  const { hintStage, HINT_EXPOSURES, FADE_EXPOSURES } = store;
  assert.equal(hintStage(0), 'full');
  assert.equal(hintStage(HINT_EXPOSURES - 1), 'full');
  assert.equal(hintStage(HINT_EXPOSURES), 'letters');
  assert.equal(hintStage(HINT_EXPOSURES + FADE_EXPOSURES - 1), 'letters');
  assert.equal(hintStage(HINT_EXPOSURES + FADE_EXPOSURES), 'none');
});

const recalling = (exposures, streak) => {
  store.useImmersionStore.setState({
    bookId: 'quiz', card: null, learning: new Set(['少年']), known: new Set(), stats: null, upcoming: null,
    progress: new Map([['少年', { word: '少年', status: 'learning', exposures, streak, updatedAt: 0 }]]),
  });
  return () => store.useImmersionStore.getState().progress.get('少年');
};
const quizCard = { word: '少年', vi: 'thiếu niên', kind: 'hanviet', anchor: { x: 0, y: 0, width: 0, height: 0 }, chapterIndex: 7, quiz: true };

test('checking a word: listening or closing costs nothing, an answer counts once per chapter', () => {
  const { useImmersionStore } = store;
  const entry = recalling(18, 10);
  const actions = useImmersionStore.getState();
  actions.openCard(quizCard);
  actions.closeCard();
  assert.equal(entry().streak, 10, 'closed without looking');

  assert.equal(actions.answerRecall('少年', true, 7), 'counted');
  assert.deepEqual([entry().exposures, entry().streak], [21, 13], 'encounters and streak move together');
  assert.equal(actions.answerRecall('少年', true, 7), 'repeated');
  assert.equal(entry().streak, 13);
  assert.equal(actions.answerRecall('少年', true, 8), 'known');
  assert.equal(entry().status, 'known');
  assert.ok(useImmersionStore.getState().known.has('少年'));
  assert.equal(useImmersionStore.getState().graduated.get('少年'), 8);
});

test('looking at the meaning without answering brings the hint back', () => {
  const { useImmersionStore, HINT_EXPOSURES } = store;
  const entry = recalling(20, 12);
  const actions = useImmersionStore.getState();
  actions.openCard(quizCard);
  actions.revealCard();
  actions.closeCard();
  assert.equal(entry().streak, 0);
  assert.equal(entry().exposures, HINT_EXPOSURES - 3);
});

test('a known word that was forgotten goes back to learning with its hint', () => {
  const { useImmersionStore, HINT_EXPOSURES } = store;
  const entry = recalling(30, 15);
  useImmersionStore.setState({
    learning: new Set(), known: new Set(['少年']),
    progress: new Map([['少年', { word: '少年', status: 'known', exposures: 30, streak: 15, updatedAt: 0 }]]),
  });
  const actions = useImmersionStore.getState();
  actions.openCard(quizCard);
  actions.revealCard();
  actions.closeCard();
  assert.equal(entry().status, 'known', 'looking at a known word changes nothing');
  assert.equal(actions.answerRecall('少年', false, 9), 'forgotten');
  assert.deepEqual([entry().status, entry().exposures], ['learning', HINT_EXPOSURES - 3]);
  assert.ok(useImmersionStore.getState().learning.has('少年'));
  assert.ok(!useImmersionStore.getState().known.has('少年'));
});

test('related words share a character read the same way', async () => {
  const { relatedWords } = await vite.ssrLoadModule('/src/features/immersion/relatedWords.ts');
  const data = { readings: { 元: 'nguyên', 石: 'thạch', 海: 'hải' } };
  const meanings = new Map([['真元', 'chân nguyên'], ['元海', 'nguyên hải'], ['元日', 'mồng một'], ['石头', 'đá'], ['他', 'hắn']]);
  const found = relatedWords('元石', meanings.keys(), word => meanings.get(word), data);
  assert.deepEqual(found.map(item => item.word), ['真元', '元海']);
  assert.equal(found[0].reading, 'nguyên');
  const family = new Map([['蛊', 'cổ'], ['女蛊师', 'nữ cổ sư'], ['我', 'ta']]);
  const relatives = word => relatedWords(word, family.keys(), other => family.get(other), data).map(item => item.word);
  assert.deepEqual(relatives('蛊师'), ['蛊', '女蛊师'], 'the word inside it first');
  assert.deepEqual(relatives('我们'), ['我'], 'also when the meaning is a native word');
});

test('the vocabulary page groups words by how far they are learned', async () => {
  const { groupWords } = await vite.ssrLoadModule('/src/features/vocabulary/learnedWords.ts');
  const row = (word, status, exposures, updatedAt = 0) => ({ word, status, exposures, updatedAt });
  const groups = groupWords([row('甲', 'learning', 3), row('乙', 'learning', 12), row('丙', 'learning', 20), row('丁', 'known', 30), row('戊', 'ignored', 2), row('己', 'learning', 0)]);
  assert.deepEqual(groups.new.map(item => item.word), ['甲']);
  assert.deepEqual(groups.recalling.map(item => item.word), ['丙', '乙'], 'closest to known first');
  assert.deepEqual([groups.known.length, groups.ignored.length], [1, 1]);
});

test('a word chosen while looking at a later chapter still shows where the reader comes back to', () => {
  const state = { known: new Set(), learning: new Set(['元石']), sessionStart: {}, visibleFrom: new Map([['元石', { 5: 20, 12: 5 }]]) };
  assert.equal(store.canWeave('元石', 5, 20, state), false, 'read before it was chosen');
  assert.equal(store.canWeave('元石', 5, 21, state), true);
  assert.equal(store.canWeave('元石', 8, 0, state), true);
  assert.equal(store.canWeave('元石', 12, 5, state), false, 'was on screen');
});

test('new words keep coming after a look ahead and back', async () => {
  const { useImmersionStore } = store;
  const { db } = await vite.ssrLoadModule('/src/db/database.ts');
  const tracker = await vite.ssrLoadModule('/src/features/immersion/exposureTracker.ts');
  await db.books.put({ id: 'ahead', title: 't', lastReadChapterIndex: 5, lastReadSentenceId: null });
  await tracker.startExposureTracking('ahead');
  const met = { word: '他', status: 'learning', exposures: 20, updatedAt: 0 };
  const other = { word: '是', status: 'learning', exposures: 20, updatedAt: 0 };
  useImmersionStore.setState({
    bookId: 'ahead', stats: null, learningSize: 10, learning: new Set(), known: new Set(), visibleFrom: new Map(), metBefore: new Set(),
    progress: new Map([['他', met], ['是', other]]), upcomingFrom: 5, upcoming: new Map(), sessionStart: tracker.readMarks('ahead'),
  });
  for (let sentence = 1; sentence <= 10; sentence++) tracker.countEncounters('ahead', 5, sentence, []);
  for (let sentence = 0; sentence <= 5; sentence++) tracker.countEncounters('ahead', 12, sentence, []);
  assert.deepEqual(tracker.countEncounters('ahead', 5, 10, []), [], 'back in chapter 5');
  useImmersionStore.setState({ upcoming: ahead([['元石', 30], ['天地', 20], ['学堂', 10]]) });
  useImmersionStore.getState().setLearningSize(10);
  const state = useImmersionStore.getState();
  assert.ok(state.learning.has('元石') && state.learning.has('天地') && !state.learning.has('学堂'));
  assert.ok(store.canWeave('元石', 5, 11, state), 'the next unread sentence');
  assert.ok(!store.canWeave('元石', 5, 10, state));
  tracker.stopExposureTracking();
});

test('the vocabulary page: meanings without book statistics, no unread example', async () => {
  const { db } = await vite.ssrLoadModule('/src/db/database.ts');
  const { loadMeanings, findExample } = await vite.ssrLoadModule('/src/features/vocabulary/learnedWords.ts');
  const { loadHanViet } = await vite.ssrLoadModule('/src/features/immersion/hanVietData.ts');
  await db.wordProgress.put({ word: '元石', status: 'learning', exposures: 5, updatedAt: 0 });
  assert.equal((await loadMeanings()).get('元石'), 'nguyên thạch');

  await db.books.clear();
  await db.books.put({ id: 'unread', title: 't', lastReadChapterIndex: 0, lastReadSentenceId: null, lastOpenedAt: null });
  await db.chapters.put({ id: 'u0', bookId: 'unread', index: 0, title: '', sentenceCount: 1 });
  await db.sentences.put({ id: 'u0-0', chapterId: 'u0', bookId: 'unread', index: 0, chineseText: '他有元石。', vietnameseText: null, referenceText: 'Hắn có nguyên thạch.', translationStatus: 'not_translated' });
  const { index } = await loadHanViet();
  assert.equal(await findExample('元石', index), null, 'a book never opened');
  await db.books.update('unread', { lastReadSentenceId: 'u0-0' });
  const example = await findExample('元石', index);
  assert.equal(example.vietnamese.slice(example.from, example.to), 'nguyên thạch');
});

test('choosing words: steady and useful before frequent in one scene', async () => {
  const { rankUpcoming, wordFacts } = await vite.ssrLoadModule('/src/features/immersion/chooseWords.ts');
  const facts = wordFacts({ bookId: 'b', builtAt: 0, words: [['知道', 2600, 'biết', 'native'], ['化石', 40, 'hóa thạch', 'hanviet'], ['教头', 60, 'giáo đầu', 'hanviet'], ['水', 700, 'nước', 'native']] });
  const upcoming = new Map([['化石', { count: 60, spread: 3 }], ['教头', { count: 25, spread: 6 }], ['知道', { count: 8, spread: 7 }], ['水', { count: 2, spread: 2 }]]);
  assert.deepEqual(rankUpcoming(upcoming, facts), ['知道', '教头', '化石', '水']);
});

test('choosing words: names, look-alikes and grammar words do not take over', async () => {
  const words = [['方源', 900, 'phương nguyên', 'name'], ['方正', 800, 'phương chính', 'name'], ['但是', 700, 'nhưng', 'native'], ['但', 650, 'nhưng', 'native'],
    ['他', 600, 'hắn', 'native'], ['她', 500, 'nàng', 'native'], ['资质', 400, 'tư chất', 'hanviet'], ['修行', 300, 'tu hành', 'hanviet'],
    ['也', 250, 'cũng', 'native'], ['都', 240, 'đều', 'native'], ['战斗', 200, 'chiến đấu', 'hanviet']];
  const book = { bookId: 'b', builtAt: 0, words };
  const pick = (size, progress = new Map()) => [...store.computeSets(book, progress, size, ahead(words.map(([word, count]) => [word, count]))).learning];
  const chosen = pick(11);
  assert.equal(chosen.filter(word => ['方源', '方正'].includes(word)).length, 1, 'one new name at a time');
  assert.equal(chosen.filter(word => ['但', '但是'].includes(word)).length, 1, 'never two new words with the same meaning');
  assert.equal(chosen.filter(word => ['他', '她'].includes(word)).length, 1);
  assert.ok(['资质', '修行', '战斗'].every(word => chosen.includes(word)));
  const grammar = chosen.filter(word => ['但是', '但', '他', '她', '也', '都'].includes(word)).length;
  assert.ok(grammar <= 0.4 * chosen.length + 1, `${grammar} grammar words of ${chosen.length}`);
  // Once the first name no longer shows its meaning, the next may start.
  const past = new Map([['方源', { word: '方源', status: 'learning', exposures: 9, updatedAt: 0 }]]);
  assert.ok(pick(11, past).includes('方正'));
});

test('choosing words: pieces, counted things and glued pairs are not words', async () => {
  const { isLearnable, wordFacts } = await vite.ssrLoadModule('/src/features/immersion/chooseWords.ts');
  const { findPieces } = await vite.ssrLoadModule('/src/features/immersion/upcomingWords.ts');
  const facts = wordFacts({ bookId: 'b', builtAt: 0, words: [['蛊师', 6600, 'cổ sư', 'hanviet'], ['女蛊师', 200, 'nữ cổ sư', 'hanviet'], ['古月博', 220, 'cổ nguyệt bác', 'name'], ['古月', 1900, 'cổ nguyệt', 'name'], ['什么', 4000, 'gì', 'native'], ['为什么', 600, 'vì sao', 'native']] });
  const free = word => ['蛊师', '古月', '什么'].includes(word);
  const learnable = (word, at) => isLearnable(word, facts, free, at);
  assert.deepEqual(['女蛊师', '一块', '三位', '二十'].filter(word => learnable(word)), []);
  assert.deepEqual(['古月博', '为什么', '一个', '第一', '蛊师', '一'].filter(word => !learnable(word)), []);
  assert.equal(learnable('翠', { count: 9, spread: 6, piece: true }), false);
  const texts = ['沈翠来了', '沈翠笑道', '他看沈翠', '他高大', '人很高', '高山上', '这人高兴'];
  assert.deepEqual([...findPieces(texts, new Set(['翠', '高']), word => word === '高兴')], ['翠']);
});

test('book statistics tell names from other words', async () => {
  const { WordCounter } = await vite.ssrLoadModule('/src/features/immersion/wordStats.ts');
  const { loadHanViet } = await vite.ssrLoadModule('/src/features/immersion/hanVietData.ts');
  const { index } = await loadHanViet();
  const counter = new WordCounter();
  counter.addSentences(Array.from({ length: 4 }, (_, i) => ({
    id: `s${i}`, chapterId: 'c', bookId: 'b', index: i, vietnameseText: null, translationStatus: 'not_translated',
    chineseText: '资质很好，他知道方源。', referenceText: 'Tư chất rất tốt, hắn biết Phương Nguyên có tư chất.',
  })), index);
  const kinds = new Map(counter.toStats('b').words.map(([word, , , kind]) => [word, kind]));
  assert.deepEqual([kinds.get('方源'), kinds.get('资质'), kinds.get('知道')], ['name', 'hanviet', 'native']);
});

test('a hint repeated on the same page is shortened, and comes back after a while', async () => {
  const { repeatedMatches } = await vite.ssrLoadModule('/src/features/immersion/ImmersionChapter.tsx');
  const units = Array.from({ length: 120 }, (_, i) => ({ sentence: { id: `s${i}`, index: i } }));
  const at = numbers => new Map(numbers.map(i => [`s${i}`, [{ zh: '蛊' }]]));
  const flags = (numbers, resumedAt) => { const found = repeatedMatches(units, at(numbers), resumedAt); return numbers.map(i => found.get(`s${i}`)).join(''); };
  assert.equal(flags([1, 2, 3, 4, 5, 60, 61]), '0001100');
  assert.equal(flags([1, 2, 3, 4, 20, 21], 20), '000100', 'the screen a reader comes back to shows it in full');
  assert.equal(store.repeatedHint('full'), 'letters', 'a new word never loses its hint altogether');
});

test('the recap asks about a word about to become known, then the shakiest', async () => {
  const { recapOrder } = await vite.ssrLoadModule('/src/features/immersion/ChapterRecap.tsx');
  const streaks = { 甲: 3, 乙: 13, 丙: 0, 丁: 11 };
  assert.deepEqual(recapOrder(Object.keys(streaks), word => streaks[word]), ['乙', '丙', '甲', '丁']);
});

test('vocabulary topics: everyday words, story words, names', async () => {
  const { db } = await vite.ssrLoadModule('/src/db/database.ts');
  const { loadWordTopics } = await vite.ssrLoadModule('/src/features/vocabulary/wordTopics.ts');
  await db.wordStats.put({ bookId: 'b', builtAt: 0, words: [['方源', 9, 'phương nguyên', 'name'], ['蛊师', 9, 'cổ sư', 'hanviet']] });
  const topicOf = await loadWordTopics();
  assert.deepEqual(['方源', '蛊师', '时间', '知道', '也'].map(topicOf), ['name', 'story', 'common', 'common', 'common']);
});

test('a word taken back from the ignored ones goes on where it was', () => {
  const { useImmersionStore } = store;
  useImmersionStore.setState({ progress: new Map([['方正', { word: '方正', status: 'learning', exposures: 12, streak: 3, updatedAt: 1 }]]), known: new Set(), learning: new Set(['方正']) });
  useImmersionStore.getState().setStatus('方正', 'ignored');
  useImmersionStore.getState().setStatus('方正', 'learning');
  const { status, exposures, streak } = useImmersionStore.getState().progress.get('方正');
  assert.deepEqual({ status, exposures, streak }, { status: 'learning', exposures: 12, streak: 3 });
});

test('tapping a shortened hint of a new word brings the full one back', () => {
  const { useImmersionStore } = store;
  const card = { word: '方源', vi: 'Phương Nguyên', kind: 'hanviet', anchor: { x: 0, y: 0, width: 0, height: 0 }, chapterIndex: 0 };
  useImmersionStore.setState({ learning: new Set(['方源']), asked: new Set(), card: null });
  useImmersionStore.getState().openCard({ ...card, quiz: false, shortened: false });
  assert.equal(useImmersionStore.getState().asked.has('方源'), false);
  useImmersionStore.getState().openCard({ ...card, quiz: true, shortened: true });
  assert.equal(useImmersionStore.getState().asked.has('方源'), false, 'a covered card asks first');
  useImmersionStore.getState().openCard({ ...card, quiz: false, shortened: true });
  assert.equal(useImmersionStore.getState().asked.has('方源'), true);
  useImmersionStore.setState({ card: null });
});

test('without statistics of the book, those of the chapters ahead keep the mix', () => {
  const ahead = new Map([['方源', { count: 9, spread: 9 }], ['方正', { count: 9, spread: 9 }], ['资质', { count: 5, spread: 5 }]]);
  const factsFrom = { bookId: 'b', builtAt: 0, version: 3, words: [['方源', 9, 'phương nguyên', 'name'], ['方正', 9, 'phương chính', 'name'], ['资质', 5, 'tư chất', 'hanviet']] };
  const { learning } = store.computeSets(null, new Map(), 10, ahead, { factsFrom });
  assert.deepEqual([...learning], ['方源', '资质'], 'one name at a time');
});
