import React, { useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { useReaderStore, CONTENT_WIDTHS, noteUserMoved } from '../../stores/readerStore';
import { flushWordProgress } from '../../stores/immersionStore';
import { flushExposureMark } from '../immersion/exposureTracker';
import { ChapterBlock } from './ChapterBlock';
import { Skeleton } from '../../components';
import { ReferenceBanner } from '../immersion/ReferenceBanner';
import { useSyncStore } from '../../stores/syncStore';
import styles from './ReaderContent.module.css';

// Throttle utility (inline)
type Throttled<T extends (...args: any[]) => void> = T & { cancel: () => void };

function throttle<T extends (...args: any[]) => void>(fn: T, ms: number): Throttled<T> {
  let lastCall = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const throttled = ((...args: any[]) => {
    const now = Date.now();
    if (now - lastCall >= ms) {
      lastCall = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        lastCall = Date.now();
        timer = null;
        fn(...args);
      }, ms - (now - lastCall));
    }
  }) as Throttled<T>;
  throttled.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return throttled;
}

/**
 * The sentence being read is the last one starting at or above this line
 * (just below the top bar), and a restored position puts that sentence on
 * this line. Detection and restoration use the same line, so opening the book
 * finds exactly the sentence that was saved (no drift, nothing hidden under
 * the top bar).
 */
const READING_LINE = 64;

