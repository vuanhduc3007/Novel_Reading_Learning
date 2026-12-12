import { create } from 'zustand';
import { db } from '../db/database';
import { markDirty, markSettingsChanged } from '../features/sync/localChanges';
import type { Book, Chapter, Sentence, ChineseFont, ContentWidth, ReadingMode, ReadingSize } from '../types';

const READING_SIZES: Record<ReadingSize, { cnSize: number; cnLh: number; viSize: number; viLh: number }> = {
  S:   { cnSize: 17, cnLh: 1.9, viSize: 13, viLh: 1.6 },
  M:   { cnSize: 19, cnLh: 1.9, viSize: 14, viLh: 1.6 },
  L:   { cnSize: 21, cnLh: 1.9, viSize: 15, viLh: 1.6 },
  XL:  { cnSize: 24, cnLh: 1.85, viSize: 17, viLh: 1.55 },
  XXL: { cnSize: 28, cnLh: 1.8, viSize: 19, viLh: 1.5 },
};

const READING_MODES: readonly ReadingMode[] = ['vietnamese_first', 'bilingual', 'chinese_only', 'on_demand'];
const READING_SIZE_KEYS: readonly ReadingSize[] = ['S', 'M', 'L', 'XL', 'XXL'];

// A route change and React StrictMode can overlap IndexedDB reads. A monotonically
// increasing session makes late results from an old reader instance harmless.
let readerSession = 0;
// Position last saved (or loaded) for the open book, to detect real moves.
let lastSavedPosition: string | null = null;
// Whether the reader moved since the book was opened (decides between jumping
// to a position synced from another device and offering it).
let movedSinceOpen = false;
// Whether the reader moved on purpose (scrolled, tapped, chose a chapter or a
// bookmark) since the position was last set for them (opening the book, a
// position from another device). Restoring the position scrolls the page too;
// that must never be saved as reading progress: it would overwrite a newer
// position from another device with this device's older one.
let userMoved = false;

/** The reader scrolled, tapped or used the keyboard in the reading pane. */
export function noteUserMoved(): void {
  userMoved = true;
}

function readStoredReadingMode(): ReadingMode {
  const value = typeof window === 'undefined' ? null : localStorage.getItem('reader-mode');
  // New readers start Vietnamese-first: they can enjoy the story at once and
  // pick up Chinese words gradually, which suits beginners best.
  return READING_MODES.includes(value as ReadingMode) ? value as ReadingMode : 'vietnamese_first';
}

function readStoredReadingSize(): ReadingSize {
  const value = typeof window === 'undefined' ? null : localStorage.getItem('reader-size');
  return READING_SIZE_KEYS.includes(value as ReadingSize) ? value as ReadingSize : 'L';
}

export const CONTENT_WIDTHS: Record<ContentWidth, number> = { narrow: 560, medium: 680, wide: 880 };

function readStoredChoice<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = typeof window === 'undefined' ? null : localStorage.getItem(key);
    return allowed.includes(value as T) ? value as T : fallback;
  } catch {
    return fallback;
  }
}

const readStoredWidth = () => readStoredChoice<ContentWidth>('reader-width', ['narrow', 'medium', 'wide'], 'medium');
const readStoredFont = () => readStoredChoice<ChineseFont>('reader-cn-font', ['serif', 'sans'], 'serif');

function readStoredLineHeight(): number {
  const value = typeof window === 'undefined' ? null : Number(localStorage.getItem('reader-line-height'));
  return value === 1 || value === 1.2 || value === 1.5 ? value : 1;
}

interface ReaderState {
  // Book context
  bookId: string | null;
  bookTitle: string;
  bookAuthor: string;
  /** Title of the imported human translation, null when none. */
  referenceTitle: string | null;
  referenceVersion: number;
  /** False for books imported before paragraph tracking. */
  hasParagraphs: boolean;
  chapters: Chapter[];    // chapter metadata list (no sentences)
  totalSentences: number;
  isLoading: boolean;
  loadError: string | null;

