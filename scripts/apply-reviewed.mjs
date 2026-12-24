/**
 * Apply hanviet-reviewed.json to src/data/hanviet.json as it is, without
 * rebuilding it from a corpus. Usage: node scripts/apply-reviewed.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyReviewed } from './hanviet-reviewed.mjs';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/data/hanviet.json');
const data = applyReviewed(JSON.parse(fs.readFileSync(file, 'utf8')));
fs.writeFileSync(file, JSON.stringify(data));
console.log(`lexicon ${Object.keys(data.lexicon).length}, readings ${Object.keys(data.readings).length}`);
