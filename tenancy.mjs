// Who the current request belongs to. Everything a request does runs inside scope.run(), so code far from the HTTP
// handler (the provider settings store, the shared accounts and Claude credential) resolves to that person's own.
// Outside a request, and for the owner, `member` is null.
import { AsyncLocalStorage } from 'node:async_hooks';

export const scope = new AsyncLocalStorage();
export const currentMember = () => scope.getStore()?.member || null;

/** An object that is the member's copy inside a member's request, and the owner's everywhere else. */
export const perUser = (name, owner) => new Proxy({}, {
  get: (_, key) => {
    const target = currentMember()?.[name] || owner;
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
