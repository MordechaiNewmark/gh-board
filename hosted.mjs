// Hosted mode (Vercel): the board for reviewing, updating, closing and analysing issues, with no computer of yours
// behind it. There is no shell, no repo checkout and no durable disk there, so the delivery-loop runner and local code
// search stay with the copy on your computer. Claude chat runs on the AI Gateway, or on a subscription (hostedClaude). Accounts and keys added in the UI
// are saved to a database (vault.mjs). Configuration comes
// from environment variables, and ACCESS_KEY guards every request. See docs/PLATFORM.md.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const isHosted = (env = process.env) => !!env.VERCEL || /^(1|true)$/i.test(env.HOSTED || '');

const ROOT = dirname(fileURLToPath(import.meta.url));

/**
 * Opt-in: with CLAUDE_CODE_OAUTH_TOKEN set in the project, Claude chat runs on that subscription through Claude Code
 * instead of the AI Gateway. Returns null without a token. `bin` is '' when the deployment was built without Claude
 * Code (VERCEL_SUPPORT_LARGE_FUNCTIONS=1 adds it, see vercel.json). HOSTED_CLAUDE_BIN exists for tests.
 */
export function hostedClaude(env = process.env) {
  if (!String(env.CLAUDE_CODE_OAUTH_TOKEN || '').trim()) return null;
  const bin = env.HOSTED_CLAUDE_BIN || join(ROOT, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64', 'claude');
  return { bin: existsSync(bin) ? bin : '' };
}

export const NO_CLAUDE_CODE = 'CLAUDE_CODE_OAUTH_TOKEN is set, but this deployment was built without Claude Code. Add the environment variable VERCEL_SUPPORT_LARGE_FUNCTIONS=1 to the Vercel project and redeploy.';

/* The hosted agent process gets only these: the project's database, GitHub and gateway secrets never reach it. */
const AGENT_ENV = ['PATH', 'Path', 'LANG', 'LC_ALL', 'TZ', 'SystemRoot', 'SYSTEMROOT', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'CLAUDE_CODE_OAUTH_TOKEN'];

/** Environment and working folder of a hosted agent. Only the scratch folder is writable there. */
export function hostedAgent(env, dir) {
  const home = join(dir, 'claude-home');
  const cwd = join(dir, 'agent');
  for (const d of [home, cwd]) mkdirSync(d, { recursive: true });
  const kept = Object.fromEntries(AGENT_ENV.filter((k) => env[k]).map((k) => [k, env[k]]));
  return { cwd, env: { ...kept, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), TMPDIR: dir, TEMP: dir, TMP: dir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' } };
}

export const GATEWAY_ID = 'ai-gateway';
export const GATEWAY_KEY_ENV = 'AI_GATEWAY_API_KEY';

/** A scratch data directory holding the chat provider (Vercel AI Gateway). Returns the paths. */
export function prepareHosted(env = process.env) {
  const dir = env.GH_BOARD_DATA_DIR || join(tmpdir(), 'gh-board');
  mkdirSync(dir, { recursive: true });
  const providersFile = join(dir, 'providers.json');
  const models = String(env.HOSTED_MODELS || 'anthropic/claude-sonnet-5.5,anthropic/claude-opus-5.5').split(',').map((s) => s.trim()).filter(Boolean);
  writeFileSync(providersFile, JSON.stringify({ version: 1, providers: {}, custom: [{ id: GATEWAY_ID, label: 'Vercel AI Gateway', baseUrl: env.AI_GATEWAY_BASE_URL || 'https://ai-gateway.vercel.sh/v1', keyEnv: GATEWAY_KEY_ENV, needsKey: true, models }] }));
  return { dir, providersFile, model: models[0] };
}

const LOCAL_ONLY = /^POST \/api\/(runner\/|notify|triggers|settings\/|auth\/device$|models\/|tunnel\/|workspace\/|connector\/|login\/claude\/)/;
/** Routes whose changes go to the database. */
export const savesState = (key) => /^POST \/api\/(auth\/(token|logout|default|reconnect)|providers\/(save|add|remove)|login\/openrouter|repo\/account)$/.test(key);
export const localOnlyRoute = (key) => LOCAL_ONLY.test(key);

const PRIVATE_HOST = /^(localhost|.*\.(localhost|local|internal)|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i;

/**
 * Hosted, the server holds keys of its own (the AI Gateway token, project environment variables) and sits inside the
 * platform's network. A provider saved through the UI must not be able to send those keys, or requests, elsewhere.
 */
export function checkHostedProvider(body = {}) {
  const url = String(body.baseUrl ?? '').trim();
  if (body.keyEnv) throw new Error('On the hosted board, paste the API key; environment variable names cannot be chosen here.');
  if (body.id === GATEWAY_ID && (url || body.apiKey)) throw new Error('The Vercel AI Gateway provider is managed by the deployment.');
  if (!url) return;
  if (body.id === 'openai' || body.id === 'gemini') throw new Error('On the hosted board a built-in provider keeps its own address. Add a custom provider instead.');
  let u; try { u = new URL(url); } catch { throw new Error('Base URL is not a valid URL.'); }
  if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname)) throw new Error('On the hosted board the base URL must be a public https:// address.');
}

export const HOSTED_TOOLS_OFF = new Set(['sync_repo', 'run_loop_skill', 'dispatch_agents', 'agent_status', 'stop_agent']);

/** Added when the user's own computer is connected (relay.mjs). */
export const computerNote = (c) => `

# The user's computer is connected (overrides anything above about there being no local checkout)
- "${c.name}" runs gh-board and is ${c.online ? 'online' : 'offline right now'}. Repositories cloned there: ${c.repos.filter((r) => r.state === 'linked').map((r) => r.repo).slice(0, 60).join(', ') || 'none yet'}.
- For those, use search_computer (a regular expression over the whole repository) and read_computer_file: better than search_code for exploring code. They see committed code only.
- clone_on_computer clones a repository there, or updates it; the user approves it first. If the computer is offline or does not answer, carry on with list_tree, read_file and search_code.`;

export const memberNote = (repo) => `

# You are helping a member of a shared board (overrides anything above that says otherwise)
- ${repo ? `The selected repo is ${repo}.` : 'No repo is selected; ask the user to pick one.'} There is no local checkout, and sync_repo, Read, Glob and Grep do not exist here. Read code with list_tree, read_file and search_code.
- The delivery loop runs only for the owner of this board: run_loop_skill, dispatch_agents, agent_status and stop_agent do not exist. Help with reviewing, writing, updating, closing and analysing issues.`;

export const hostedNote = (repo) => `

# This is the hosted board (overrides anything above that says otherwise)
- ${repo ? `The selected repo is ${repo}.` : 'No repo is selected; ask the user to pick one.'} There is no local checkout, and sync_repo, Read, Glob and Grep do not exist here. Read code with list_tree, read_file and search_code.
- The delivery loop cannot run here and run_loop_skill, dispatch_agents, agent_status and stop_agent do not exist. Help with reviewing, writing, updating, closing and analysing issues; for loop runs, tell the user to use the board on their computer.
- The user can drive that board, loop included, from a phone or another computer: this already exists. On the computer running gh-board, turn on Settings > Remote access (needs Tailscale) and open the private link it gives. The computer must stay on and awake. To let this hosted board search code there, pair that computer from the sidebar (Connect a computer).`;
