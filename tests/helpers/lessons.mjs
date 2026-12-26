// SPDX-License-Identifier: MIT
// Lessons as the tests need them, whether or not their text has been rewritten.
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8'));
export const EARLIER = readdirSync(new URL('content/revision-1/', ROOT)).map((f) => f.slice(0, -5)).sort();
// Revision 1 as published: the steps, choices and scene that saved attempts refer to.
export const earlier = (id) => read(`content/revision-1/${id}.json`);
export const article = (id) => readFileSync(new URL(`content/course/${id}.md`, ROOT), 'utf8');
// Text a figure's readings must come from: the revision 1 output it was drawn from, or the article that replaced it.
export const outputs = (id) => [
  ...(EARLIER.includes(id) ? earlier(id).steps.map((s) => s.output || '') : []),
  ...(existsSync(new URL(`content/course/${id}.md`, ROOT)) ? [article(id)] : []),
].join('\n');
export function catalogs(web = new URL('web/', ROOT)) {
  const load = (path) => JSON.parse(readFileSync(new URL(path, web), 'utf8'));
  // What the site loads, with the replay data of rewritten lessons beside it.
  const current = Object.assign(new Map(), { earlier: new Map() });
  for (const { id } of load('data/index.json')) current.set(id, load(`data/items/${id}.json`));
  for (const id of EARLIER) if (Array.isArray(current.get(id).sections)) current.earlier.set(id, load(`data/revision-1/${id}.json`));
  // Every lesson at revision 1, for the rules old archives were written under.
  const first = new Map([...current].filter(([, item]) => item.group === 'incidents'));
  for (const id of EARLIER) first.set(id, current.earlier.get(id) ?? current.get(id));
  return { current, first };
}
