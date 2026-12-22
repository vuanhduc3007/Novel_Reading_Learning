import { useEffect, useState } from 'react';

type PinyinFn = (text: string, options: { toneType: 'symbol'; type: 'array' }) => string[];
let loader: Promise<PinyinFn> | null = null;

/** The pinyin library is loaded only when a reading is needed. */
export function loadPinyin(): Promise<PinyinFn> {
  loader ??= import('pinyin-pro')
    .then(module => module.pinyin as unknown as PinyinFn)
    .catch(error => {
      loader = null;
      throw error;
    });
  return loader;
}

/** Pinyin of a word ('' until loaded, or when it cannot be loaded). */
export function usePinyin(word: string | null): string {
  const [result, setResult] = useState<{ word: string; text: string } | null>(null);
  useEffect(() => {
    if (!word) return;
    let cancelled = false;
    loadPinyin()
      .then(fn => { if (!cancelled) setResult({ word, text: fn(word, { toneType: 'symbol', type: 'array' }).join(' ') }); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [word]);
  return result && result.word === word ? result.text : '';
}
