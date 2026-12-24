import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, X, RotateCcw, EyeOff } from 'lucide-react';
import { useImmersionStore, hintStage, HINT_EXPOSURES, RECALL_STREAK, streakOf } from '../../stores/immersionStore';
import { useDictionaryStore } from '../../stores/dictionaryStore';
import { useToast } from '../../components/Toast/ToastContext';
import { usePinyin } from './pinyin';
import { MAX_PER_CHAPTER } from './exposureTracker';
import { relatedWords } from './relatedWords';
import { SpeakButton } from './SpeakButton';
import { displayReadings, syllableKey } from './wordMatcher';
import styles from './Immersion.module.css';

/** The card closes once the tapped word has moved this far (scrolling). */
const MOVED_PX = 8;
/** Room a quiz card needs once its meaning is shown, so it does not change sides then. */
const REVEALED_HEIGHT = 340;

/** Words standing on the other side of their noun than in Vietnamese, with an example. */
const WORD_ORDER: Record<string, string> = {
  这: 'Tiếng Trung đặt 这 trước: 这个人 = người này.',
  那: 'Tiếng Trung đặt 那 trước: 那个人 = người kia.',
  什么: 'Tiếng Trung đặt 什么 trước danh từ: 什么事 = chuyện gì.',
  上: 'Tiếng Trung đặt 上 sau danh từ: 山上 = trên núi.',
  下: 'Tiếng Trung đặt 下 sau danh từ: 山下 = dưới núi.',
  里: 'Tiếng Trung đặt 里 sau danh từ: 山里 = trong núi.',
  中: 'Tiếng Trung đặt 中 sau danh từ: 水中 = trong nước.',
  外: 'Tiếng Trung đặt 外 sau danh từ: 门外 = ngoài cửa.',
  后: 'Tiếng Trung đặt 后 sau danh từ: 门后 = sau cửa.',
  大: 'Tiếng Trung đặt 大 trước: 大山 = núi lớn.',
  小: 'Tiếng Trung đặt 小 trước: 小山 = núi nhỏ.',
};

/**
 * A tap outside the card only closes it: the click that follows must not also
 * open the sentence underneath. Another woven word may still be opened.
 */
function swallowNextClick(target: Element) {
  if (!target.closest('#reader-scroll-container') || target.closest('[data-woven]')) return;
  const swallow = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    stop();
  };
  // A scroll gesture is not followed by a click.
  const released = () => setTimeout(stop, 350);
  const stop = () => {
    window.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerup', released, true);
    window.removeEventListener('pointercancel', stop, true);
  };
  window.addEventListener('click', swallow, true);
  window.addEventListener('pointerup', released, true);
  window.addEventListener('pointercancel', stop, true);
}

