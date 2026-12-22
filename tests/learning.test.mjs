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

test('new words come from the upcoming chapters first; started words stay', () => {
  const progress = new Map([['他', { word: '他', status: 'learning', exposures: 3, updatedAt: 0 }]]);
  const upcoming = new Map([['古月', 40], ['蛊', 12], ['方源', 2], ['他', 1]]);
  const { learning } = store.computeSets(stats, progress, 3, upcoming);
  assert.deepEqual([...learning], ['他', '古月', '蛊'], 'started 他, then densest upcoming; 方源 is rare ahead');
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
  const { learning } = store.computeSets(compoundStats, new Map(), 2, new Map([['古月方源', 50], ['古月', 30]]));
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
  const upcoming = new Map([['他', 30], ['蛊', 20], ['古月', 10], ['方源', 5]]);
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
    upcoming: new Map([['他', 50], ['蛊', 40], ['古月', 30], ['学堂', 20], ['家老', 10], ['方源', 9]]),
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
  const upcoming = new Map([['古月', 40], ['蛊', 12], ['方源', 9], ['他', 5]]);
  const { learning } = store.computeSets(stats, new Map(), 10, upcoming, { maxNew: 2 });
  assert.deepEqual([...learning], ['古月', '蛊']);
  const { learning: later } = store.computeSets(stats, new Map(), 10, upcoming, { maxNew: 2, keep: new Set(['他']) });
  assert.deepEqual([...later], ['他', '古月'], 'chosen before and still ahead');
  const { learning: gone } = store.computeSets(stats, new Map(), 10, new Map([['蛊', 12]]), { maxNew: 1, keep: new Set(['他']) });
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
  useImmersionStore.setState({ upcoming: new Map([['元石', 30], ['天地', 20], ['学堂', 10]]) });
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
