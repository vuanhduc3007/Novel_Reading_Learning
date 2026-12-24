/**
 * Pairings the reader made between a Chinese word and its Vietnamese words
 * (讨厌 ↔ "chán ghét"). Stored in localStorage and synced with the settings.
 *
 * Each word carries the time it was last changed, so two devices merge word
 * by word instead of one device's whole list replacing the other's. A removed
 * pairing is kept as an empty value with its time, so the removal also
 * reaches the other devices.
 */

export const PAIRINGS_KEY = 'immersion-pairings';

export interface PairingEntry {
  /** Vietnamese renderings separated by "|"; empty when removed. */
  v: string;
  /** When it was last changed (ms). */
  t: number;
}

export type Pairings = Record<string, PairingEntry>;

/** Parse the stored value; older versions stored {word: "a|b"} without times. */
export function parsePairings(raw: string | null | undefined): Pairings {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== 'object') return {};
    const result: Pairings = {};
    for (const [word, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry === 'string') result[word] = { v: entry, t: 0 };
      else if (entry && typeof entry === 'object' && typeof (entry as PairingEntry).v === 'string') {
        result[word] = { v: (entry as PairingEntry).v, t: Number((entry as PairingEntry).t) || 0 };
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** Stable text form (sorted), so two equal lists compare equal. */
export function serializePairings(pairings: Pairings): string {
  const sorted: Pairings = {};
  for (const word of Object.keys(pairings).sort()) sorted[word] = pairings[word]!;
  return JSON.stringify(sorted);
}

/** Word by word, the newer change wins (equal times: the renderings are combined). */
export function mergePairings(a: Pairings, b: Pairings): Pairings {
  const result: Pairings = { ...a };
  for (const [word, entry] of Object.entries(b)) {
    const mine = result[word];
    if (!mine || entry.t > mine.t) result[word] = entry;
    else if (entry.t === mine.t && entry.v !== mine.v) {
      const renderings = [...new Set([...mine.v.split('|'), ...entry.v.split('|')].filter(Boolean))];
      result[word] = { v: renderings.join('|'), t: mine.t };
    }
  }
  return result;
}

/** Pairings in use: word → "a|b" (removed ones left out). */
export function activePairings(pairings: Pairings): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [word, entry] of Object.entries(pairings)) if (entry.v) result[word] = entry.v;
  return result;
}