export function ReaderContent() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const positionRestoredRef = useRef(false);

  // Read store state (individual selectors to minimize re-renders)
  const chapters = useReaderStore(s => s.chapters);
  const bookId = useReaderStore(s => s.bookId);
  const currentChapterIndex = useReaderStore(s => s.currentChapterIndex);
  const chapterSentences = useReaderStore(s => s.chapterSentences);
  const loadingChapterIds = useReaderStore(s => s.loadingChapterIds);
  const chapterHeights = useReaderStore(s => s.chapterHeights);
  const readingMode = useReaderStore(s => s.readingMode);
  const readingSizeValues = useReaderStore(s => s.readingSizeValues);
  const lineHeightMultiplier = useReaderStore(s => s.lineHeightMultiplier);
  const contentWidth = useReaderStore(s => s.contentWidth);
  const chineseFont = useReaderStore(s => s.chineseFont);
  const jumpTargetChapterIndex = useReaderStore(s => s.jumpTargetChapterIndex);
  const jumpTargetSentenceId = useReaderStore(s => s.jumpTargetSentenceId);
  // Read once (not subscribed): re-rendering every chapter placeholder on each
  // sentence change while scrolling is wasted work.
  const initialPositionRef = useRef({
    chapterIndex: currentChapterIndex,
    sentenceId: useReaderStore.getState().currentSentenceId,
  });

  // Actions
  const loadChapterSentences = useReaderStore(s => s.loadChapterSentences);
  const setCurrentChapter = useReaderStore(s => s.setCurrentChapter);
  const setCurrentSentence = useReaderStore(s => s.setCurrentSentence);
  const updateChapterHeight = useReaderStore(s => s.updateChapterHeight);
  const saveReadingPosition = useReaderStore(s => s.saveReadingPosition);
  const clearJumpTarget = useReaderStore(s => s.clearJumpTarget);
  const setTopBarVisible = useReaderStore(s => s.setTopBarVisible);
  const resetChapterHeights = useReaderStore(s => s.resetChapterHeights);

  // --- Scroll anchoring -------------------------------------------------
  // Chapters outside the current ±1 window are placeholders of estimated
  // height. When one becomes real content above the reader (or a chapter
  // above changes height for any other reason) the text would shift under
  // the reader's eyes; worse, the chapter detector then sees a different
  // chapter at the top and loads its neighbours, cascading through chapters.
  // Keep the element at the top of the viewport where it was instead. This
  // is done in JS because Safari has no CSS scroll anchoring.
  const anchorRef = useRef<{ element: Element; top: number; selector: string } | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const captureAnchor = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const box = container.getBoundingClientRect();
    const probeY = box.top + Math.min(160, box.height / 3);
    const hit = document.elementFromPoint(box.left + box.width / 2, probeY);
    const inside = hit && container.contains(hit) ? hit : null;
    let target = inside?.closest('[data-sentence-id]') ?? null;
    if (!target) {
      // Between two paragraphs, or something covers the text (the settings
      // panel). Take the next sentence, not just the chapter: text before it
      // in the chapter can change height too.
      const below = (element: Element) => element.getBoundingClientRect().bottom > probeY;
      const chapter = inside?.closest('[data-chapter-index]')
        ?? Array.from(container.querySelectorAll('[data-chapter-index]')).find(below);
      target = (chapter && Array.from(chapter.querySelectorAll('[data-sentence-id]')).find(below)) ?? chapter ?? null;
    }
    if (!target) {
      anchorRef.current = null;
      return;
    }
    const sentenceId = target.getAttribute('data-sentence-id');
    const selector = sentenceId
      ? `[data-sentence-id="${sentenceId}"]`
      : `[data-chapter-index="${target.getAttribute('data-chapter-index')}"]`;
    anchorRef.current = { element: target, top: target.getBoundingClientRect().top, selector };
  }, []);

  const restoreAnchor = useCallback(() => {
    const anchor = anchorRef.current;
    const container = scrollRef.current;
    if (!anchor || !container) return;
    // Switching reading mode re-renders the sentence with a new element.
    if (!anchor.element.isConnected) {
      const replacement = container.querySelector(anchor.selector);
      if (!replacement) return;
      anchor.element = replacement;
    }
    if (!positionRestoredRef.current || useReaderStore.getState().jumpTargetChapterIndex !== null) return;
    const delta = anchor.element.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) container.scrollTop += delta;
    anchor.top = anchor.element.getBoundingClientRect().top;
  }, []);

  // After every render (chapters mounted/unmounted, heights measured)…
  useLayoutEffect(() => {
    restoreAnchor();
  });

  // …and whenever content inside a chapter changes size on its own.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => restoreAnchor());
    observer.observe(content);
    return () => observer.disconnect();
  }, [restoreAnchor]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.addEventListener('scroll', captureAnchor, { passive: true });
    return () => container.removeEventListener('scroll', captureAnchor);
  }, [captureAnchor]);

  // Heights measured with other layout settings are wrong now; keep only the
  // mounted chapters, which re-measure themselves.
  const layoutKey = `${readingMode}|${readingSizeValues.cnSize}|${lineHeightMultiplier}|${contentWidth}|${chineseFont}`;
  const previousLayoutKey = useRef(layoutKey);
  useEffect(() => {
    if (previousLayoutKey.current === layoutKey) return;
    previousLayoutKey.current = layoutKey;
    const state = useReaderStore.getState();
    const keep = state.chapters
      .slice(Math.max(0, state.currentChapterIndex - 1), state.currentChapterIndex + 2)
      .map(chapter => chapter.id);
    resetChapterHeights(keep);
  }, [layoutKey, resetChapterHeights]);

  // Placeholder height for a chapter that is not rendered: its measured
  // height, or its sentence count times the average measured so far.
  const averageSentenceHeight = useMemo(() => {
    let height = 0;
    let sentences = 0;
    for (const chapter of chapters) {
      const measured = chapterHeights[chapter.id];
      if (measured === undefined || chapter.sentenceCount === 0) continue;
      height += measured;
      sentences += chapter.sentenceCount;
    }
    if (sentences >= 50) return height / sentences;
    return readingMode === 'vietnamese_first' ? 40 : 65;
  }, [chapters, chapterHeights, readingMode]);
  const estimatedHeight = (chapterId: string, sentenceCount: number) =>
    chapterHeights[chapterId] ?? Math.round(sentenceCount * averageSentenceHeight + 140);

  // ReaderPage is reused when only :bookId changes. Reset per-book refs so a
  // prior book cannot suppress restoration or a bookmark jump for the next one.
  useEffect(() => {
    positionRestoredRef.current = false;
    const state = useReaderStore.getState();
    initialPositionRef.current = { chapterIndex: state.currentChapterIndex, sentenceId: state.currentSentenceId };
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, [bookId]);

  // Determine which chapters should be mounted (current ± 1)
  const mountedRange = useMemo(() => ({
    start: Math.max(0, currentChapterIndex - 1),
    end: Math.min(chapters.length - 1, currentChapterIndex + 1),
  }), [currentChapterIndex, chapters.length]);

  // Ensure chapters in range are loaded
  useEffect(() => {
    for (let i = mountedRange.start; i <= mountedRange.end; i++) {
      const chapter = chapters[i];
      if (chapter && !chapterSentences[chapter.id] && !loadingChapterIds.includes(chapter.id)) {
        loadChapterSentences(chapter.id);
      }
    }
  }, [mountedRange, chapters, chapterSentences, loadingChapterIds, loadChapterSentences]);

  // Resume and explicit jumps share one scroll operation. Wait for the entire
  // mounted window: loading a preceding neighbor changes the target's offset.
  useEffect(() => {
    const explicitJump = jumpTargetChapterIndex !== null;
    if (!explicitJump && positionRestoredRef.current) return;
    const targetIndex = jumpTargetChapterIndex ?? initialPositionRef.current.chapterIndex;
    const sentenceId = explicitJump ? jumpTargetSentenceId : initialPositionRef.current.sentenceId;
    const targetChapter = chapters[targetIndex];
    if (!targetChapter) {
      if (explicitJump) clearJumpTarget();
      return;
    }
    for (let i = Math.max(0, targetIndex - 1); i <= Math.min(chapters.length - 1, targetIndex + 1); i++) {
      if (!chapterSentences[chapters[i]!.id]) return;
    }

    const attemptScroll = () => {
      const container = scrollRef.current;
      if (!container) return;
      const sentenceEl = sentenceId
        ? Array.from(container.querySelectorAll<HTMLElement>('[data-sentence-id]'))
            .find(element => element.dataset.sentenceId === sentenceId)
        : undefined;
      // A stale/deleted sentence target should still take the user to its
      // chapter rather than leaving an unconsumable jump in state.
      const targetEl = sentenceEl
        || Array.from(container.querySelectorAll<HTMLElement>('[data-chapter-index]'))
          .find(element => element.dataset.chapterIndex === String(targetIndex));
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        // Put the sentence on the reading line, below the top bar.
        container.scrollTop += targetEl.getBoundingClientRect().top - container.getBoundingClientRect().top - READING_LINE;
        positionRestoredRef.current = true;
        captureAnchor();
        const resolvedSentenceId = sentenceEl?.dataset.sentenceId || chapterSentences[targetChapter.id]?.[0]?.id;
        if (resolvedSentenceId) setCurrentSentence(resolvedSentenceId);
        if (explicitJump) clearJumpTarget();
      }
    };

    // Background tabs and embedded direct routes can suspend animation frames.
    // A cancellable task still waits for the committed DOM without requiring
    // the Reader tab to be visible before resume/bookmark jumps take effect.
    const scrollTimer = setTimeout(attemptScroll, 0);
    return () => clearTimeout(scrollTimer);
  }, [jumpTargetChapterIndex, jumpTargetSentenceId, chapterSentences, chapters, clearJumpTarget, setCurrentSentence]);

  // Debounced save of reading position
  const debouncedSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveReadingPosition();
    }, 1000);
  }, [saveReadingPosition]);

  // Leaving the page (another app, locked screen, closed tab): save now. A
  // mobile browser freezes the page right away, so the debounced save would
  // never run, and a page discarded later reopens at the older position.
  const detectRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const flush = () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      detectRef.current();
      flushExposureMark();
      void Promise.all([saveReadingPosition(), flushWordProgress()]).then(() => useSyncStore.getState().syncNow());
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [saveReadingPosition]);

  // Save on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveReadingPosition();
    };
  }, [saveReadingPosition]);

  // Only the reader's own scrolling counts as reading progress.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const moved = () => noteUserMoved();
    const onKey = (event: KeyboardEvent) => {
      if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'Home', 'End'].includes(event.key)) noteUserMoved();
    };
    container.addEventListener('wheel', moved, { passive: true });
    container.addEventListener('touchstart', moved, { passive: true });
    container.addEventListener('pointerdown', moved, { passive: true });
    window.addEventListener('keydown', onKey);
    return () => {
      container.removeEventListener('wheel', moved);
      container.removeEventListener('touchstart', moved);
      container.removeEventListener('pointerdown', moved);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Scroll handler — detect current chapter and sentence
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const detect = () => {
      // Layout/placeholder changes during restoration are not user progress.
      if (!positionRestoredRef.current || useReaderStore.getState().jumpTargetChapterIndex !== null) return false;
      const line = container.getBoundingClientRect().top + READING_LINE + 2;
      // The sentence being read: the last one starting at or above the line;
      // of several starting on the same text line, the first (nothing on that
      // line is skipped, whatever the width of another device's screen).
      let current: Element | null = null;
      let currentTop = 0;
      for (const el of container.querySelectorAll('[data-sentence-id]')) {
        const top = el.getBoundingClientRect().top;
        if (top > line) break;
        if (current && Math.abs(top - currentTop) < 2) continue;
        current = el;
        currentTop = top;
      }
      current ??= container.querySelector('[data-sentence-id]');
      const sentenceId = current?.getAttribute('data-sentence-id');
      // The chapter is the one that sentence belongs to, so a saved position
      // never pairs one chapter with a sentence of another.
      const chapterId = current?.getAttribute('data-chapter-id');
      const { chapters: list } = useReaderStore.getState();
      const detectedChapter = chapterId ? list.findIndex(chapter => chapter.id === chapterId) : -1;
      if (detectedChapter >= 0 && detectedChapter !== currentChapterIndex) setCurrentChapter(detectedChapter);
      if (sentenceId) setCurrentSentence(sentenceId);
      return true;
    };
    detectRef.current = () => { detect(); };
    const handleScroll = throttle(() => {
      if (!detect()) return;
      debouncedSave();
      // Show topbar briefly on scroll
      setTopBarVisible(true);
    }, 150);

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
      handleScroll.cancel();
    };
  }, [currentChapterIndex, setCurrentChapter, setCurrentSentence, debouncedSave, setTopBarVisible]);

  // Reading size CSS variables
  const sizeStyle = useMemo(() => ({
    '--reading-cn-size': `${readingSizeValues.cnSize}px`,
    '--reading-cn-line-height': String(readingSizeValues.cnLh * lineHeightMultiplier),
    '--reading-vi-size': `${readingSizeValues.viSize}px`,
    '--reading-vi-line-height': String(readingSizeValues.viLh * lineHeightMultiplier),
    '--reader-max-width': `${CONTENT_WIDTHS[contentWidth]}px`,
    '--font-chinese-reading': chineseFont === 'sans' ? 'var(--font-chinese-sans)' : 'var(--font-chinese-serif)',
  } as React.CSSProperties), [readingSizeValues, lineHeightMultiplier, contentWidth, chineseFont]);

  return (
    <div
      ref={scrollRef}
      className={styles.scrollContainer}
      style={sizeStyle}
    >
      <div ref={contentRef}>
      {/* Inside, so its size changes do not move the text being read. */}
      <ReferenceBanner />
      {chapters.map((chapter, index) => {
        const isMounted = index >= mountedRange.start && index <= mountedRange.end;
        const sentences = chapterSentences[chapter.id];

        if (isMounted) {
          if (sentences) {
            return (
              <ChapterBlock
                key={chapter.id}
                chapter={chapter}
                chapterIndex={index}
                sentences={sentences}
                readingMode={readingMode}
                onHeightChange={(h) => updateChapterHeight(chapter.id, h)}
              />
            );
          }
          // Loading state for mounted but not yet loaded chapter
          return (
            <div
              key={chapter.id}
              className={styles.chapterLoading}
              data-chapter-index={index}
              // Keep the space the chapter will take, so loading does not
              // collapse the page and pull later chapters upward.
              style={{ minHeight: `${estimatedHeight(chapter.id, chapter.sentenceCount)}px` }}
            >
              <div className={styles.chapterLoadingTitle}>
                <Skeleton width="60%" height="24px" />
              </div>
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className={styles.chapterLoadingSentence}>
                  <Skeleton width="100%" height="20px" />
                  <Skeleton width="80%" height="16px" />
                </div>
              ))}
            </div>
          );
        }

        // Placeholder for unmounted chapters (preserves scroll height)
        const height = estimatedHeight(chapter.id, chapter.sentenceCount);
        return (
          <div
            key={chapter.id}
            style={{ height: `${height}px` }}
            data-chapter-index={index}
            className={styles.chapterPlaceholder}
          />
        );
      })}

      </div>

      {/* Bottom padding for comfortable reading at the end */}
      <div style={{ height: '50vh' }} />
    </div>
  );
}
