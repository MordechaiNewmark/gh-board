// What the mock GitHub (test/mock.mjs) lacks for round 3 "build", as a server in front of it: merged pull requests,
// deployments and commit statuses, comparing two commits, and the GraphQL revertPullRequest. Everything else is passed
// on unchanged, with the caller's own token, so who may see what is still decided by the mock. Fakes only.
import http from 'node:http';

export async function startBuildMock() {
  let upstream = '';
  const st = {
    merged: {},        // repo -> merged (and revert) pull requests, as GitHub returns them
    deployments: {},   // sha, or `${repo}@${sha}` -> [{ id, environment }]
    depStatuses: {},   // deployment id -> [{ state, environment_url }] newest first
    statuses: {},      // sha -> [{ context, state, target_url }]
    checks: {},        // sha -> check runs (for commits the mock does not know)
    ahead: 0, revert: 'ok', graphql: [], next: 900,
  };
  const pass = async (req, body) => {
    const r = await fetch(upstream + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '', 'content-type': 'application/json' }, ...(body && { body }) });
    return { status: r.status, text: r.status === 204 ? '' : await r.text() };
  };
  const ask = async (req, path) => { const r = await fetch(upstream + path, { headers: { authorization: req.headers.authorization || '' } }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    const send = (code, json) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(typeof json === 'string' ? json : JSON.stringify(json)); };
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/graphql' && req.method === 'POST') {
        const who = await ask(req, '/user');
        if (who.status !== 200) return send(401, { message: 'Bad credentials' });
        const q = JSON.parse(body || '{}'); const id = q.variables?.id;
        const hit = Object.entries(st.merged).flatMap(([repo, list]) => list.map((p) => ({ repo, p }))).find((x) => x.p.node_id === id);
        st.graphql.push({ login: who.json.login, id, repo: hit?.repo || '' });
        if (!/revertPullRequest/.test(q.query || '')) return pass(req, body).then((r) => send(r.status, r.text));
        const repo = hit && await ask(req, `/repos/${hit.repo}`);
        if (!hit || repo.status !== 200) return send(200, { data: { revertPullRequest: null }, errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a node with the global id of '${id}'` }] });
        if (!repo.json.permissions?.push) return send(200, { data: { revertPullRequest: null }, errors: [{ type: 'FORBIDDEN', message: `${who.json.login} does not have the correct permissions to execute \`RevertPullRequest\`` }] });
        if (st.revert === 'conflict') return send(200, { data: { revertPullRequest: null }, errors: [{ type: 'UNPROCESSABLE', message: 'Sorry, this pull request couldn’t be reverted automatically. It may have already been reverted, or the content may have changed since it was merged.' }] });
        const n = st.next++;
        const made = { number: n, node_id: `PR_${n}`, title: `Revert "${hit.p.title}"`, body: q.variables.body || `Reverts ${hit.repo}#${hit.p.number}`, state: 'open', merged_at: null, created_at: new Date().toISOString(), html_url: `https://github.com/${hit.repo}/pull/${n}`, user: { login: who.json.login }, labels: [], draft: false,
          head: { ref: `revert-${hit.p.number}-${hit.p.head.ref}`, sha: 'e'.repeat(40), repo: { full_name: hit.repo } }, base: { ref: hit.p.base.ref, repo: { full_name: hit.repo } } };
        st.merged[hit.repo].unshift(made);
        if (st.revert === 'lost') return send(502, { message: 'Bad Gateway' });
        return send(200, { data: { revertPullRequest: { revertPullRequest: { number: n, url: made.html_url } } } });
      }
      const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(url.pathname);
      if (m && req.method === 'GET') {
        const [, repo, rest = ''] = m; let x;
        const mine = st.merged[repo] || [];
        const ours = /^\/(pulls|deployments|compare\/)/.test(rest) || /^\/commits\/[0-9a-f]+\/(status|check-runs)$/.test(rest);
        if (ours && (await ask(req, `/repos/${repo}`)).status !== 200) return send(404, { message: 'Not Found' }); // an account that cannot see the repository gets nothing of it here either
        if (rest === '/pulls' && ['closed', 'all'].includes(url.searchParams.get('state'))) {
          const open = url.searchParams.get('state') === 'all' ? (await ask(req, `/repos/${repo}/pulls`)).json || [] : [];
          return send(200, [...mine.filter((p) => url.searchParams.get('state') === 'all' || p.state === 'closed'), ...open]);
        }
        if ((x = /^\/pulls\/(\d+)$/.exec(rest)) && mine.some((p) => p.number === Number(x[1]))) return send(200, mine.find((p) => p.number === Number(x[1])));
        if (rest === '/deployments') return st.deployments.refused ? send(403, { message: 'Resource not accessible by personal access token' }) : send(200, st.deployments[`${repo}@${url.searchParams.get('sha')}`] || st.deployments[url.searchParams.get('sha')] || []);
        if ((x = /^\/deployments\/(\d+)\/statuses$/.exec(rest))) return send(200, st.depStatuses[x[1]] || []);
        if ((x = /^\/commits\/([0-9a-f]+)\/status$/.exec(rest))) return send(200, { state: 'success', sha: x[1], statuses: st.statuses[x[1]] || [] });
        if ((x = /^\/commits\/([0-9a-f]+)\/check-runs$/.exec(rest)) && st.checks[x[1]]) return send(200, { total_count: st.checks[x[1]].length, check_runs: st.checks[x[1]] });
        if (/^\/compare\//.test(rest)) return send(200, { ahead_by: st.ahead, behind_by: 0 });
      }
      const r = await pass(req, body);
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); res.end(r.status === 204 ? undefined : r.text);
    } catch (e) { send(502, { message: String(e.message || e) }); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  /** A pull request that was merged, as GitHub would return it. */
  const mergedPull = (repo, number, o = {}) => {
    const p = { number, node_id: `PR_${repo}_${number}`, title: o.title || `Change ${number}`, body: o.body || '', state: 'closed', merged_at: o.merged_at || new Date(Date.now() - 3600e3).toISOString(), merge_commit_sha: o.mergeSha || 'c'.repeat(40), created_at: new Date(Date.now() - 7200e3).toISOString(),
      html_url: `https://github.com/${repo}/pull/${number}`, user: { login: 'alice' }, labels: [], draft: false, head: { ref: o.head || `task/${number}`, sha: 'd'.repeat(40), repo: { full_name: repo } }, base: { ref: o.base || 'main', repo: { full_name: repo } } };
    (st.merged[repo] ||= []).push(p);
    return p;
  };
  return { url: `http://127.0.0.1:${server.address().port}`, state: st, mergedPull, setUpstream: (u) => { upstream = u; }, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
