// "Were the checks weakened?" An agent that cannot make a test pass can make it go away: delete it, skip it, loosen it,
// silence the linter, or change the checks command itself. The checks are then green and say nothing. This reads the
// changed lines of a pull request and names such places for the person who merges. It is a pointer, not a verdict:
// each can be right (a feature was removed), so nothing here blocks a merge. Pure functions over GitHub's file list.
import { gateScript, CONF_PATH } from './conf.mjs';

export const BIG = 1000; // changed lines, without lock files and generated ones, above which a person is told it is a lot

const TEST = /(^|\/)(tests?|__tests__|specs?|e2e)\/|(^|\/)test_[^/]+\.\w+$|(^|\/)conftest\.py$|[._-](test|spec)s?\.\w+$/i;
const NOISE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum|bun\.lockb?)$|\.(min\.js|map|snap|svg)$|(^|\/)(dist|build|vendor|generated|__snapshots__|fixtures)\//i;
const SKIP = /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo|fixme)\b|\bx(?:it|describe|test)\s*\(|@(?:pytest\.mark|unittest)\.(?:skip|xfail)|\bpytest\.(?:skip|xfail)\s*\(|\bt\.Skip(?:f|Now)?\(|#\[ignore/;
const SILENCE = /eslint-disable|biome-ignore|@ts-(?:ignore|nocheck|expect-error)|#\s*type:\s*ignore|#\s*noqa|#\s*pragma:\s*no cover|istanbul ignore|c8 ignore|#\[allow\(|\/\/\s*nolint/;
const ASSERT = /\bassert\w*\b|\bexpect\s*\(|\.should\b|\brequire\.\w+\(t\b/;

const names = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Added and removed lines of one file's patch. */
function lines(patch) {
  const add = [], del = [];
  for (const l of String(patch || '').split('\n')) { if (l[0] === '+' && !l.startsWith('+++ ')) add.push(l.slice(1)); else if (l[0] === '-' && !l.startsWith('--- ')) del.push(l.slice(1)); }
  return { add, del };
}

/**
 * @param files  [{ filename, status, additions, deletions, patch }] as GitHub lists them (patch missing on very large files)
 * @param o.gate       GATE_CMD of the repo, to recognise a change to the checks command
 * @param o.total      how many files the pull request changes, when the list may be cut
 * @returns string[]   plain sentences, most serious first
 */
export function weakened(files = [], { gate = '', total = files.length } = {}) {
  const gone = [], skipped = [], thinner = [], silenced = [], rules = [];
  const script = gateScript(gate) || 'scripts/check.sh';
  let size = 0;
  for (const f of files) {
    const name = String(f.filename || ''); const test = TEST.test(name) && !NOISE.test(name);
    if (!NOISE.test(name)) size += (f.additions || 0) + (f.deletions || 0);
    if (name === script || name === CONF_PATH || name.startsWith('.github/workflows/')) rules.push(name);
    if (test && f.status === 'removed') { gone.push(name); continue; }
    const { add, del } = lines(f.patch);
    const more = (re) => add.filter((l) => re.test(l)).length - del.filter((l) => re.test(l)).length; // a moved line is not a new one
    if (test && more(SKIP) > 0) skipped.push(name);
    if (!test && more(SILENCE) > 0) silenced.push(name);
    if (test && more(ASSERT) < 0) thinner.push(name);
  }
  const out = [];
  if (gone.length) out.push(`It deletes ${s(gone.length, 'test file')}: ${names(gone)}.`);
  if (skipped.length) out.push(`It skips tests in ${names(skipped)}.`);
  if (thinner.length) out.push(`Tests check less than before in ${names(thinner)}.`);
  if (rules.length) out.push(`It changes the checks themselves: ${names(rules)}.`);
  if (silenced.length) out.push(`It tells a checker to look away in ${names(silenced)}.`);
  if (size > BIG) out.push(`It is large: ${size.toLocaleString('en-US')} changed lines. Large changes are harder to check well.`);
  if (total > files.length) out.push(`Only the first ${files.length} of ${total} changed files were looked at for weakened tests.`);
  return out;
}
