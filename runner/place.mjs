// Where a session's process runs. Today there is exactly one place: this computer, as the person who started
// gh-board. This file is the seam where another place could be plugged in (docs/PLATFORM.md, "Building online"):
// the runner asks its place whether it may start, starts every session through it, and stops sessions through it.
//
// A place is { id, label, check(), spawn(command, args, options), kill(child) }:
//   check()  -> { ok, reason }   may a session start here right now (an online place: is there budget, is it reachable)
//   spawn()  -> something shaped like a Node child process: pid, exitCode, stdout and stderr streams of text lines,
//               'error' and 'close' events. The runner reads Claude Code's stream-json from stdout.
//   kill()   -> stop it and everything it started.
// No online place exists here, on purpose: running strangers' code needs an isolated machine that someone pays for.
import { spawn } from 'node:child_process';

/** Kill a process and everything it started. */
export function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} } }
}

export const localPlace = () => ({
  id: 'local', label: 'This computer',
  check: () => ({ ok: true, reason: '' }),
  spawn: (command, args, options) => spawn(command, args, options),
  kill: killTree,
});
