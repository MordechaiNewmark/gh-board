// What server.mjs mounts for pictures in the chat (chat-pictures.mjs) and "Explain this to me" (explain.mjs): whose
// store a request reads and writes, the routes, and what happens when a message arrives, a chat is deleted or a person
// is removed. Everything is the caller's own: the store is picked from who is asking, never from what they sent.
import { join } from 'node:path';
import { KEPT, BLIND_MESSAGE, attachPicture, checkPictureId, checkPictures, filePictures, fitPictures, keepPictures, seesPictures, sniff, vaultPictures } from './chat-pictures.mjs';
import { createExplain, fileExplanations, vaultExplanations } from './explain.mjs';

const say = (http, message) => Object.assign(new Error(message), { http });

/**
 * @param d.hosted, d.dataDir, d.readOnly
 * @param d.vault()        the hosted database, or null
 * @param d.member()       the member this request belongs to, or null for the owner
 * @param d.storageBytes() a member's storage limit, chats and pictures together
 * @param d.chats()        the caller's saved chats as listed
 * @param d.forRepo(repo)  the caller's own GitHub client for a repository
 * @param d.issue, d.review, d.askClaude, d.askProvider, d.providerKind, d.gateway(provider), d.spend()
 */
export function createChatMore(d) {
  let ownerPictures = null; let ownerExplanations = null;
  const pictures = () => {
    const m = d.member();
    if (d.hosted) return vaultPictures(d.vault(), m?.id);
    if (m) return (m.pictures ||= filePictures(join(m.dir, '.pictures')));
    return (ownerPictures ||= filePictures(join(d.dataDir, '.pictures')));
  };
  const explanations = () => {
    const m = d.member();
    if (d.hosted) return vaultExplanations(d.vault(), m?.id);
    if (m) return (m.explanations ||= fileExplanations(join(m.dir, '.explain.json')));
    return (ownerExplanations ||= fileExplanations(join(d.dataDir, '.explain.json')));
  };
  const share = () => (d.member() ? { max: KEPT.member, limit: d.storageBytes() } : { max: KEPT.owner, limit: 0 });
  const chats = async () => (await d.chats()).map((c) => ({ id: c.id, bytes: Number(c.bytes) || 0 }));
  const isPicture = (f) => !!sniff(Buffer.from(String(f?.b64 || ''), 'base64'));
  const q = (u, k) => u.searchParams.get(k) || '';

  const explain = createExplain({
    issue: d.issue, pr: d.review, store: explanations, spend: d.spend,
    ask: ({ provider, model, system, text, signal }) => {
      const via = d.gateway(provider);
      if (via) return d.askProvider({ providerId: via.id, model: via.model, system, text, signal });
      return d.providerKind(provider) === 'claude-agent-sdk' ? d.askClaude({ system, text, signal }) : d.askProvider({ providerId: provider, model, system, text, signal });
    },
  });

  return {
    /** Before a message is answered: '' or the plain sentence that refuses it (not a picture, too many, a model that cannot see). */
    check({ files, provider, model }) {
      const bad = checkPictures(files);
      if (bad) return bad;
      if (!(files || []).some(isPicture)) return '';
      const kind = d.providerKind(provider);
      return seesPictures(kind, model) === 'no' ? BLIND_MESSAGE(kind === 'openai' ? 'This OpenAI model' : 'This model', String(model || '').slice(0, 80)) : '';
    },
    /** Once the message is saved: keep its pictures with the chat. Resolves to the event for the browser, or null. Never throws. */
    async keep({ chatId, messageId, files }) {
      try {
        const store = pictures();
        const any = (files || []).some(isPicture);
        if (!any) {
          // A chat that grows takes room from the oldest pictures. Looked at only for someone who keeps any.
          if (d.member() && (await store.list()).length) await fitPictures(store, { chats: await chats(), ...share() });
          return null;
        }
        if (!chatId) return { type: 'pictures', kept: [], skipped: [{ name: '', why: 'This chat is not saved.' }] };
        return { type: 'pictures', ...(await keepPictures(store, { chat: String(chatId), message: messageId, files, chats: await chats(), ...share() })) };
      } catch (e) {
        return { type: 'pictures', kept: [], skipped: [{ name: '', why: String(e?.message || e).slice(0, 200) }] };
      }
    },
    /** A chat was deleted: its pictures go with it. */
    async dropChat(chatId) { const store = pictures(); const ids = (await store.list()).filter((m) => m.chat === chatId).map((m) => m.id); if (ids.length) await store.del(ids); },
    /** A member was removed (hosted): everything kept here for them. On your own computer their folder goes as a whole. */
    async forget(id) { const v = d.vault(); if (!v) return; await vaultPictures(v, id).clear(); await vaultExplanations(v, id).clear(); },
    routes: {
      // The pictures kept with one chat of the caller: what there is, never the bytes.
      'GET /api/chat/pictures': async (u) => ({ pictures: (await pictures().list()).filter((m) => m.chat === q(u, 'chat')).sort((a, b) => a.at - b.at).map(({ id, name, type, message, at }) => ({ id, name, type, message, at })) }),
      // One picture, to the person who sent it and nobody else: anyone else's id is one their own store does not hold.
      'GET /api/chat/picture': async (u) => {
        const p = await pictures().get(checkPictureId(q(u, 'id')));
        if (!p) throw say(400, 'That picture is no longer kept.');
        return { id: p.id, name: p.name, type: p.type, chat: p.chat, b64: p.buf.toString('base64') };
      },
      'POST /api/chat/picture/delete': async (u, b) => { await pictures().del([checkPictureId(b?.id)]); return { ok: true }; },
      // Whether the chosen model can be given a picture, asked before sending.
      'GET /api/chat/sees': (u) => ({ sees: seesPictures(d.providerKind(q(u, 'provider')), q(u, 'model')) }),
      // The person pressed "Add the picture to the issue" and confirmed. Nothing else writes a picture to GitHub.
      'POST /api/chat/picture/attach': async (u, b = {}) => {
        if (d.readOnly) throw say(400, 'This board is read-only, so nothing is written to GitHub.');
        if (b.confirm !== true) throw say(400, 'Confirmation required: this saves the picture in the repository.');
        const p = await pictures().get(checkPictureId(b.id));
        if (!p) throw say(400, 'That picture is no longer kept.');
        const { gh, login } = await d.forRepo(String(b.repo || ''));
        return attachPicture({ gh, repo: String(b.repo || ''), number: b.number, picture: p, confirm: true, publicOk: b.public, login });
      },
      'POST /api/explain': (u, b = {}) => explain(d.person(), b),
    },
  };
}
