// The tests call the board with fetch, which is not a browser: it says nothing about where a request comes from. The
// board refuses a request that changes something unless the browser says it comes from the board's own pages, so the
// tests say what a browser would. Import this file first. `bare` is fetch as it was, for the tests of that refusal.
export const bare = globalThis.fetch;
globalThis.fetch = (url, init = {}) => {
  const method = String(init.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return bare(url, init);
  const headers = new Headers(init.headers || {});
  if (!headers.has('origin') && !headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin');
  return bare(url, { ...init, headers });
};
