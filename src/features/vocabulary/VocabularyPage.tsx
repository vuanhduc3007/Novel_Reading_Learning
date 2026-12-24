import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Trash2 } from 'lucide-react';
import { db } from '../../db/database';
import { useVocabularyStore } from '../../stores/vocabularyStore';
import type { VocabularyItem } from '../../types';
import { useImmersionStore } from '../../stores/immersionStore';
import { groupWords, loadMeanings, type WordGroup } from './learnedWords';
import { LearnedWordRow } from './LearnedWordRow';
import { loadWordTopics, type WordTopic } from './wordTopics';
import styles from './VocabularyPage.module.css';

type Tab = WordGroup | 'saved';
const TABS: Array<[Tab, string]> = [
  ['new', 'Từ mới'],
  ['recalling', 'Đang tự nhớ'],
  ['known', 'Đã thuộc'],
  ['ignored', 'Đã bỏ qua'],
  ['saved', 'Đã lưu'],
];
const EMPTY: Record<Tab, string> = {
  new: 'Chưa có từ mới. Mở truyện ở chế độ "Việt + Hán": những chữ Hán màu xanh gặp khi đọc sẽ hiện ở đây.',
  recalling: 'Chưa có từ nào ở bước tự nhớ. Từ mới chuyển sang đây sau khoảng 8 lần gặp.',
  known: 'Chưa có từ nào thuộc. Từ sẽ sang đây khi bạn tự nhớ được nhiều lần liên tiếp.',
  ignored: 'Không có từ nào bị bỏ qua.',
  saved: 'Chưa lưu từ nào. Khi tra từ, nhấn "Thêm vào từ vựng" để lưu lại.',
};
const TOPICS: Array<[WordTopic, string]> = [
  ['common', 'Từ thông dụng'],
  ['story', 'Từ của truyện'],
  ['name', 'Tên riêng'],
];
/** Rows shown at first, and added by "Xem thêm". */
const PAGE = 100;

export function VocabularyPage() {
  const items = useLiveQuery(() => db.vocabularyItems.orderBy('addedAt').reverse().toArray());
  const rows = useLiveQuery(() => db.wordProgress.toArray());
  const meanings = useLiveQuery(loadMeanings);
  const topicOf = useLiveQuery(async () => ({ of: await loadWordTopics().catch(() => null) }))?.of;
  const pairings = useImmersionStore(s => s.pairings);
  const [picked, setPicked] = useState<Tab | null>(null);
  const [topic, setTopic] = useState<WordTopic | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const groups = useMemo(() => groupWords(rows ?? []), [rows]);
  const met = useMemo(() => (rows ?? []).filter(row => row.exposures > 0 && row.status !== 'ignored').map(row => row.word), [rows]);

  if (!items || !rows || !meanings) {
    return <div className={styles.loading}>Đang tải...</div>;
  }

  const saved = new Map(items.map(item => [item.word, item.meaning]));
  const meaningOf = (word: string) => pairings[word]?.v.split('|')[0] || meanings.get(word) || saved.get(word) || '';
  const countOf = (tab: Tab) => (tab === 'saved' ? items.length : groups[tab].length);
  // The first group with something in it, until the reader picks one.
  const tab = picked ?? (['recalling', 'new', 'known', 'saved'] as Tab[]).find(option => countOf(option) > 0) ?? 'new';
  // Then keep it: marking its last word must not switch to another list.
  if (picked === null && countOf(tab) > 0) setPicked(tab);
  const group = tab === 'saved' ? [] : groups[tab];
  const topicCount = (option: WordTopic) => group.filter(entry => topicOf!(entry.word) === option).length;
  const topics = topicOf ? TOPICS.map(([option, label]) => ({ option, label, count: topicCount(option) })).filter(item => item.count > 0 || item.option === topic) : [];
  // The picked topic stays when its last word is marked: the list must not
  // turn into another one under the finger.
  const filter = topics.length > 1 ? topic : null;
  const list = filter ? group.filter(entry => topicOf!(entry.word) === filter) : group;

  return (
    <div className={styles.container}>
      <header className={styles.header}>
        <h1 className={styles.title}>Từ vựng của tôi</h1>
      </header>

      <div className={styles.tabs} role="group" aria-label="Nhóm từ">
        {TABS.filter(([option]) => option !== 'ignored' || countOf('ignored') > 0 || tab === 'ignored').map(([option, label]) => (
          <button
            key={option}
            className={`${styles.tab} ${tab === option ? styles.tabActive : ''}`}
            aria-pressed={tab === option}
            onClick={() => {
              setPicked(option);
              setTopic(null);
              setLimit(PAGE);
            }}
          >
            {label} <span className={styles.tabCount}>{countOf(option)}</span>
          </button>
        ))}
      </div>

      {!topicOf && group.length > 0 && <div className={styles.topicsLoading} />}
      {topics.length > 1 && (
        <div className={styles.topics} role="group" aria-label="Loại từ">
          {[{ option: null, label: 'Tất cả', count: group.length }, ...topics].map(({ option, label, count }) => (
            <button
              key={label}
              className={`${styles.topic} ${filter === option ? styles.topicActive : ''}`}
              aria-pressed={filter === option}
              onClick={() => {
                setTopic(option);
                setLimit(PAGE);
              }}
            >
              {label} {count}
            </button>
          ))}
        </div>
      )}

      {filter && list.length === 0 && group.length > 0 && <p className={styles.emptyGroup}>Không còn từ nào trong nhóm này.</p>}
      {countOf(tab) === 0 && <p className={styles.emptyGroup}>{EMPTY[tab]}</p>}

      {list.length > 0 && (
        <ul className={styles.rows}>
          {list.slice(0, limit).map(entry => (
            <LearnedWordRow key={entry.word} entry={entry} meaning={meaningOf(entry.word)} meanings={meanings} met={met} />
          ))}
        </ul>
      )}
      {list.length > limit && (
        <button className={styles.rowAction} onClick={() => setLimit(value => value + PAGE)}>Xem thêm ({list.length - limit})</button>
      )}

      {tab === 'saved' && items.length > 0 && <SavedWords items={items} />}
    </div>
  );
}

/** Words saved from the dictionary panel. */
function SavedWords({ items }: { items: VocabularyItem[] }) {
  const removeWord = useVocabularyStore(s => s.removeWord);
  return (
      <div className={styles.grid}>
        {items.map(item => (
          <div key={item.id} className={styles.card}>
            <div className={styles.cardHeader}>
              <div className={styles.wordInfo}>
                <h3 className={styles.word}>{item.word}</h3>
                {item.pinyin && <span className={styles.pinyin}>{item.pinyin}</span>}
              </div>
              <button 
                className={styles.deleteBtn} 
                onClick={() => void removeWord(item.word)}
                aria-label={`Xoá ${item.word}`}
              >
                <Trash2 size={16} />
              </button>
            </div>
            
            <div className={styles.meaning}>
              {item.partOfSpeech && <span className={styles.pos}>[{item.partOfSpeech}]</span>}
              {item.meaning}
            </div>
            
            <div className={styles.source}>
              Nguồn:{' '}
              {item.sourceBookAvailable ? (
                <span className={styles.bookTitle}>{item.sourceBookTitle}</span>
              ) : (
                <>
                  <span className={styles.deletedBook}>{item.sourceBookTitle}</span>
                  <span className={styles.deletedTag}>Sách đã xóa</span>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
  );
}
