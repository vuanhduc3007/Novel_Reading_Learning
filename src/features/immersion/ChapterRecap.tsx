import React, { useState } from 'react';
import { useImmersionStore, HINT_EXPOSURES, RECALL_STREAK, streakOf } from '../../stores/immersionStore';
import { usePinyin } from './pinyin';
import type { ReadingUnit } from './readingUnits';
import { SpeakButton } from './SpeakButton';
import type { WordMatch } from './wordMatcher';
import styles from './Immersion.module.css';

export const RECAP_WORDS = 3;
/** Of these, words about to become known: the last check before the app stops asking. */
const ALMOST_KNOWN_WORDS = 1;
const ALMOST_KNOWN_STREAK = RECALL_STREAK - 5;

/** Words to ask about, by their streak: one about to become known, then the shakiest. */
export function recapOrder(words: string[], streak: (word: string) => number): string[] {
  const shaky = [...words].sort((a, b) => streak(a) - streak(b));
  const almost = shaky.filter(word => streak(word) >= ALMOST_KNOWN_STREAK).slice(-ALMOST_KNOWN_WORDS);
  return [...almost, ...shaky.filter(word => !almost.includes(word))];
}

export interface RecapItem {
  word: string;
  vi: string;
  sentenceId: string;
  vietnamese: string;
  /** Spans of `vietnamese` replaced by the word. */
  spans: Array<[number, number]>;
}

/** The latest sentence of the chapter for each word woven into it. */
function lastSentences(units: ReadingUnit[], matches: Map<string, WordMatch[]>): Map<string, RecapItem> {
  const items = new Map<string, RecapItem>();
  for (const unit of units) {
    if (!unit.vietnamese) continue;
    for (const match of matches.get(unit.sentence.id) ?? []) {
      const previous = items.get(match.zh);
      if (previous?.sentenceId === unit.sentence.id) previous.spans.push([match.viStart, match.viEnd]);
      else items.set(match.zh, { word: match.zh, vi: match.vi, sentenceId: unit.sentence.id, vietnamese: unit.vietnamese, spans: [[match.viStart, match.viEnd]] });
    }
  }
  return items;
}

interface ChapterRecapProps {
  chapterIndex: number;
  units: ReadingUnit[];
  matches: Map<string, WordMatch[]>;
}

/**
 * One quiet line at the end of a chapter: recall up to three of its words that
 * no longer show their meaning, each in a sentence just read. Never opens by
 * itself; scrolling on skips it.
 */
export function ChapterRecap({ chapterIndex, units, matches }: ChapterRecapProps) {
  const progress = useImmersionStore(s => s.progress);
  const learning = useImmersionStore(s => s.learning);
  const canAnswer = useImmersionStore(s => s.canAnswer);
  const answerRecall = useImmersionStore(s => s.answerRecall);
  const graduated = useImmersionStore(s => s.graduated);
  const knownWords = useImmersionStore(s => s.known);
  const [items, setItems] = useState<RecapItem[] | null>(null);
  const [step, setStep] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [remembered, setRemembered] = useState(0);
  const item = items?.[step];
  const pinyin = usePinyin(item?.word ?? null);

  // Words being recalled that were met in this chapter.
  const words = new Set<string>();
  for (const list of matches.values()) for (const match of list) words.add(match.zh);
  const candidates = recapOrder(
    [...words].filter(word => learning.has(word) && (progress.get(word)?.exposures ?? 0) >= HINT_EXPOSURES && canAnswer(word, chapterIndex)),
    word => streakOf(progress.get(word)),
  );

  const start = () => {
    const sentences = lastSentences(units, matches);
    const chosen = candidates.map(word => sentences.get(word)).filter((entry): entry is RecapItem => Boolean(entry)).slice(0, RECAP_WORDS);
    setItems(chosen);
    setStep(0);
    setRevealed(false);
    setRemembered(0);
  };
  const answer = (correct: boolean) => {
    if (!item) return;
    answerRecall(item.word, correct, chapterIndex);
    if (correct) setRemembered(count => count + 1);
    setRevealed(false);
    setStep(current => current + 1);
  };

  const newlyKnown = [...graduated].filter(([word, chapter]) => chapter === chapterIndex && knownWords.has(word)).map(([word]) => word);
  const known = newlyKnown.length > 0 ? `Chương này thuộc thêm: ${newlyKnown.join(', ')}` : '';

  if (!item) {
    const done = items !== null && items.length > 0;
    return (
      <div className={styles.recap}>
        {done
          ? <span>Nhớ {remembered}/{items.length} từ.</span>
          : candidates.length > 0 && (
            <button className={styles.recapStart} onClick={start}>
              Nhớ lại {Math.min(RECAP_WORDS, candidates.length)} từ vừa gặp
            </button>
          )}
        {known && <span>{known}</span>}
      </div>
    );
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const [from, to] of item.spans) {
    parts.push(item.vietnamese.slice(cursor, from), <span key={from} className={styles.recapWord}>{item.word}</span>);
    cursor = to;
  }
  parts.push(item.vietnamese.slice(cursor));

  return (
    <div className={`${styles.recap} ${styles.recapOpen}`} role="group" aria-label="Nhớ lại từ vừa gặp">
      <div className={styles.recapHead}>
        <span>{step + 1}/{items!.length}</span>
        <button className={styles.recapStart} onClick={() => setItems(null)}>Thôi</button>
      </div>
      <p className={styles.recapSentence}>{parts}</p>
      {revealed ? (
        <>
          <div className={styles.recapAnswer}>
            <span className={styles.recapWord}>{item.word}</span>
            <SpeakButton text={item.word} className={styles.iconButton} />
            <span className={styles.cardPinyin}>{pinyin}</span>
            <strong>{item.vi}</strong>
          </div>
          <div className={styles.answers}>
            <button className={styles.answer} onClick={() => answer(false)}>Chưa nhớ</button>
            <button className={`${styles.answer} ${styles.primary}`} onClick={() => answer(true)}>Nhớ đúng</button>
          </div>
        </>
      ) : (
        <button className={styles.cover} onClick={() => setRevealed(true)}>
          <strong>{item.word} nghĩa là gì?</strong>
          <span>Bấm để xem</span>
        </button>
      )}
    </div>
  );
}