  // Reading position
  currentChapterIndex: number;
  currentSentenceId: string | null;
  readingProgress: number; // 0-100

  // Chapter data cache: chapterId -> Sentence[]
  chapterSentences: Record<string, Sentence[]>;
  loadingChapterIds: string[];

  // Chapter heights for virtualization placeholders
  chapterHeights: Record<string, number>;

  // UI state
  isContentsOpen: boolean;
  isSettingsOpen: boolean;
  isTopBarVisible: boolean;

  // Reader settings (persisted)
  readingMode: ReadingMode;
  readingSize: ReadingSize;
  readingSizeValues: { cnSize: number; cnLh: number; viSize: number; viLh: number };
  lineHeightMultiplier: number;
  contentWidth: ContentWidth;
  chineseFont: ChineseFont;

  // Scroll jump target (for chapter jumps from Contents)
  jumpTargetChapterIndex: number | null;
  /**
   * A newer position for the open book arrived from another device while the
   * reader had already moved here; offered to the reader instead of jumping.
   */
  remotePosition: { chapterIndex: number; sentenceId: string | null } | null;
  jumpTargetSentenceId: string | null;

  // Actions
  initializeReader: (bookId: string) => Promise<void>;
  loadChapterSentences: (chapterId: string) => Promise<void>;
  unloadChapter: (chapterId: string) => void;
  setCurrentChapter: (index: number) => void;
  setCurrentSentence: (sentenceId: string) => void;
  updateChapterHeight: (chapterId: string, height: number) => void;
  /** Forget measured heights (layout settings changed), except for the given chapters. */
  resetChapterHeights: (keepChapterIds: string[]) => void;
  setReadingMode: (mode: ReadingMode) => void;
  setReadingSize: (size: ReadingSize) => void;
  setLineHeightMultiplier: (mult: number) => void;
  setContentWidth: (width: ContentWidth) => void;
  /** Re-read settings from localStorage (after they were synced from the account). */
  reloadSettings: () => void;
  setChineseFont: (font: ChineseFont) => void;
  toggleContents: () => void;
  toggleSettings: () => void;
  setTopBarVisible: (v: boolean) => void;
  /** `remote`: a position set for the reader (another device), not chosen by them. */
  jumpToLocation: (chapterIndex: number, sentenceId?: string, options?: { remote?: boolean }) => void;
  clearJumpTarget: () => void;
  /** A newer position for the open book came from another device. */
  receiveRemotePosition: (chapterIndex: number, sentenceId: string | null) => void;
  acceptRemotePosition: () => void;
  dismissRemotePosition: () => void;
  saveReadingPosition: () => Promise<void>;
  updateSentenceInStore: (chapterId: string, sentenceId: string, updates: Partial<Sentence>) => void;
  /** Re-read sentences and book metadata after a bulk change (reference import). */
  reloadBookData: () => Promise<void>;
  cleanup: () => void;
}

