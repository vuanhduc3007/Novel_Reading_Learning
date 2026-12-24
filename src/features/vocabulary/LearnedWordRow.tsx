import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, EyeOff, RotateCcw } from 'lucide-react';
import type { WordProgress } from '../../types';
import { flushWordProgress, RECALL_STREAK, streakOf, useImmersionStore } from '../../stores/immersionStore';
import { loadHanViet, type LoadedHanViet } from '../immersion/hanVietData';
import { usePinyin } from '../immersion/pinyin';
import { relatedWords, type RelatedWord } from '../immersion/relatedWords';
import { SpeakButton } from '../immersion/SpeakButton';
import { findExample, groupOf, type ExampleSentence } from './learnedWords';
import styles from './VocabularyPage.module.css';

interface LearnedWordRowProps {
  entry: WordProgress;
  meaning: string;
  meanings: Map<string, string>;
  met: string[];
}

function highlight(text: string, word: string) {
  return text.split(word).map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && <mark className={styles.mark}>{word}</mark>}
      {part}
    </React.Fragment>
  ));
}

/** One word being learned; opening it shows a sentence already read. */
export function LearnedWordRow({ entry, meaning, meanings, met }: LearnedWordRowProps) {
  const { word } = entry;
  const group = groupOf(entry);
  const [open, setOpen] = useState(false);
  const [example, setExample] = useState<ExampleSentence | null | undefined>(undefined);
  const [related, setRelated] = useState<RelatedWord[]>([]);
  const pinyin = usePinyin(open ? word : null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadHanViet()
      .then(async ({ data, index }: LoadedHanViet) => {
        if (cancelled) return;
        setRelated(relatedWords(word, met, other => meanings.get(other), data));
        const found = await findExample(word, index, useImmersionStore.getState().userLexicon);
        if (!cancelled) setExample(found);
      })
      .catch(() => { if (!cancelled) setExample(null); });
    return () => { cancelled = true; };
    // `met` and `meanings` only matter when the row is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, word]);

  const mark = async (status: 'known' | 'learning' | 'ignored') => {
    // Opened without reading first: the store has no progress loaded yet.
    if (!useImmersionStore.getState().progress.has(word)) await useImmersionStore.getState().reloadProgress();
    useImmersionStore.getState().setStatus(word, status);
    await flushWordProgress();
  };
  const streak = Math.min(streakOf(entry), RECALL_STREAK);

  return (
    <li className={styles.row}>
      <div className={styles.rowMain}>
        <button className={styles.rowToggle} onClick={() => setOpen(value => !value)} aria-expanded={open}>
          <span className={styles.rowWord}>{word}</span>
          <span className={styles.rowMeaning}>{meaning || '—'}</span>
          {group === 'recalling' && (
            <span className={styles.streak} title={`Đã tự nhớ ${streak}/${RECALL_STREAK} lần`}>
              <span className={styles.streakTrack}><span className={styles.streakFill} style={{ width: `${(streak / RECALL_STREAK) * 100}%` }} /></span>
              {streak}/{RECALL_STREAK}
            </span>
          )}
          <ChevronDown size={16} className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} />
        </button>
        <SpeakButton text={word} className={styles.rowIcon} />
      </div>
      {open && (
        <div className={styles.rowDetail}>
          {pinyin && <div className={styles.rowPinyin}>{pinyin}</div>}
          {example && (
            <div className={styles.example}>
              <p className={styles.exampleChinese}>{highlight(example.chinese, word)}</p>
              <p className={styles.exampleVietnamese}>
                {example.vietnamese.slice(0, example.from)}
                <mark className={styles.mark}>{example.vietnamese.slice(example.from, example.to)}</mark>
                {example.vietnamese.slice(example.to)}
              </p>
            </div>
          )}
          {example === undefined && <p className={styles.note}>Đang tìm câu trong sách…</p>}
          {example === null && <p className={styles.note}>Chưa có câu nào chứa từ này trong các chương vừa đọc.</p>}
          {related.length > 0 && (
            <p className={styles.note}>
              Từ chung chữ đã gặp: {related.map(item => `${item.word} ${item.meaning}`).join(' · ')}
            </p>
          )}
          {group === 'known' || group === 'ignored' ? (
            <button className={styles.rowAction} onClick={() => void mark('learning')}><RotateCcw size={14} /> Học lại</button>
          ) : (
            <div className={styles.rowActions}>
              <button className={styles.rowAction} onClick={() => void mark('known')}><Check size={14} /> Đã thuộc hẳn</button>
              <button className={styles.rowAction} onClick={() => void mark('ignored')} title="Không chèn từ này nữa"><EyeOff size={14} /> Bỏ qua</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