/** Card for a Chinese word woven into the Vietnamese text. */
export function WordCard() {
  const card = useImmersionStore(s => s.card);
  const closeCard = useImmersionStore(s => s.closeCard);
  const revealCard = useImmersionStore(s => s.revealCard);
  const answerRecall = useImmersionStore(s => s.answerRecall);
  const setStatus = useImmersionStore(s => s.setStatus);
  const data = useImmersionStore(s => s.data);
  const stats = useImmersionStore(s => s.stats);
  const entry = useImmersionStore(s => (card ? s.progress.get(card.word) : undefined));
  const isKnown = useImmersionStore(s => (card ? s.known.has(card.word) : false));
  const pinyin = usePinyin(card?.word ?? null);
  const { showToast } = useToast();
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const word = card?.word;
  const covered = Boolean(card?.quiz && !card.revealed);

  const related = useMemo(() => {
    if (!word || covered) return [];
    const { progress } = useImmersionStore.getState();
    const met = [...progress.values()].filter(item => item.exposures > 0 && item.status !== 'ignored').map(item => item.word);
    const meanings = new Map((stats?.words ?? []).map(([zh, , vi]) => [zh, vi]));
    return relatedWords(word, met, other => meanings.get(other), data);
  }, [word, covered, stats, data]);

  useLayoutEffect(() => {
    if (!card || !ref.current) {
      setPosition(null);
      return;
    }
    const width = ref.current.offsetWidth;
    const height = ref.current.offsetHeight;
    const margin = 8;
    const left = Math.min(Math.max(margin, card.anchor.x + card.anchor.width / 2 - width / 2), window.innerWidth - width - margin);
    const below = card.anchor.y + card.anchor.height + margin;
    const needed = card.quiz ? Math.max(height, REVEALED_HEIGHT) : height;
    const top = below + needed > window.innerHeight - margin ? Math.max(margin, card.anchor.y - height - margin) : below;
    setPosition({ left, top });
  }, [card, pinyin, related]);

  useEffect(() => {
    if (!card) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeCard(); };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!ref.current || ref.current.contains(target)) return;
      swallowNextClick(target);
      closeCard();
    };
    // Scroll events do not bubble: listen while they are captured. Text kept
    // in place while the page around it changes height is not scrolling.
    const onScroll = () => {
      const { element, anchor } = card;
      if (!element?.isConnected || Math.abs(element.getBoundingClientRect().top - anchor.y) > MOVED_PX) closeCard();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [card, closeCard]);

  if (!card) return null;

  const chars = Array.from(card.word);
  const viSyllables = card.vi.split(/\s+/);
  // Where the meaning is the Hán-Việt reading (元石 nguyên thạch, 少年 thiếu
  // niên) every character has the syllable at its position; otherwise show the
  // usual reading of each character, which is not what the word means.
  const sounds = viSyllables.length === chars.length && chars.every((char, index) =>
    data?.readings[char]?.split('|').some(reading => syllableKey(reading) === syllableKey(viSyllables[index]!)));
  const usual = displayReadings(card.word, data);
  const readings = chars.map((_, index) => (sounds ? viSyllables[index]!.toLowerCase() : usual[index] ?? '—'));
  // 这 as "đây" stands alone: there is no noun to put it before.
  const order = card.vi.toLowerCase() === 'đây' ? undefined : WORD_ORDER[card.word];
  const exposures = entry?.exposures ?? 0;

  const lookUp = () => {
    closeCard();
    void useDictionaryStore.getState().handleWordClick(card.word);
  };
  const answer = (remembered: boolean) => {
    const result = answerRecall(card.word, remembered, card.chapterIndex);
    // Answered: closing must not count as "not remembered" as well.
    useImmersionStore.setState({ card: null });
    if (result === 'known') showToast(`Đã thuộc: ${card.word}`, 'success');
  };
  const mark = (status: 'known' | 'learning' | 'ignored') => {
    setStatus(card.word, status);
    useImmersionStore.setState({ card: null });
  };

  const status = isKnown
    ? 'Đã thuộc. Từ này luôn hiện bằng chữ Hán.'
    : hintStage(exposures) === 'full'
      ? `Từ mới · đã gặp ${exposures}/${HINT_EXPOSURES} lần (mỗi chương tính nhiều nhất ${MAX_PER_CHAPTER})`
      : `Đang tự nhớ · ${Math.min(streakOf(entry), RECALL_STREAK)}/${RECALL_STREAK}`;

  return (
    <div
      ref={ref}
      className={styles.card}
      style={position ? { left: position.left, top: position.top } : { visibility: 'hidden', left: 0, top: 0 }}
      role="dialog"
      aria-label={`Từ ${card.word}`}
    >
      <div className={styles.cardHeader}>
        <span className={styles.cardWord}>{card.word}</span>
        <SpeakButton text={card.word} className={styles.iconButton} />
        <button className={`${styles.iconButton} ${styles.cardClose}`} onClick={closeCard} aria-label="Đóng">
          <X size={20} />
        </button>
      </div>
      <div className={styles.cardPinyin}>{pinyin || '…'}</div>
      {covered ? (
        <button className={styles.cover} onClick={revealCard}>
          <strong>Bạn nhớ nghĩa không?</strong>
          <span>Bấm để xem</span>
        </button>
      ) : (
        <>
          {!sounds && <div className={`${styles.cardLabel} ${styles.cardSounds}`}>Âm Hán-Việt</div>}
          <div className={styles.cardChars}>
            {chars.map((char, index) => (
              <span key={index} className={styles.cardChar}>
                <span className={styles.cardCharHan}>{char}</span>
                <span className={styles.cardCharReading}>{readings[index]}</span>
              </span>
            ))}
          </div>
          <div className={styles.cardMeaning}>
            <span className={styles.cardLabel}>Nghĩa trong câu:</span> {card.vi}
          </div>
          {order && <div className={styles.cardOrder}>{order}</div>}
          {related.length > 0 && (
            <div className={styles.cardRelated}>
              <span className={styles.cardLabel}>Từ chung chữ đã gặp:</span>
              {related.map(item => (
                <span key={item.word} className={styles.relatedWord}>
                  <span className={styles.relatedHan}>{item.word}</span> {item.meaning}
                </span>
              ))}
            </div>
          )}
          {card.quiz && (
            <div className={styles.answers}>
              <button className={styles.answer} onClick={() => answer(false)}>Chưa nhớ</button>
              <button className={`${styles.answer} ${styles.primary}`} onClick={() => answer(true)}>Nhớ đúng</button>
            </div>
          )}
          <div className={styles.cardStatus}>{status}</div>
          <div className={styles.cardActions}>
            {isKnown ? (
              <button className={styles.cardButton} onClick={() => mark('learning')}>
                <RotateCcw size={14} /> Học lại
              </button>
            ) : (
              <button className={styles.cardButton} onClick={() => mark('known')} title="Luôn hiện chữ Hán, không hỏi lại">
                <Check size={14} /> Đã thuộc hẳn
              </button>
            )}
            <button className={styles.cardButton} onClick={lookUp}>
              <BookOpen size={14} /> Từ điển
            </button>
            {!isKnown && (
              <button className={styles.cardButton} onClick={() => mark('ignored')} title="Không chèn từ này nữa">
                <EyeOff size={14} /> Bỏ qua
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
