// The vault as it was before sealed values were bound to their place (commit 416915d), taken from this repository's
// own history: what a rollback, or an instance of the older code still running during a deploy, reads and writes with.
// Resolves to null where that history is not there (a shallow checkout); the tests that need it then skip.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function oldVaultModule() {
  try {
    const src = execFileSync('git', ['show', '416915d:vault.mjs'], { cwd: join(dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (src.includes('v2.')) return null;
    const file = join(mkdtempSync(join(tmpdir(), 'ghb-oldvault-')), 'vault.mjs');
    writeFileSync(file, src);
    return await import(pathToFileURL(file).href);
  } catch { return null; }
}