export const useReaderStore = create<ReaderState>((set, get) => ({
  // Initial values
  bookId: null,
  bookTitle: '',
  bookAuthor: '',
  referenceTitle: null,
  referenceVersion: 0,
  hasParagraphs: true,
  chapters: [],
  totalSentences: 0,
  isLoading: true,
  loadError: null,
  currentChapterIndex: 0,
  currentSentenceId: null,
  readingProgress: 0,
  chapterSentences: {},
  loadingChapterIds: [],
  chapterHeights: {},
  isContentsOpen: true,
  isSettingsOpen: false,
  isTopBarVisible: true,
  readingMode: 'bilingual',
  readingSize: 'L',
  readingSizeValues: READING_SIZES['L'],
  lineHeightMultiplier: readStoredLineHeight(),
  contentWidth: readStoredWidth(),
  chineseFont: readStoredFont(),
  jumpTargetChapterIndex: null,
  remotePosition: null,
  jumpTargetSentenceId: null,

  initializeReader: async (bookId) => {
    const session = ++readerSession;
    lastSavedPosition = null;
    movedSinceOpen = false;
    userMoved = false;
    set({
      bookId,
      bookTitle: '',
      bookAuthor: '',
      referenceTitle: null,
      hasParagraphs: true,
      chapters: [],
      totalSentences: 0,
      currentChapterIndex: 0,
      currentSentenceId: null,
      readingProgress: 0,
      chapterSentences: {},
      loadingChapterIds: [],
      chapterHeights: {},
      jumpTargetChapterIndex: null,
      jumpTargetSentenceId: null,
      remotePosition: null,
      isLoading: true,
      loadError: null,
    });
    try {
      const book = await db.books.get(bookId);
      if (session !== readerSession) return;
      if (!book) {
        set({ isLoading: false, loadError: 'Sách không tìm thấy' });
        return;
      }

      // Load chapter list (metadata only)
      const chapters = await db.chapters
        .where('bookId').equals(bookId)
        .sortBy('index');
      if (session !== readerSession) return;

      if (chapters.length === 0) {
        set({ isLoading: false, loadError: 'Sách không có chương nào' });
        return;
      }

      // Count total sentences
      const totalSentences = await db.sentences
        .where('bookId').equals(bookId)
        .count();
      if (session !== readerSession) return;

      lastSavedPosition = `${bookId}|${book.lastReadChapterIndex ?? 0}|${book.lastReadSentenceId ?? null}`;

      // Determine starting chapter from saved position
      const startChapter = Math.max(0, Math.min(book.lastReadChapterIndex || 0, chapters.length - 1));
      const savedProgress = Number.isFinite(book.readingProgress)
        ? Math.min(Math.max(book.readingProgress, 0), 100)
        : 0;

      const sample = await db.sentences.where('bookId').equals(bookId).first();
      if (session !== readerSession) return;

      // Load reader settings from localStorage
      const readingMode = readStoredReadingMode();
      const readingSize = readStoredReadingSize();

      // Update lastOpenedAt
      await db.books.update(bookId, { lastOpenedAt: Date.now() });
      if (session !== readerSession) return;

      set({
        bookTitle: book.title,
        bookAuthor: book.author,
        referenceTitle: book.referenceTitle ?? null,
        referenceVersion: book.referenceVersion ?? 1,
        hasParagraphs: sample?.paragraphIndex !== undefined,
        chapters,
        totalSentences,
        currentChapterIndex: startChapter,
        currentSentenceId: book.lastReadSentenceId,
        readingProgress: savedProgress,
        readingMode,
        readingSize,
        readingSizeValues: READING_SIZES[readingSize],
        lineHeightMultiplier: readStoredLineHeight(),
        isLoading: false,
        isContentsOpen: window.innerWidth >= 1280,
      });

      // Preload starting chapter and neighbors
      const state = get();
      const startId = chapters[startChapter]?.id;
      if (startId) await state.loadChapterSentences(startId);
      if (session !== readerSession) return;
      if (!get().currentSentenceId && get().currentChapterIndex === startChapter && startId) {
        const firstSentence = get().chapterSentences[startId]?.[0];
        if (firstSentence) {
          set({ currentSentenceId: firstSentence.id });
          // Defaulting to the first sentence is not reading progress.
          lastSavedPosition = `${bookId}|${startChapter}|${firstSentence.id}`;
        }
      }

      // Load adjacent chapters
      if (startChapter > 0) {
        const prevId = chapters[startChapter - 1]?.id;
        if (prevId) state.loadChapterSentences(prevId);
      }
      if (startChapter < chapters.length - 1) {
        const nextId = chapters[startChapter + 1]?.id;
        if (nextId) state.loadChapterSentences(nextId);
      }
    } catch (error: unknown) {
      if (session !== readerSession) return;
      const message = error instanceof Error ? error.message : 'Lỗi khi tải sách';
      set({ isLoading: false, loadError: message });
    }
  },

  loadChapterSentences: async (chapterId) => {
    const state = get();
    if (state.chapterSentences[chapterId] || state.loadingChapterIds.includes(chapterId)) return;

    const session = readerSession;
    const bookId = state.bookId;
    if (!bookId || !state.chapters.some(chapter => chapter.id === chapterId)) return;

    set({ loadingChapterIds: [...state.loadingChapterIds, chapterId] });
    try {
      const sentences = await db.sentences
        .where('[chapterId+index]')
        .between([chapterId, 0], [chapterId, Infinity])
        .toArray();

      if (session !== readerSession || get().bookId !== bookId) return;

      set((s) => {
        const index = s.chapters.findIndex(chapter => chapter.id === chapterId);
        // A preload may finish after navigation has evicted its window.
        // Do not repopulate distant chapters with that stale result.
        const inWindow = index >= 0 && Math.abs(index - s.currentChapterIndex) <= 2;
        return {
          chapterSentences: inWindow ? { ...s.chapterSentences, [chapterId]: sentences } : s.chapterSentences,
          loadingChapterIds: s.loadingChapterIds.filter(id => id !== chapterId),
        };
      });
    } catch {
      if (session !== readerSession || get().bookId !== bookId) return;
      set((s) => ({
        loadingChapterIds: s.loadingChapterIds.filter(id => id !== chapterId),
      }));
    }
  },

  unloadChapter: (chapterId) => {
    set((s) => {
      if (!s.chapterSentences[chapterId]) return s;
      const { [chapterId]: _, ...rest } = s.chapterSentences;
      return { chapterSentences: rest };
    });
  },

  setCurrentChapter: (index) => {
    const state = get();
    if (!Number.isInteger(index) || index < 0 || index >= state.chapters.length || index === state.currentChapterIndex) return;

    // Calculate reading progress
    const progress = state.chapters.length > 0
      ? Math.round(((index + 1) / state.chapters.length) * 100)
      : 0;
    set({ currentChapterIndex: index, readingProgress: progress });

    // Preload adjacent chapters
    const { chapters } = state;
    if (index > 0) {
      const prevId = chapters[index - 1]?.id;
      if (prevId) state.loadChapterSentences(prevId);
    }
    if (index < chapters.length - 1) {
      const nextId = chapters[index + 1]?.id;
      if (nextId) state.loadChapterSentences(nextId);
    }
    // Current chapter
    const curId = chapters[index]?.id;
    if (curId) state.loadChapterSentences(curId);

    // Unload far chapters (keep current ± 2 for buffer)
    for (const loadedId of Object.keys(state.chapterSentences)) {
      const loadedIndex = chapters.findIndex(c => c.id === loadedId);
      if (loadedIndex >= 0 && Math.abs(loadedIndex - index) > 2) {
        state.unloadChapter(loadedId);
      }
    }
  },

  setCurrentSentence: (sentenceId) => {
    set((state) => state.currentSentenceId === sentenceId ? state : { currentSentenceId: sentenceId });
  },

  updateChapterHeight: (chapterId, height) => {
    if (!Number.isFinite(height) || height < 0) return;
    set((s) => {
      if (s.chapterHeights[chapterId] === height) {
        return s;
      }
      return {
        chapterHeights: { ...s.chapterHeights, [chapterId]: height },
      };
    });
  },

  resetChapterHeights: (keepChapterIds) => {
    set((s) => {
      const kept: Record<string, number> = {};
      for (const id of keepChapterIds) if (s.chapterHeights[id] !== undefined) kept[id] = s.chapterHeights[id]!;
      return { chapterHeights: kept };
    });
  },

  setReadingMode: (mode) => {
    if (!READING_MODES.includes(mode)) return;
    set({ readingMode: mode });
    localStorage.setItem('reader-mode', mode);
    markSettingsChanged();
  },

  setReadingSize: (size) => {
    if (!READING_SIZE_KEYS.includes(size)) return;
    set({ readingSize: size, readingSizeValues: READING_SIZES[size] });
    localStorage.setItem('reader-size', size);
    markSettingsChanged();
  },

  reloadSettings: () => {
    const readingSize = readStoredReadingSize();
    set({
      readingMode: readStoredReadingMode(),
      readingSize,
      readingSizeValues: READING_SIZES[readingSize],
      lineHeightMultiplier: readStoredLineHeight(),
      contentWidth: readStoredWidth(),
      chineseFont: readStoredFont(),
    });
  },

  setContentWidth: (width) => {
    if (!(width in CONTENT_WIDTHS)) return;
    set({ contentWidth: width });
    try { localStorage.setItem('reader-width', width); } catch { /* optional */ }
    markSettingsChanged();
  },

  setChineseFont: (font) => {
    if (font !== 'serif' && font !== 'sans') return;
    set({ chineseFont: font });
    try { localStorage.setItem('reader-cn-font', font); } catch { /* optional */ }
    markSettingsChanged();
  },

  setLineHeightMultiplier: (mult) => {
    if (mult !== 1 && mult !== 1.2 && mult !== 1.5) return;
    set({ lineHeightMultiplier: mult });
    localStorage.setItem('reader-line-height', String(mult));
    markSettingsChanged();
  },

  toggleContents: () => set((s) => ({ isContentsOpen: !s.isContentsOpen })),
  toggleSettings: () => set((s) => ({ isSettingsOpen: !s.isSettingsOpen })),
  setTopBarVisible: (v) => set((state) => state.isTopBarVisible === v ? state : { isTopBarVisible: v }),

  jumpToLocation: (index, sentenceId, options = {}) => {
    const state = get();
    const { chapters } = state;
    if (!Number.isInteger(index) || index < 0 || index >= chapters.length) return;
    // Contents, bookmarks and keys are the reader's choice; a synced position is not.
    userMoved = !options.remote;

    set({
      currentChapterIndex: index,
      jumpTargetChapterIndex: index,
      jumpTargetSentenceId: sentenceId || null,
      readingProgress: Math.round(((index + 1) / chapters.length) * 100),
    });

    // Load target chapter and neighbors
    const curId = chapters[index]?.id;
    if (curId) state.loadChapterSentences(curId);
    if (index > 0) {
      const prevId = chapters[index - 1]?.id;
      if (prevId) state.loadChapterSentences(prevId);
    }
    if (index < chapters.length - 1) {
      const nextId = chapters[index + 1]?.id;
      if (nextId) state.loadChapterSentences(nextId);
    }

    // Unload far chapters
    for (const loadedId of Object.keys(state.chapterSentences)) {
      const loadedIndex = chapters.findIndex(c => c.id === loadedId);
      if (loadedIndex >= 0 && Math.abs(loadedIndex - index) > 2) {
        state.unloadChapter(loadedId);
      }
    }
  },

  clearJumpTarget: () => set({ jumpTargetChapterIndex: null, jumpTargetSentenceId: null }),

  receiveRemotePosition: (chapterIndex, sentenceId) => {
    const state = get();
    if (!state.bookId || state.isLoading) return;
    if (chapterIndex === state.currentChapterIndex && sentenceId === state.currentSentenceId) return;
    // The stored position is now the remote one; this device has not moved
    // relative to it until the reader scrolls.
    lastSavedPosition = `${state.bookId}|${chapterIndex}|${sentenceId}`;
    if (!movedSinceOpen && !userMoved) {
      // Just opened and not read yet here: go straight to where they were.
      state.jumpToLocation(chapterIndex, sentenceId ?? undefined, { remote: true });
      return;
    }
    set({ remotePosition: { chapterIndex, sentenceId } });
  },

  acceptRemotePosition: () => {
    const remote = get().remotePosition;
    if (!remote) return;
    set({ remotePosition: null });
    get().jumpToLocation(remote.chapterIndex, remote.sentenceId ?? undefined, { remote: true });
  },

  dismissRemotePosition: () => {
    const state = get();
    set({ remotePosition: null });
    // Staying here: this position becomes the newest one.
    lastSavedPosition = null;
    userMoved = true;
    void state.saveReadingPosition();
  },

  saveReadingPosition: async () => {
    const { bookId, currentChapterIndex, currentSentenceId, readingProgress, isLoading, loadError, chapters } = get();
    // StrictMode and fast navigation can clean up an unfinished initialization.
    // Its placeholder position must never overwrite the last persisted position.
    if (!bookId || isLoading || loadError || chapters.length === 0) return;
    // Only the reader's own moves are progress (see userMoved).
    if (!userMoved) return;
    try {
      const key = `${bookId}|${currentChapterIndex}|${currentSentenceId}`;
      // Unchanged since opening (or since a remote position was applied):
      // writing would overwrite a newer position synced from another device.
      if (key === lastSavedPosition) return;
      lastSavedPosition = key;
      movedSinceOpen = true;
      // Newer than any position this device has seen, even one written by a
      // device whose clock runs ahead: otherwise reading here could lose to an
      // older position from that device.
      const previous = (await db.books.get(bookId))?.progressUpdatedAt ?? 0;
      await db.books.update(bookId, {
        lastReadChapterIndex: currentChapterIndex,
        lastReadSentenceId: currentSentenceId,
        readingProgress,
        progressUpdatedAt: Math.max(Date.now(), previous + 1),
      });
      markDirty('progress', bookId);
    } catch (error) {
      console.error('Failed to save reading position', error);
    }
  },

  updateSentenceInStore: (chapterId, sentenceId, updates) => {
    set((state) => {
      const sentences = state.chapterSentences[chapterId];
      if (!sentences) return state;
      
      const newSentences = sentences.map(s => 
        s.id === sentenceId ? { ...s, ...updates } : s
      );
      if (newSentences.every((sentence, index) => sentence === sentences[index])) return state;
      
      return {
        chapterSentences: {
          ...state.chapterSentences,
          [chapterId]: newSentences
        }
      };
    });
  },

  reloadBookData: async () => {
    const { bookId, chapterSentences } = get();
    if (!bookId) return;
    const session = readerSession;
    const book = await db.books.get(bookId);
    const sample = await db.sentences.where('bookId').equals(bookId).first();
    const reloaded: Record<string, Sentence[]> = {};
    for (const chapterId of Object.keys(chapterSentences)) {
      reloaded[chapterId] = await db.sentences
        .where('[chapterId+index]')
        .between([chapterId, 0], [chapterId, Infinity])
        .toArray();
    }
    if (session !== readerSession || get().bookId !== bookId) return;
    set({
      referenceTitle: book?.referenceTitle ?? null,
      referenceVersion: book?.referenceVersion ?? 1,
      hasParagraphs: sample?.paragraphIndex !== undefined,
      chapterSentences: { ...get().chapterSentences, ...reloaded },
    });
  },

  cleanup: () => {
    // Save final position before cleanup
    const state = get();
    state.saveReadingPosition();
    readerSession++;
    set({
      bookId: null,
      bookTitle: '',
      bookAuthor: '',
      chapters: [],
      totalSentences: 0,
      isLoading: true,
      loadError: null,
      currentChapterIndex: 0,
      currentSentenceId: null,
      readingProgress: 0,
      chapterSentences: {},
      loadingChapterIds: [],
      chapterHeights: {},
      jumpTargetChapterIndex: null,
      jumpTargetSentenceId: null,
      isSettingsOpen: false,
    });
  },
}));
