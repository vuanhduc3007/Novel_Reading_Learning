import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Sentence } from '../../types';
import { tokenize } from '../../utils/tokenizer';
import { WordToken } from '../dictionary/WordToken';
import { translationQueue } from '../translation/translationQueue';
import { useImmersionStore, canWeave, hintStage, repeatedHint, type HintStage } from '../../stores/immersionStore';
import { ChapterRecap } from './ChapterRecap';
import { groupParagraphs, readingUnits, type ReadingUnit } from './readingUnits';
import { matchWords, MAX_SPAN_CHARS, type WordMatch } from './wordMatcher';
import { countEncounters, MAX_PER_CHAPTER } from './exposureTracker';
import { setNextLookupContext } from '../../stores/dictionaryStore';
import styles from './Immersion.module.css';

// An encounter is counted once per sentence per session, and only for text
// read for the first time (see exposureTracker).
const seenSentences = new Set<string>();
const visibilityCallbacks = new WeakMap<Element, () => string[]>();
let observer: IntersectionObserver | null = null;

/**
 * Calls `onVisible` once when the element comes on screen. It returns the
 * words to count; they are recorded together after every sentence that came on
 * screen at the same moment noted what it shows, so recording one never
 * changes the words or hints of another.
 */
function observeOnce(element: Element, onVisible: () => string[]): () => void {
  const record = (words: string[]) => useImmersionStore.getState().recordExposures(words);
  if (typeof IntersectionObserver === 'undefined') {
    record(onVisible());
    return () => undefined;
  }
  observer ??= new IntersectionObserver(entries => {
    // In reading order: a sentence before the furthest one read is not counted.
    const ordered = entries.length < 2 ? entries : [...entries].sort((a, b) =>
      (a.target.compareDocumentPosition(b.target) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const counted: string[] = [];
    for (const entry of ordered) {
      if (!entry.isIntersecting) continue;
      counted.push(...(visibilityCallbacks.get(entry.target)?.() ?? []));
      visibilityCallbacks.delete(entry.target);
      observer?.unobserve(entry.target);
    }
    record(counted);
  }, { threshold: 0.6 });
  visibilityCallbacks.set(element, onVisible);
  observer.observe(element);
  return () => {
    visibilityCallbacks.delete(element);
    observer?.unobserve(element);
  };
}

// Hints each sentence showed when it came on screen. They stay while the
// sentence is mounted, so counting the encounter does not take a hint away
// before it is read. Written before the encounter is recorded, whose store
// update then re-renders the words.
const HINT_ORDER: Record<HintStage, number> = { none: 0, letters: 1, full: 2 };
const shownHints = new Map<string, Map<string, HintStage>>();

function hintFor(state: ReturnType<typeof useImmersionStore.getState>, word: string, sentenceId: string): HintStage {
  if (!state.learning.has(word)) return 'none';
  const now = hintStage(state.progress.get(word)?.exposures ?? 0);
  const shown = shownHints.get(sentenceId)?.get(word) ?? 'none';
  return HINT_ORDER[shown] > HINT_ORDER[now] ? shown : now;
}

/** "nguyên thạch" → "n… t…" */
function firstLetters(text: string): string {
  return text.trim().split(/\s+/).map(syllable => `${Array.from(syllable)[0] ?? ''}…`).join(' ');
}

/** After this many sentences without the word, its hint shows in full again. */
const REMIND_AFTER = 40;

/**
 * Which woven words were shown at least MAX_PER_CHAPTER times shortly before:
 * per sentence, one '1' (repeated) or '0' per match. The same meaning dozens
 * of times on a page only clutters it. Counting starts again at `resumedAt`,
 * the sentence a reader came back to.
 */
export function repeatedMatches(units: ReadingUnit[], matches: Map<string, WordMatch[]>, resumedAt = -1): Map<string, string> {
  const seen = new Map<string, { times: number; at: number }>();
  const result = new Map<string, string>();
  const resumed = resumedAt < 0 ? -1 : units.findIndex(unit => unit.sentence.index >= resumedAt);
  units.forEach((unit, at) => {
    if (at === resumed) seen.clear();
    let flags = '';
    for (const { zh } of matches.get(unit.sentence.id) ?? []) {
      const last = seen.get(zh);
      const times = last && at - last.at <= REMIND_AFTER ? last.times : 0;
      flags += times >= MAX_PER_CHAPTER ? '1' : '0';
      seen.set(zh, { times: times + 1, at });
    }
    if (flags) result.set(unit.sentence.id, flags);
  });
  return result;
}

interface WovenWordProps {
  match: WordMatch;
  /** Shown several times just above: a shorter hint is enough. */
  repeated: boolean;
  sentenceId: string;
  chapterIndex: number;
}

const WovenWord = memo(({ match, repeated, sentenceId, chapterIndex }: WovenWordProps) => {
  const learning = useImmersionStore(s => s.learning.has(match.zh));
  const learnedStage = useImmersionStore(s => hintFor(s, match.zh, sentenceId));
  const shorten = useImmersionStore(s => repeated && !s.asked.has(match.zh));
  const stage = shorten ? repeatedHint(learnedStage) : learnedStage;
  const openCard = useImmersionStore(s => s.openCard);

  const onClick = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    openCard({
      word: match.zh,
      vi: match.vi,
      kind: match.kind,
      anchor: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      element: event.currentTarget,
      chapterIndex,
      // A new word is not asked for yet, even where its hint is shortened.
      quiz: learnedStage !== 'full',
      shortened: shorten,
    });
  };

  const className = `${styles.woven} ${!learning ? styles.known : learnedStage === 'full' ? styles.learning : styles.recalling} ${stage !== 'none' ? styles.withHint : ''}`;
  // The hint floats above the word so it never widens the Chinese characters.
  return (
    <span
      className={className}
      onClick={onClick}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') onClick(event as unknown as React.MouseEvent<HTMLElement>); }}
      role="button"
      tabIndex={0}
      data-woven=""
      data-hint={stage === 'full' ? match.vi : stage === 'letters' ? firstLetters(match.vi) : undefined}
      aria-label={stage === 'full' ? `${match.zh}: ${match.vi}` : learnedStage === 'full' ? `${match.zh} — bấm để xem nghĩa` : `${match.zh} — bấm để thử nhớ rồi xem nghĩa`}
    >
      {match.zh}
    </span>
  );
});
WovenWord.displayName = 'WovenWord';

interface SentenceProps {
  chapterIndex: number;
  unit: ReadingUnit;
  matches: WordMatch[];
  repeated: string;
  showingOriginal: boolean;
  onToggleOriginal: (sentenceId: string) => void;
}

const ImmersionSentence = memo(({ chapterIndex, unit, matches, repeated, showingOriginal, onToggleOriginal }: SentenceProps) => {
  const ref = useRef<HTMLSpanElement>(null);
  // Nothing can be counted before the reading marks and the words are loaded.
  const tracking = useImmersionStore(s => s.sessionStart !== null && s.ready && s.index !== null && s.bookId === unit.sentence.bookId);
  const { sentence, vietnamese } = unit;
  const words = useMemo(() => matches.map(match => match.zh), [matches]);

  useEffect(() => {
    const element = ref.current;
    // Sentences without woven words count too: they mark how far was read, so
    // a new word never replaces Vietnamese already on screen.
    if (!element || !tracking || !vietnamese || seenSentences.has(sentence.id)) return;
    return observeOnce(element, () => {
      if (seenSentences.has(sentence.id)) return [];
      seenSentences.add(sentence.id);
      const state = useImmersionStore.getState();
      shownHints.set(sentence.id, new Map(words.map(word => [word, hintFor(state, word, sentence.id)])));
      return countEncounters(sentence.bookId, chapterIndex, sentence.index, words);
    });
  }, [sentence.id, sentence.bookId, sentence.index, chapterIndex, words, tracking, vietnamese]);
  useEffect(() => () => { shownHints.delete(sentence.id); }, [sentence.id]);

  if (unit.merged) {
    return <span ref={ref} data-sentence-id={sentence.id} data-chapter-id={sentence.chapterId} />;
  }

  const select = () => onToggleOriginal(sentence.id);

  if (!vietnamese) {
    const status = sentence.translationStatus;
    return (
      <span ref={ref} className={styles.pending} data-sentence-id={sentence.id} data-chapter-id={sentence.chapterId}>
        {status === 'failed' ? (
          <button className={styles.retry} onClick={() => translationQueue.retry(sentence)}>
            <RotateCcw size={12} /> {sentence.chineseText}
          </button>
        ) : (
          <span className={styles.pendingText} onClick={select} title="Đang dịch — bấm để xem câu gốc">
            {sentence.chineseText}
          </span>
        )}{' '}
      </span>
    );
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  matches.forEach((match, position) => {
    if (match.viStart > cursor) parts.push(vietnamese.slice(cursor, match.viStart));
    parts.push(<WovenWord key={position} match={match} repeated={repeated[position] === '1'} sentenceId={sentence.id} chapterIndex={chapterIndex} />);
    cursor = match.viEnd;
  });
  if (cursor < vietnamese.length) parts.push(vietnamese.slice(cursor));

  return (
    <span
      ref={ref}
      className={`${styles.sentence} ${showingOriginal ? styles.selected : ''} ${unit.source === 'machine' ? styles.machine : ''}`}
      data-sentence-id={sentence.id}
      data-chapter-id={sentence.chapterId}
      onClick={select}
    >
      {parts}{' '}
    </span>
  );
});
ImmersionSentence.displayName = 'ImmersionSentence';

/**
 * The Chinese sentence. Words woven into the Vietnamese (being learned or
 * known) are marked, located by characters so the marking does not depend on
 * how the browser segments the sentence.
 */
function Original({ unit, matches }: { unit: ReadingUnit; matches: WordMatch[] }) {
  const parts = useMemo(() => {
    const chars = Array.from(unit.chinese);
    const marked = new Array<boolean>(chars.length).fill(false);
    const result: Array<{ text: string; woven: boolean }> = [];
    for (const word of new Set(matches.map(match => match.zh))) {
      const target = Array.from(word);
      for (let at = 0; at + target.length <= chars.length; at++) {
        if (target.every((char, k) => chars[at + k] === char)) {
          for (let k = 0; k < target.length; k++) marked[at + k] = true;
        }
      }
    }
    chars.forEach((char, at) => {
      const last = result[result.length - 1];
      if (last && last.woven === marked[at]) last.text += char;
      else result.push({ text: char, woven: marked[at]! });
    });
    return result;
  }, [unit.chinese, matches]);
  // A word looked up here can be paired with this translation (dictionary panel).
  const rememberContext = () => setNextLookupContext({ chinese: unit.chinese, vietnamese: unit.vietnamese ?? '' });
  return (
    <p className={styles.original} onClickCapture={rememberContext}>
      {parts.map((part, partIndex) =>
        tokenize(part.text).map((token, index) =>
          token.isWord ? (
            <span key={`${partIndex}-${index}`} className={part.woven ? styles.originalHighlight : undefined}>
              <WordToken word={token.text} />
            </span>
          ) : (
            <span key={`${partIndex}-${index}`}>{token.text}</span>
          ),
        ),
      )}
    </p>
  );
}

const NO_MATCHES: WordMatch[] = [];

/** The words of the sentence that may be shown in Chinese, as a cache key. */
function shownWords(chinese: string, shown: (word: string) => boolean): string {
  const chars = Array.from(chinese);
  const found = new Set<string>();
  for (let start = 0; start < chars.length; start++) {
    for (let length = 1; length <= MAX_SPAN_CHARS && start + length <= chars.length; length++) {
      const word = chars.slice(start, start + length).join('');
      if (shown(word)) found.add(word);
    }
  }
  return [...found].join(' ');
}

interface CachedMatches {
  key: string;
  chinese: string;
  vietnamese: string;
  context: unknown[];
  matches: WordMatch[];
}

/**
 * A meaning longer than its word sticks out on both sides; next to the edge of
 * the page that would cut it off. Moves only the hint (a transform), so no
 * text is laid out again.
 */
function keepHintsInside(chapter: HTMLElement): void {
  const { left, right } = chapter.getBoundingClientRect();
  const moves: Array<[HTMLElement, number]> = [];
  for (const word of chapter.querySelectorAll<HTMLElement>('[data-hint]')) {
    const box = word.getBoundingClientRect();
    const half = parseFloat(getComputedStyle(word, '::after').width) / 2;
    const middle = (box.left + box.right) / 2;
    if (!half) continue;
    moves.push([word, Math.max(0, left - (middle - half)) - Math.max(0, middle + half - right)]);
  }
  for (const [word, move] of moves) {
    if (move) word.style.setProperty('--hint-shift', `${move}px`);
    else word.style.removeProperty('--hint-shift');
  }
}

interface ImmersionChapterProps {
  chapterIndex: number;
  sentences: Sentence[];
}

/** Vietnamese-first rendering of one chapter, paragraph by paragraph. */
export function ImmersionChapter({ chapterIndex, sentences }: ImmersionChapterProps) {
  const index = useImmersionStore(s => s.index);
  const learning = useImmersionStore(s => s.learning);
  const known = useImmersionStore(s => s.known);
  const sessionStart = useImmersionStore(s => s.sessionStart);
  const resumedAt = useImmersionStore(s => (s.resumedAt?.chapter === chapterIndex ? s.resumedAt.sentence : undefined));
  const asked = useImmersionStore(s => s.asked);
  const visibleFrom = useImmersionStore(s => s.visibleFrom);
  const metBefore = useImmersionStore(s => s.metBefore);
  const freeWords = useImmersionStore(s => s.freeWords);
  const userLexicon = useImmersionStore(s => s.userLexicon);
  const [openOriginals, setOpenOriginals] = useState<Set<string>>(() => new Set());

  const recapEnabled = useImmersionStore(s => s.recapEnabled);
  const matchCache = useRef(new Map<string, CachedMatches>());

  const units = useMemo(() => readingUnits(sentences), [sentences]);
  // What is woven in: known words and words met in earlier sessions
  // everywhere; words new in this session only in text not read before, from
  // where each was introduced. Only words that may be shown here are matched
  // first, so a longer span not shown here cannot take their place; compounds
  // (古月方源 = 古月 + 方源) are matched as their parts (isCompound).
  // The result depends on the word sets only through the words found in the
  // sentence, so a new or known word re-matches just the sentences it is in.
  const shownMatches = useMemo(() => {
    const result = new Map<string, WordMatch[]>();
    if (!index) return result;
    const state = { known, learning, visibleFrom, sessionStart, metBefore };
    for (const unit of units) {
      if (!unit.vietnamese) continue;
      const sentence = unit.sentence.index;
      const shown = (word: string) => canWeave(word, chapterIndex, sentence, state);
      const key = shownWords(unit.chinese, shown);
      const context = [index, freeWords, userLexicon];
      let cached = matchCache.current.get(unit.sentence.id);
      if (!cached || cached.key !== key || cached.chinese !== unit.chinese || cached.vietnamese !== unit.vietnamese
        || cached.context.some((value, at) => value !== context[at])) {
        const matches = key === '' ? NO_MATCHES
          : matchWords(unit.chinese, unit.vietnamese, index, { prefer: shown, isFreeWord: word => freeWords.has(word), userLexicon })
            .filter(match => shown(match.zh));
        cached = { key, chinese: unit.chinese, vietnamese: unit.vietnamese, context, matches };
        matchCache.current.set(unit.sentence.id, cached);
      }
      result.set(unit.sentence.id, cached.matches);
    }
    return result;
  }, [units, index, learning, known, visibleFrom, sessionStart, metBefore, freeWords, userLexicon, chapterIndex]);

  const repeated = useMemo(() => repeatedMatches(units, shownMatches, resumedAt), [units, shownMatches, resumedAt]);
  const paragraphs = useMemo(() => groupParagraphs(units), [units]);

  const chapterRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const chapter = chapterRef.current;
    if (!chapter) return;
    if (typeof ResizeObserver === 'undefined') { keepHintsInside(chapter); return; }
    // Runs once now (also when a shortened hint grew back), then when the font
    // size, width or text changes.
    const resize = new ResizeObserver(() => keepHintsInside(chapter));
    resize.observe(chapter);
    return () => resize.disconnect();
  }, [shownMatches, asked]);

  const toggleOriginal = useCallback((sentenceId: string) => {
    setOpenOriginals(previous => {
      const next = new Set(previous);
      if (next.has(sentenceId)) next.delete(sentenceId);
      else next.add(sentenceId);
      return next;
    });
  }, []);

  return (
    <div ref={chapterRef} className={styles.chapter}>
      {paragraphs.map(paragraph => {
        const first = paragraph[0]!.sentence.id;
        const opened = paragraph.filter(unit => openOriginals.has(unit.sentence.id));
        return (
          <div key={first} className={styles.paragraph}>
            <p className={styles.text}>
              {paragraph.map(unit => (
                <ImmersionSentence
                  key={unit.sentence.id}
                  chapterIndex={chapterIndex}
                  unit={unit}
                  matches={shownMatches.get(unit.sentence.id) ?? NO_MATCHES}
                  repeated={repeated.get(unit.sentence.id) ?? ''}
                  showingOriginal={openOriginals.has(unit.sentence.id)}
                  onToggleOriginal={toggleOriginal}
                />
              ))}
            </p>
            {opened.map(unit => (
              <Original key={unit.sentence.id} unit={unit} matches={shownMatches.get(unit.sentence.id) ?? NO_MATCHES} />
            ))}
          </div>
        );
      })}
      {recapEnabled && units.length > 0 && (
        <ChapterRecap chapterIndex={chapterIndex} units={units} matches={shownMatches} />
      )}
    </div>
  );
}
