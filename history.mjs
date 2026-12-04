// The browser sends its copy of the conversation with each follow-up. It is used only when this server no longer has
// the session (a restart, or another hosted instance), so the model does not start blank.
const MAX_ENTRY = 6000;
const MAX_TOTAL = 40000;

/** The newest turns that fit, as one block of text for the model, or '' when there is nothing to replay. */
export function replayHistory(history) {
  if (!Array.isArray(history)) return '';
  const kept = [];
  let total = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const { role, text } = history[i] || {};
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) continue;
    const body = text.length > MAX_ENTRY ? `${text.slice(0, MAX_ENTRY)} (truncated)` : text;
    total += body.length;
    if (total > MAX_TOTAL) break;
    kept.unshift(`${role === 'user' ? 'User' : 'You'}: ${body}`);
  }
  if (!kept.length) return '';
  return `[Earlier turns of this conversation, replayed from the user's browser because the server session was lost. Tool results are not included: read again before relying on details. The new message follows this block.]\n\n${kept.join('\n\n')}\n\n[End of earlier turns]`;
}
