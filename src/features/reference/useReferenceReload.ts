import { create } from 'zustand';
import { db } from '../../db/database';
import { useToast } from '../../components/Toast/ToastContext';
import { useReaderStore } from '../../stores/readerStore';
import { useImmersionStore } from '../../stores/immersionStore';
import { importReferenceTranslation, type ReferenceImportProgress } from './referenceImport';

interface ReferenceJob {
  /** The book being aligned; one at a time, whichever button started it. */
  bookId: string | null;
  progress: ReferenceImportProgress | null;
}

// Shared by the banner at the start of the book and the settings panel, which
// can be closed while the work goes on.
const useReferenceJob = create<ReferenceJob>(() => ({ bookId: null, progress: null }));

/** Attach a translation to the open book, or redo it, without leaving the page. */
export function useReferenceReload(bookId: string | null) {
  const { showToast } = useToast();
  const progress = useReferenceJob(s => (bookId && s.bookId === bookId ? s.progress : null));
  const busy = useReferenceJob(s => s.bookId !== null);

  /** Without a file: the one kept from the last time. */
  const load = async (picked?: File) => {
    if (!bookId || useReferenceJob.getState().bookId) return;
    useReferenceJob.setState({ bookId, progress: { percent: 0, detail: 'Đang đọc file…' } });
    try {
      let file = picked;
      if (!file) {
        const kept = await db.bookFiles.get([bookId, 'reference']);
        if (!kept) throw new Error('Máy này không còn file bản dịch, hãy chọn lại file');
        file = new File([kept.blob], kept.name);
      }
      const summary = await importReferenceTranslation(
        bookId, file,
        value => useReferenceJob.setState({ progress: value }),
        // The kept file is already the account's (or waiting for upload).
        { keepStoredFile: !picked },
      );
      if (useReaderStore.getState().bookId === bookId) {
        await useReaderStore.getState().reloadBookData();
      }
      // Words to learn are chosen from the new text. A book not open any more
      // gets its statistics rebuilt when it is opened again.
      const immersion = useImmersionStore.getState();
      if (immersion.bookId === bookId) void immersion.rebuildStats();
      else await db.wordStats.delete(bookId);
      if (summary.matchedChapters === 0) {
        showToast(`File "${file.name}" không khớp chương nào của truyện này. Hãy chọn đúng file bản dịch.`, 'error');
        return;
      }
      showToast(
        `Đã ghép bản dịch "${summary.title}": ${summary.matchedChapters}/${summary.totalChapters} chương, ` +
        `${summary.matchedSentences.toLocaleString('vi-VN')}/${summary.totalSentences.toLocaleString('vi-VN')} câu` +
        (summary.sentenceLevelOnly ? ' (nhập lại sách để ghép chính xác hơn theo đoạn)' : ''),
        'success',
      );
    } catch (error) {
      showToast(`Không ghép được bản dịch: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      useReferenceJob.setState({ bookId: null, progress: null });
    }
  };

  return { progress, busy, load };
}
