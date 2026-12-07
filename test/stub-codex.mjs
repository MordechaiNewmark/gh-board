#!/usr/bin/env node
// A stand-in for the Codex CLI, for tests only (CODEX_BIN points here). It reads the task on stdin, records what it was
// started with, and (unless STUB_CODEX_MODE=nochange) writes one file into its working directory.
import { writeFileSync } from 'node:fs';
let input = '';
process.stdin.setEncoding('utf8');
for await (const c of process.stdin) input += c;
if (process.env.STUB_CODEX_DUMP) writeFileSync(process.env.STUB_CODEX_DUMP, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), input }));
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
out({ type: 'thread.started', thread_id: 't1' });
out({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'bash scripts/check.sh' } });
if ((process.env.STUB_CODEX_MODE || 'ok') === 'ok') {
  writeFileSync('feature.txt', 'built by the stub\n');
  // The repo's gate runs npm scripts; give it ones that pass.
  writeFileSync('package.json', JSON.stringify({ name: 'x', version: '1.0.0', scripts: { lint: 'node -e 0', typecheck: 'node -e 0', test: 'node -e 0' } }));
}
out({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'Added feature.txt.' } });
out({ type: 'turn.completed' });
