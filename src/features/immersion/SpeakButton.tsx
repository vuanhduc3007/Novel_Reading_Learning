import React from 'react';
import { Volume2 } from 'lucide-react';
import { useToast } from '../../components/Toast/ToastContext';

/** False when this device certainly has no Chinese voice. */
function speak(text: string): boolean {
  try {
    const voices = window.speechSynthesis.getVoices();
    const chinese = voices.filter(voice => /^(zh|cmn)/i.test(voice.lang));
    // An empty list only means the voices are not loaded yet.
    if (voices.length > 0 && chinese.length === 0) return false;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN';
    const voice = chinese.find(item => /^(zh|cmn)[-_](Hans[-_])?CN/i.test(item.lang));
    if (voice) utterance.voice = voice;
    utterance.rate = 0.8;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/** Reads a Chinese word aloud with the browser's own voice. */
export function SpeakButton({ text, className }: { text: string; className?: string }) {
  const { showToast } = useToast();
  return (
    <button
      type="button"
      className={className}
      onClick={event => {
        event.stopPropagation();
        if (!speak(text)) showToast('Máy này chưa có giọng đọc tiếng Trung', 'info');
      }}
      aria-label={`Nghe phát âm ${text}`}
      title="Nghe phát âm"
    >
      <Volume2 size={20} />
    </button>
  );
}
