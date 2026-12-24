/**
 * Hand-reviewed additions (hanviet-reviewed.json) merged into the built table.
 * The corpus filter of build-hanviet.mjs drops a word when its rendering also
 * translates other words ("nói" for 说, 道, 言…), which removes the commonest
 * words of the language; these were checked by hand and always stay.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const reviewed = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'hanviet-reviewed.json'), 'utf8'));

/** Returns `data` with the reviewed entries; applying it twice changes nothing. */
export function applyReviewed(data) {
  const readings = { ...data.readings };
  for (const [char, reading] of Object.entries(reviewed.readings)) {
    const list = readings[char]?.split('|') ?? [];
    if (!list.includes(reading)) readings[char] = [...list, reading].join('|');
  }
  for (const [char, reading] of Object.entries(reviewed.dropped)) {
    readings[char] = readings[char].split('|').filter(item => item !== reading).join('|');
  }
  const lexicon = { ...data.lexicon, ...reviewed.lexicon };
  for (const word of reviewed.removed) delete lexicon[word];
  return {
    ...data,
    readings: Object.fromEntries(Object.entries(readings).sort(([a], [b]) => a.localeCompare(b))),
    lexicon,
    shown: reviewed.shown,
    before: reviewed.before,
    phrases: reviewed.phrases,
  };
}
