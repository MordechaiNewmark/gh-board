// A small in-memory stand-in for the Redis REST API: the commands gh-board uses, with expiry.
import http from 'node:http';

export async function startRedis() {
  const token = 'db-token-MOCK-0123456789';
  const rows = new Map(); let commands = 0; let skew = 0; let down = false; let downFor = null; let slowFor = null; let seen = null;
  const now = () => Date.now() + skew;
  const live = (k) => { const r = rows.get(k); if (r?.x && r.x <= now()) { rows.delete(k); return undefined; } return r; };
  const val = (k) => live(k)?.v ?? null;
  const run = ([cmd, k, ...a]) => {
    switch (cmd) {
      case 'GET': return val(k);
      case 'GETDEL': { const v = val(k); rows.delete(k); return v; }
      case 'MGET': return [k, ...a].map(val);
      case 'SET': { if (a.includes('NX') && live(k)) return null; const ex = a.indexOf('EX'); rows.set(k, { v: a[0], x: ex > 0 ? now() + Number(a[ex + 1]) * 1000 : 0 }); return 'OK'; }
      case 'DEL': return [k, ...a].filter((x) => rows.delete(x)).length;
      case 'EXISTS': return live(k) ? 1 : 0;
      case 'INCR': { const r = live(k) || { v: '0', x: 0 }; r.v = String(Number(r.v) + 1); rows.set(k, r); return Number(r.v); }
      case 'EXPIRE': { const r = live(k); if (r) r.x = now() + Number(a[0]) * 1000; return r ? 1 : 0; }
      case 'LPUSH': { const r = live(k) || { v: [], x: 0 }; r.v.unshift(...a); rows.set(k, r); return r.v.length; }
      case 'RPOP': { const r = live(k); const v = r?.v.pop() ?? null; if (r && !r.v.length) rows.delete(k); return v; }
      case 'HSET': { const r = live(k) || { v: new Map(), x: 0 }; r.v.set(a[0], a[1]); rows.set(k, r); return 1; }
      case 'HSETNX': { const r = live(k) || { v: new Map(), x: 0 }; if (r.v.has(a[0])) return 0; r.v.set(a[0], a[1]); rows.set(k, r); return 1; }
      case 'HVALS': return [...(live(k)?.v.values() || [])];
      case 'HKEYS': return [...(live(k)?.v.keys() || [])];
      case 'HMGET': return a.map((f) => live(k)?.v.get(f) ?? null);
      case 'HGETALL': return [...(live(k)?.v || [])].flat(); // field, value, field, value: as the REST API answers
      case 'HLEN': return live(k)?.v.size || 0;
      case 'HDEL': return a.filter((f) => live(k)?.v.delete(f)).length;
      // The one script gh-board uses (vault.mjs): set a key only while it still has the value that was read.
      case 'EVAL': { const [, key, before, after] = a; if (!k.includes("redis.call('GET', KEYS[1])")) throw new Error('mock-redis: unknown script'); if ((val(key) ?? '') !== before) return 0; rows.set(key, { v: after, x: 0 }); return 1; }
      default: throw new Error(`mock-redis: ${cmd}`);
    }
  };
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); return res.end('{}'); }
    commands += 1;
    if (seen) seen.push(text);
    if (down || (downFor && downFor.test(text))) { res.writeHead(500); return res.end('{}'); }
    if (slowFor?.pattern.test(text)) await new Promise((r) => setTimeout(r, slowFor.ms));
    try { res.end(JSON.stringify({ result: run(JSON.parse(text)) })); } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e.message) })); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`, token,
    commands: () => commands, advance: (ms) => { skew += ms; },
    fail: (on) => { down = on; }, // every command is refused, as when the database is unreachable
    failFor: (pattern) => { downFor = pattern; }, // only the commands whose text matches, e.g. /gh-board:rl:/; null ends it
    slow: (pattern, ms) => { slowFor = pattern ? { pattern, ms } : null; }, // those commands answer late, to hold a request open
    record: (on = true) => (seen = on ? [] : null), // from now on every command is kept, as its JSON text, in the array this returns
    raw: () => rows,
    dump: () => JSON.stringify([...rows].map(([k, r]) => [k, r.v instanceof Map ? [...r.v] : r.v])),
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}
