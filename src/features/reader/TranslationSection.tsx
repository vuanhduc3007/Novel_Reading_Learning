import React, { useRef } from 'react';
import { FileText, RotateCcw } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Button } from '../../components';
import { db } from '../../db/database';
import { useReaderStore } from '../../stores/readerStore';
import { useReferenceReload } from '../reference/useReferenceReload';
import { translationQueue } from '../translation/translationQueue';
import type { Sentence } from '../../types';
import styles from './ReaderSettingsPanel.module.css';

const NO_SENTENCES: Sentence[] = [];

/** Reload the translation from anywhere in the book; the position stays. */
export function TranslationSection() {
  const bookId = useReaderStore(s => s.bookId);
  const referenceTitle = useReaderStore(s => s.referenceTitle);
  const sentences = useReaderStore(s => s.chapterSentences[s.chapters[s.currentChapterIndex]?.id ?? ''] ?? NO_SENTENCES);
  const hasFile = useLiveQuery(
    async () => (bookId ? (await db.bookFiles.where('[bookId+kind]').equals([bookId, 'reference']).count()) > 0 : false),
    [bookId],
  );
  const { progress, busy, load } = useReferenceReload(bookId);
  const input = useRef<HTMLInputElement>(null);

  const failed = sentences.filter(sentence => sentence.referenceText == null && sentence.translationStatus === 'failed');
  const canReload = Boolean(referenceTitle && hasFile);

  const onFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void load(file);
  };

  return (
    <div className={styles.section}>
      <div className={styles.sectionLabel}>Bản dịch</div>
      {progress ? (
        <div role="status">
          <p className={styles.translationText}>{progress.detail}</p>
          <div className={styles.translationTrack}>
            <div className={styles.translationFill} style={{ width: `${progress.percent}%` }} />
          </div>
          <p className={styles.modeHint}>Bạn có thể đóng bảng này và đọc tiếp.</p>
        </div>
      ) : (
        <>
          <p className={styles.translationText}>{referenceTitle ? `Đang dùng: ${referenceTitle}` : 'Đang dùng máy dịch.'}</p>
          <div className={styles.translationActions}>
            {canReload && (
              <Button size="sm" disabled={busy} onClick={() => void load()}>
                <RotateCcw size={14} /> Nạp lại bản dịch
              </Button>
            )}
            <Button size="sm" variant={canReload ? 'secondary' : 'primary'} disabled={busy} onClick={() => input.current?.click()}>
              <FileText size={14} /> {canReload ? 'Chọn file khác' : 'Chọn file bản dịch'}
            </Button>
            {failed.length > 0 && (
              <Button size="sm" variant="secondary" onClick={() => failed.forEach(sentence => translationQueue.retry(sentence))}>
                <RotateCcw size={14} /> Dịch lại {failed.length} câu lỗi
              </Button>
            )}
          </div>
          <p className={styles.modeHint}>Chỗ đang đọc được giữ nguyên.</p>
        </>
      )}
      <input ref={input} type="file" accept=".epub,.txt,.md" hidden onChange={onFile} />
    </div>
  );
}
