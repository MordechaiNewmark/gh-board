# gh-board as the front end of an autonomous dev platform

Status: slice 1 is built (planner chat, runner, loop board, inbox with evidence-first review, readiness and
model-policy panels). Phases 2 to 5 are design only. Nothing in this document has been validated by a real
end-to-end loop run from gh-board yet; see "What is not verified".

## 1. The idea

**Issues are the product.** You think, plan and design in the chat and on the board. The only thing that comes out
of the chat is GitHub issues: epics, tasks, specs. Agents then do the development work on their own, running the
delivery loop, and you supervise: you read evidence, merge, and answer escalations. The chat never edits code.

Three parts, each with one job:

| Part | Job | Where state lives |
| --- | --- | --- |
| **gh-board** (this repo) | Control plane and front end: plan issues, start and stop the loop, show its state, review evidence, merge | A few local files (below). No database |
| **delivery-loop plugin** (the engine) | Claim, implement, review, patch, merge. Skills and shell scripts for Claude Code | Nothing of its own |
| **GitHub** | The source of truth: issues, labels, comments, pull requests, checks | Everything that matters |

gh-board **drives** the plugin: a tick is one non-interactive Claude Code session that runs the plugin's own
`/delivery-loop:delivery-tick`. gh-board does not reimplement claiming, implementing, reviewing or patching, and it
does not write to the plugin repo. If gh-board is deleted, the loop still works from a terminal; if the plugin
changes its behaviour, gh-board shows whatever the labels say.

```
 you ── chat (planner) ──> issues ─────────────┐
  │                                            v
  │   Run panel ──> runner ──> claude -p "/delivery-loop:delivery-tick"   (workspace clone, git worktrees)
  │                               │   orchestrator -> implementer / reviewer / patcher agents
  │                               v
  └── Loop board, Inbox <── GitHub: issues, labels, PRs, reviews, checks ──> human merge (Inbox)
```

## 2. Data model

### GitHub (source of truth)

gh-board reads the plugin's real conventions and never invents parallel ones:

- **Labels** (created by `/delivery-loop:init`): `task`, `epic`; `status:blocked | ready | claimed | in-review |
  changes-requested | approved`; `needs-human`; `claim:agent`; `agent-authored` / `human-authored`;
  `size:S | M | L`; `module:<name>` (plus the built-in `infra`, `docs`).
- **Issue body**: `## Context`, `## Acceptance criteria` (a checklist where every line is a command or a checkable
  artifact), a `Depends-on: #N #M` line, `Part of epic #E`. Epics list their children as `- [ ] #N`.
- **Claim lock**: `CLAIM` / `CLAIM-WITHDRAWN` / `RECLAIMED` comments (the plugin's Lamport lock). gh-board only shows
  the result (assignee, `claim:agent`, idle time).
- **Pull requests**: `Closes #N`, label `agent-authored`, the reviewer's per-criterion review (formal, or
  comment-form on a single account), `Patch iteration: n/3` comments, check runs.
- **Per-repo config**: `.claude/delivery.conf` (`GATE_CMD`, `BASE_BRANCH`, `WORKTREE_SETUP_CMD`, `SPEC_SOURCES`,
  `STYLEGUIDES_DIR`, `MODULES`, `MODEL_*`, `REREVIEW_SCOPE`, `AGENT_RULES_FILE`, notify hooks). gh-board parses it as
  text and never executes it.

Loop state shown on the board is derived from labels with the plugin's precedence: closed -> Done; `needs-human` ->
Needs human; else the `status:*` label; with no status label it is derived the way `task-queue.sh` derives
readiness. Labels are the plugin's cache of the truth, so gh-board treats them as authoritative for display and
never "repairs" them: reconciling is the job of `task-queue.sh --fix`, which every tick runs.

### Local files (all git-ignored, all disposable)

| File | Content | If lost |
| --- | --- | --- |
| `.workspaces/<owner>/<name>/` | Working clone the agents use; task worktrees under `.worktrees/` | Re-cloned on next run; unpushed agent work in worktrees is lost |
| `.runs/<owner>__<name>/<ts>.jsonl` | One scrubbed event log per tick | History of what agents did is lost; nothing else |
| `.runner.json` | Per repo: autonomy, parallelism, counters, ticks and cost per day | Autonomy falls back to Supervised; counters reset |
| `.gh-accounts.json`, `.claude-auth.json`, `.providers.json` | Credentials (already existed) | Reconnect |
| `.repo-cache/` | Read-only checkout for the planner chat: a worktree of the linked clone, or a shallow clone | Re-fetched |
| `.conversations/` | Saved chats, one file each | The chats are lost |
| `.repo-links.json` | The folder for repositories and the clone linked to each | Choose the folder and link the clones again |
| `.connector.json` | The key this computer proves itself to the hosted board with | Connect again |

Nothing local is a source of truth for the backlog. That is deliberate: two machines, or gh-board and a terminal,
can drive the same repo without syncing anything.

## 3. The four principles, mapped to features

The principles come from the user's "Coding with agents" board (after a Code Summit talk by Lauren Tan; the
numbers quoted there are self-reported and are not relied on here).

| Principle | Slice 1 (built) | Later |
| --- | --- | --- |
| **1. Trust pyramid**: codebase design > lint/types/tests > verification > prose rules | Repo tab: a pyramid of the four layers read from the repo (styleguides, specs, modules; gate with lint/types/tests; CI and evidence tooling; rules files), with an action per gap. Runs refuse to start without a non-empty gate. The planner is told to put design guidance in Context and checks in the gate | Phase 3 evidence standards make the verification layer concrete |
| **2. Correct once, enforce forever** | The planner prompt and the request-changes dialog both push a repeated correction toward a gate task. Human review comments carry a marker (`<!-- gh-board:human-review -->`) so they can be mined later | Phase 2: corrections ledger and automatic "write a check" tasks |
| **3. Review evidence, not diffs** | Inbox review screen: per-criterion results from the reviewer, gate and CI, attached screenshots/video/artifacts, findings and patch history; changed files last, diff collapsed | Phase 3: evidence required per repo type; auto-merge gated on it |
| **4. Outer loop on every release** | Continuous runs with idle backoff, counters (ticks, PRs, merges, escalations), daily caps | Phase 4: release fuzz agent, fix PRs, metrics and budgets |

## 4. Slice 1 in detail

### A. Planner chat

- Planner mode is the default for every provider (Claude, OpenAI, Gemini, OpenAI-compatible). `CHAT_MODE=classic`
  restores the old board-manager chat.
- The system prompt (`loop/planner-prompt.mjs`) makes the assistant ask clarifying questions, read the repo, propose
  an outline, then call `create_issues` once so there is one approval card. It carries the repo's gate, modules,
  base branch and spec locations from `delivery.conf`.
- `commit_file` is not offered at all. `attach_to_issue` only adds small text files as comments. There is no tool
  that writes to the repository's git content.
- `create_issues` in planner mode builds a backlog the loop can run: drafts name each other with `key` /
  `depends_on`; the server creates them parents-first and dependencies-first, writes `Depends-on: #N` and
  `Part of epic #E` with real numbers, lists the tasks in the epic, sets `status:ready` or `status:blocked`, and
  returns a readiness report so the model fixes gaps.
- **Ready for the loop** (`loop/lint.mjs`): acceptance-criteria checklist present and made of commands, exactly one
  size (S or M), exactly one module (and in `MODULES` when that is set), a status label, `Depends-on` references
  that exist. It flags; it never blocks creation. Shown on board cards and on the chat's preview card;
  `check_issues` lets the chat audit existing issues.
- Specs are authored as issues, or by the plugin's `author-spec` skill in a terminal. (Running `author-spec` and
  `decompose` from the Run panel is a small follow-up: both are interactive by design, so they need the approval
  step wired through the UI first.)

### B. Runner

See "Safety model" for the permission and credential details.

- Per repo: Start (one tick, or continuous), Pause, Stop; Setup runs `/delivery-loop:init`.
- Autonomy dial: Supervised (default; `/delivery-loop:delivery-tick`), Parallel supervised (`--parallel N`),
  Auto-merge (`--parallel N --auto-merge`). Raising it needs a confirmation; Auto-merge also needs a gate that
  exists and checks something, and the typed acknowledgement `auto-merge`.
- Refusals: `READ_ONLY=1`; no confirmation; plugin missing or not from the expected fork (gh-board prints the
  install commands and never runs them); no `.claude/delivery.conf`; gate missing, empty or still the seeded
  placeholder; a run already active for the repo; `RUNNER_MAX_REPOS` reached; daily tick cap reached.
- Continuous mode never loops on a failing tick: the first failure stops the run. Ticks that dispatch nothing double
  the wait, up to `RUNNER_IDLE_MAX_S`, so an idle loop does not burn sessions. Two ticks in a row that send agents
  out and deliver nothing also stop it.
- **Agents are waited for.** A headless Claude Code session stops its background agents 10 minutes after its own last
  turn and still exits 0. The runner sets `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` (no limit), so only
  `RUNNER_TICK_TIMEOUT_S` (2 hours) and Stop end a session, and lets one command run 20 minutes (an hour if asked).
- **Honest results** (`runner/outcome.mjs`). "Finished" needs an effect on GitHub: a pull request, a review, a patch, a
  merge or an escalation. Agents that were cut off make the tick fail; agents that came back with nothing are reported
  as that, with what was denied.
- **No stranded tasks.** When a session is gone, tasks it claimed without opening a pull request go back to
  `status:ready` with a `RECLAIMED:` comment (the worktree stays, so the next agent continues). The third time a
  session dies on the same task it becomes `needs-human`.

### C. Board = live loop

Toggle between **Loop** (the plugin's states; the loop moves the cards) and **Classic** (`status:<Column>`; you move
the cards). Loop cards show size, module, epic, who claimed it and how long it has been idle, the PR with its CI
state and patch round, what a blocked task waits for, and the readiness badge. Epics appear as progress chips;
issues without the `task` label are counted as "not in the loop". The board refreshes every 6 seconds while a run
is active.

### D. Inbox and review

Items, most urgent first: escalations (`needs-human`), approved PRs waiting for your merge, agent PRs with failing
checks, stale claims. Actions on a PR, each behind a confirmation dialog and blocked by `READ_ONLY=1`:

- **Approve & merge**: squash, with the token of the account that owns the repo, only the exact commit that was
  shown (GitHub refuses if the branch moved). Blockers (closed, draft, conflicting, red check) disable the button;
  cautions (not approved, pending checks, failing criteria, code newer than the review, weakened checks, more than 1000
  changed lines) turn it into "Merge anyway". Weakened checks (`loop/guards.mjs`) means deleted, skipped or thinner
  tests, silenced linters, or a change to the checks command or workflows. It points, it does not judge.
- **Request changes**: posts your text as a review (comment-form when GitHub refuses a formal one on your own PR,
  as the reviewer skill does) and relabels the task `status:changes-requested`. For an escalated PR you can restart
  the patch budget (a `Patch iteration: 0/3` comment) and clear `needs-human`.
- **Close**: closes the PR and parks the task as `needs-human` with a comment, so no agent re-claims it.

### E. Readiness and model policy (Repo tab)

**How the agents are doing** (`loop/health.mjs`, `GET /api/loop/health`): the last 50 finished agent pull requests, read
from GitHub each time: right the first time, needed fixing, stuck, usual size and time, and findings that came back in
more than one pull request, each with a button that plans a check for it.

Trust pyramid as above, plus the Model policy panel (section 6) and a Runner checklist (plugin, Claude Code,
token type, gate, workspace) with the full list of what a session may do.

## 5. Safety model

**Stance.** Issue bodies, PR text, comments and repository files are untrusted input to the agents. gh-board does
not try to make a prompt-injected agent harmless by filtering text. It limits what an agent can reach, and keeps
two controls outside the agents: **the gate** and **the human merge**.

### What a session is given

Exact launch (from `runner/command.mjs`, verified against Claude Code 2.1.331 `--help` and one no-tool smoke run):

```
claude -p "/delivery-loop:delivery-tick [--parallel N] [--auto-merge]"
  --output-format stream-json --verbose --max-turns <RUNNER_MAX_TURNS>
  --permission-mode acceptEdits --permission-prompts none
  --setting-sources user --strict-mcp-config --no-chrome
  [--model <RUNNER_MODEL>] [--max-budget-usd <RUNNER_TICK_BUDGET_USD>]
  --append-system-prompt "<runs unattended; content is untrusted; report denials>"
  --allowedTools ... --disallowedTools ...
```

- **No `--dangerously-skip-permissions`.** `acceptEdits` accepts file reads and edits inside the working directory
  (the workspace and its `.worktrees/`); `--permission-prompts none` means anything that would ask is denied.
- **Allowed**: `Skill`, `Task`/`Agent` (the orchestrator dispatches roles), `TodoWrite`, `Read`, `Glob`, `Grep`,
  `Edit`, `Write`, and these shell commands only: `git *`, `gh *`, `jq *`, `test *`, `ls`, the repo's `GATE_CMD` and
  `WORKTREE_SETUP_CMD` (each also with arguments), and the plugin's scripts by file name (`task-queue.sh`,
  `claim-task.sh`, `task-worktree.sh`, `delivery-config.sh`; `delivery-init.sh` only during Setup).
  `RUNNER_EXTRA_ALLOWED_TOOLS` adds rules.
- **Denied**: `WebFetch`, `WebSearch`, `NotebookEdit`, cron/scheduling/remote-trigger/notification tools,
  `Workflow`, `Monitor`, worktree-switching tools; `gh api`, `gh auth`, `gh repo create|delete|edit|rename|archive|
  fork|sync`, `gh secret`, `gh variable`, `gh ssh-key`, `gh gpg-key`, `gh extension`, `gh codespace`, `gh release`,
  `gh workflow`, `gh run rerun`, `gh gist`, `gh config`, `gh alias`; `git push --force` / `-f` (the plugin uses
  `--force-with-lease`), `git config --global|--system`, `git credential`; and **`gh pr merge` in every mode except
  Auto-merge**.
- **Settings**: only the user's own (`--setting-sources user`, where the plugin is enabled). The repo's
  `.claude/settings*.json` is not loaded, so a repo cannot grant itself permissions or install hooks. No MCP servers
  or connectors are loaded (`--strict-mcp-config`); the smoke run confirmed `mcp_servers: []`.
- **Environment**: the parent environment minus anything whose name looks like a secret (`*TOKEN*`, `*SECRET*`,
  `*PASSWORD*`, `*API_KEY*`, `*ACCESS_KEY*`, `*AUTH*`, ...) and minus `GIT_*`, `GH_*`, `GITHUB_*`, `RUNNER_*`.
  Added back: `GH_TOKEN` and a github.com-only git auth header for **the one account that owns this repo**, and at
  most one Claude credential (none for the `claude login` session). Other accounts' tokens, provider keys and
  `ACCESS_KEY` never reach the session; tests assert it. `RUNNER_ENV_PASS` lets named variables through.
- **Limits**: per-tick timeout (kills the process tree), `--max-turns`, daily tick cap, one run per repo, a cap on
  repos running at once, Stop and a global stop-all that kill the tree (`taskkill /T /F` on Windows, the process
  group elsewhere). Stopping the server stops every session.
- **Logs**: `.runs/…jsonl` holds parsed stream events with known tokens, their git Basic-auth form and
  token-shaped strings replaced by `***`. Permission denials reported by Claude Code are shown in the Run panel:
  a denial is a design signal (either the action was wrong, or the allowlist needs a rule you approve).

### What this does not protect against (be clear-eyed)

The allowlist is a **seatbelt, not a sandbox**. An agent that can edit the repo and run its gate can run arbitrary
code as your OS user (the gate executes repository code), and `git`/`gh` with a token can do a lot. Concretely:

- A malicious task or repo file can make an agent write code that exfiltrates what the OS user can read, when the
  gate runs it. Mitigation today: only run the loop on repos and issue authors you trust; fine-grained token; no
  other secrets in the environment. Real fix: Phase 5 sandbox.
- Supervised mode denies `gh pr merge` and `gh api`, but a session could still merge through code it runs in the
  gate, using the same token. **Branch protection on the base branch (required review or required checks) is the
  control that actually holds**, and on a single account the "review" is yours anyway. A separate bot account for
  agents, without merge rights, makes the human merge real. This is the most important setup decision.
- Your user-level Claude Code configuration (other plugins, their hooks, your CLAUDE.md) also loads into runner
  sessions, because the plugin is enabled there. That is your own configuration, but it widens the supply chain.
  Phase 5's per-repo Claude profile fixes it.

### Threat model

| Threat | Path | Controls now | Residual risk / later |
| --- | --- | --- | --- |
| Prompt injection | Issue, PR, comment or file tells an agent to do something else | No network tools; no merge in supervised modes; one repo's token; untrusted-content note in the system prompt; planner has no code tools and every write needs approval; human merge on evidence | Arbitrary code via the gate. Sandbox (Phase 5), bot account, branch protection |
| Token scope | The repo's token is broad (classic PAT, `gh` OAuth) | Token type is detected and a warning shown before every start and in the Repo tab; docs recommend a fine-grained PAT limited to the repo (contents, issues, pull requests: read/write) | gh-board cannot verify a fine-grained token's actual scope |
| Runaway cost | Loop spins, retries or fans out | Supervised serial default; daily tick cap; per-tick timeout and turn cap; stop on first failed tick; idle backoff; optional `--max-budget-usd`; cost per day displayed (as reported by Claude Code) | Subagent spend inside one tick is bounded only by timeout/turns. Budgets per repo in Phase 4 |
| Supply chain | Plugin replaced by another source; malicious repo settings/hooks; dependency install in `WORKTREE_SETUP_CMD` | Plugin source and ref checked against the expected fork before every start; never auto-installed or updated; repo settings not loaded; git hooks disabled for gh-board's own clone/fetch | Plugin content is not pinned to a commit (a `RUNNER_PLUGIN_COMMIT` pin is an easy addition). Dependency installs run with your user's rights |
| Leaks in the UI | Token echoed in output | Scrubber on every logged string; routes never return tokens; tests scan responses and logs | Secrets the scrubber cannot recognise (not token-shaped, not known to gh-board) |
| Remote images in evidence | A PR comment embeds a tracking image | Only GitHub-hosted media is loaded inline, with no referrer; other hosts are links | GitHub-hosted content is still attacker-supplied pixels |
| CSRF / other local users | Another site or user hits the local API | Existing Host/Origin check and optional `ACCESS_KEY`; every dangerous route needs `confirm: true` | The confirmation is a UI contract, not authentication. Do not expose the port without `ACCESS_KEY` |

## 6. Model allocation: the review side is strongest

This policy is the user's judgment. It is not something the talk tested.

**Reasoning.** Checking is cheaper and more reliable than producing. A modest writer under a strong checker
converges: a weak writer mostly costs retries. A weak reviewer is the dangerous case, because it lets bugs through
with false confidence. So:

1. The strongest model plans and writes specs (what to build), and does the independent review.
2. A cheaper, faster model implements inside tight constraints (lint, types, tests, banned patterns).
3. **Deterministic checks run before any model review.** The implementer must pass the gate before opening a PR,
   and the reviewer skill refuses a PR with a failing check. A model judges intent and design, not what a linter
   can catch.
4. The reviewer is **independent**: fresh context (the plugin enforces it) and, where possible, a different model
   than the writer. **A reviewer is never a lower tier than an implementer.**
5. Escalate the writer to a stronger model when the cheap one keeps failing.

**Caveats.** Hard or novel work (algorithms, concurrency, unfamiliar domains) still needs a strong writer: raise
`MODEL_IMPLEMENT_M` for that repo, or split the task. Retry cost can exceed the savings if the weak writer needs
many attempts; the Phase 4 metric "retries per task by implementer model" exists to show that.

### Three tiers

| Tier | `.env` | Default | Resolves to | Notes |
| --- | --- | --- | --- | --- |
| cheap | `CHEAP_MODEL` | `sonnet` | `claude-sonnet-5-5` | The writer for small, tightly checked tasks |
| strong | `STRONG_MODEL` | `opus` | `claude-opus-5-5` | Re-review, patching, large tasks |
| top | `TOP_MODEL` | `fable` | `claude-fable-5-2` | The strongest and most expensive: planning and first review |

Values are Claude Code model aliases because the plugin hands them to the Agent tool's `model` input, which takes
aliases (`sonnet`, `opus`, `fable`, `haiku`); `claude --model` accepts the same aliases and full ids. Each
repo can override the three models and pick a preset in its Model policy panel (Repo tab). Those choices are stored
on this machine in `.runner.json`; they are inputs to the diff below, not a second source of truth.

### Presets (per repo; default Balanced)

| Role | Key | Balanced `$$` | Frugal `$` | Max quality `$$$` |
| --- | --- | --- | --- | --- |
| Planner chat, spec authoring, decompose | (Settings / session model) | top | strong | top |
| Implementer `size:S` | `MODEL_IMPLEMENT_S` | cheap | cheap | cheap |
| Implementer `size:M` | `MODEL_IMPLEMENT_M` | cheap | cheap | cheap |
| Implementer `size:L` | `MODEL_IMPLEMENT_L` | strong | strong | top |
| First review | `MODEL_REVIEW` | **top** | strong | top |
| Re-review after a patch | `MODEL_REREVIEW` | strong | strong | top |
| Patcher | `MODEL_PATCH` | strong | strong | top |
| Re-review scope | `REREVIEW_SCOPE` | narrow | narrow | narrow |

Why Balanced looks like this:

- **Planning on top.** An issue is the prompt every later agent runs from; a mistake there is paid for in every
  implementation, review and patch that follows. It is also the lowest-volume role, so the top model costs least
  here. `/delivery-loop:author-spec` and `decompose` have no model key in the plugin: they run on the model of the
  session you start them in, so run them with the top model (the planner chat does this by default).
- **First review on top.** The first review is the control that decides what reaches you, and the plugin has no
  way to tell a risky change from a safe one, so the only way to give risky changes the top model is to give it to
  every first review. That is the main cost of Balanced: one top-tier session per PR. Reviews read a diff and run
  commands, so they are much smaller than the implementation they check, but on a subscription the top model draws
  down usage limits fastest. If reviews stall on limits, switch that repo to Frugal.
- **Re-review on strong.** With `REREVIEW_SCOPE=narrow` it covers an incremental diff, the failing criteria and the
  gate. It is still at least the tier of every writer, including the patcher.
- **Patch on strong.** The closest the plugin gets to "escalate when the cheap writer fails" (see the gap below).
- **`size:L` on strong.** Mostly theoretical: `size:L` is never claimable and is split first.

The reviewer is a different model than the S/M implementer in all three presets, and never a lower tier than any
implementer. `MODEL_REREVIEW` equals `MODEL_IMPLEMENT_L` in Balanced and Frugal; that is the same tier, which is
allowed, and `size:L` is rarely implemented at all.

### What the panel and the server do

- Show, per role: the value now in `delivery.conf`, its tier chip (cheap / strong / top, or "no tier" for an empty
  or unknown value), the resolved model id, and the preset value.
- **Validate** (`loop/models.mjs`, `validate`): an error when `MODEL_REVIEW` or `MODEL_REREVIEW` is a lower tier than
  any `MODEL_IMPLEMENT_*`; warnings when a reviewer is empty (it inherits the session model, so its tier is unknown),
  is outside the tiers, or is the same model as an implementer. Both the file's current values and the preset (after
  tier overrides) are checked.
- Show the exact diff of `.claude/delivery.conf`. gh-board does not write the file or open a PR: you copy the diff,
  or click "Ask the planner to file a task", and the change arrives through a task, a PR and your merge.
- **Test models**: a button, never automatic. After a confirmation it sends one prompt per tier
  (`claude -p "Reply with the single word ok." --model <m> --max-turns 1 --tools ""`, no GitHub token, empty
  directory) and shows which model answered or the error. For a subscription sign-in this is the only way to know;
  an API key can list models for free.
  Checked once by hand on the user's Max-plan login while building this: `opus` answered as `claude-opus-5-5` and
  `claude-fable-5-2` answered as itself. `sonnet` was the session default in an earlier smoke run. No tier failed.
- The planner chat uses the tier the selected repo's preset gives the planner (top by default) unless
  Settings > Claude > Planner model is set. Loop sessions do not use that setting: the orchestrator inherits your
  Claude Code default, or `RUNNER_MODEL`.

### Risk-based review (designed; only the display is built)

Goal: review risky changes with the top model without paying for it on every PR (what Frugal would need).

What exists: a task labeled `risk:high`, or in a module you mark **sensitive** in the panel, is listed there with
the tier its first review will get under the current preset and the suggested tier (top). Under Balanced and Max
quality they are already covered; under Frugal the panel says they are not.

What cannot be done without a plugin change: choosing the review model **per task**. `delivery.conf` has one
`MODEL_REVIEW`; the orchestrator skill reads it from the file inside the session; and a tick decides which PR to
review only after it starts. The runner could rewrite the workspace's `delivery.conf` before a tick, or steer the
orchestrator through the system prompt, but both are fragile (a parallel tick reviews several PRs with one value;
prompt steering fights the skill's own rule to keep dispatch prompts to one line) and both put policy somewhere the
repo does not record. So gh-board does not select the tier per run.

### Proposed plugin changes (not made; the delivery-loop repo was not edited)

1. **Risk-based review.** New key `MODEL_REVIEW_HIGH_RISK` (default empty = `MODEL_REVIEW`) and
   `HIGH_RISK_MODULES` (space-separated). `delivery-tick` step 4 passes `MODEL_REVIEW_HIGH_RISK` when the linked
   issue carries `risk:high` or its `module:` is listed; `init` creates the `risk:high` label; the planner sets it.
   With this, Frugal plus top-tier review of risky tasks becomes the natural default.
2. **Escalate after two failed attempts.** `MODEL_PATCH` applies from the **first** patch round, and gate failures
   inside the implementer's own session are invisible to the orchestrator, so "escalate after two failed gate runs"
   cannot be expressed. New keys `MODEL_PATCH_ESCALATED` (default empty = `MODEL_PATCH`) and
   `PATCH_ESCALATE_AFTER` (default `2`): `delivery-tick` already reads the latest `Patch iteration: n/3` comment and
   would pass the escalated model when `n >= PATCH_ESCALATE_AFTER`. Then the presets could patch on cheap first.
3. Optionally `MODEL_IMPLEMENT_RETRY` for a task re-claimed after an implementer gave up (`RECLAIMED` in the
   claim ledger), the observable form of "the cheap writer could not pass the gate".

Each needs the plugin's six-place checklist (config.sh, init, delivery-config, README, spec, config-test). Until
then gh-board keeps `MODEL_PATCH` at strong or above and measures retries (Phase 4).

## 7. Phase plan

### Phase 2: correct once, enforce forever

- **Corrections ledger**: every reviewer finding and every human request-changes reason (found by the marker
  gh-board already writes) is recorded with repo, module, PR, and a category. Categories come from a small fixed
  taxonomy first (missing test, wrong layer, naming, error handling, security, scope creep, flaky check), assigned
  by a cheap model, then refined.
- **Trigger**: the same category twice in one repo (or the same finding text, fuzzy-matched) files a
  `module:infra` task "Add a check for <category>" through the planner path: a lint rule, a type, a test or a gate
  step, with the acceptance criterion that the new check fails on the offending commit and passes on the fix.
- **Never** extend `AGENT_RULES_FILE` automatically. A prose rule is the fallback only when the planner states why
  no check can express it, and it is flagged for review after N more occurrences.
- Ledger lives in GitHub (a pinned tracking issue per repo, one comment per correction) so it survives gh-board and
  is visible to agents; gh-board renders it.
- UI: a "Corrections" section in the Repo tab: repeated categories, the check that closed each one, recurrences
  after the check (a recurrence means the check is wrong).

### Phase 3: evidence standards

- Per repo type, a declared evidence standard in `AGENT_RULES_FILE` and enforced by the reviewer: web apps
  (screenshots or video from a headless browser run of the changed flow), APIs (recorded request/response of the new
  endpoint against a running server), libraries (property tests), stateful UI (a state chart checked against the
  implementation), data jobs (before/after counts).
- Evidence capture is a script in the repo run by the gate or by a dedicated `evidence` step, uploading artifacts
  to the PR; the reviewer requires them and re-runs the capture in its clean checkout.
- The review screen gains a required-evidence checklist next to the criteria; a PR without required evidence shows
  as unreviewable, not as "no evidence".
- Auto-merge gate becomes: evidence present and reviewer-reproduced + gate green + review approved + no
  `needs-human`. That check runs in gh-board before the plugin's own auto-merge is allowed for a repo.

### Phase 4: the outer loop

- **Release fuzz agent**: after merges, an agent uses the real app (browser or API) against a preview build,
  follows the specs as a user would, and files issues with reproduction steps and evidence. Its issues enter the
  planner's triage queue, not the ready queue.
- **Fix PRs** flow through the same loop; reverts are detected from history.
- **Metrics** (per repo, per week, computed from GitHub and `.runs/`): PRs per day, revert rate, escalation rate,
  cost per merged PR, time from ready to merge, patch rounds per PR, first-review pass rate, and **retries per task
  by implementer model** (patch rounds and re-claims, split by the `MODEL_IMPLEMENT_*` value in force and by task
  size). The last one answers whether a cheap writer is saving money: cheap-model cost per merged task including
  its retries and the strong patches it triggered, against the strong-model baseline.
- **Budgets per repo**: daily and monthly spend caps enforced by the runner, with the dial dropping to Supervised
  when a budget or an error-rate threshold is crossed.

### Phase 5: isolation, other engines, teams

- **Sandbox**: each tick in a container (Docker locally, cloud later) with the workspace mounted, no home
  directory, egress limited to GitHub and the model API. The runner already isolates everything a session needs
  (cwd, argv, env), so the change is in how the process is spawned. Only then is a permission-bypass mode
  defensible, and only inside the sandbox.
- **Per-repo Claude profile**: choose `CLAUDE_CONFIG_DIR` per repo (the user has a default profile and
  `claude-work`). This also gives the runner a clean profile with only the delivery-loop plugin enabled.
- **Multi-provider engine**: the plugin is Claude Code specific. Non-Claude implementers would need either a
  compatible agent harness that can run the skills, or a second engine behind the same GitHub conventions. The
  conventions (labels, comments, criteria) are the contract, so this is possible without changing the board.
- **Teams**: several humans on one board, review assignment, per-person inbox, audit trail of who merged what.

## 8. Out of scope (explicitly)

- Reimplementing the loop's logic in gh-board, or editing the plugin from gh-board.
- A database, or any local state the backlog depends on.
- Installing or updating Claude Code plugins.
- Pushing to a base branch, creating repositories or changing repository settings.
- Scoring repositories beyond the ok / partly / missing readiness view.
- Making untrusted repositories safe to run: slice 1 assumes you trust the repo and the people who can file issues.

## 9. What is not verified

- **The connector on a real deployment.** It is tested between two real servers with an in-memory database, not on Vercel
  with Upstash; its delay and cost there are calculated.
- **No loop run from gh-board has delivered a pull request yet.** Eleven real ticks ran on 25 November 2026. The early ones
  were stopped by denied commands, the later ones by Claude Code's 10-minute limit on background agents, and all were
  logged as finished. Both causes are fixed and tested against a stub CLI and a mock GitHub; the fix still needs one
  real supervised tick to prove it. (Runs from a terminal, on the same plugin, did deliver.)
- Whether the allowlist is sufficient in practice. The flags are accepted by Claude Code 2.1.331 and the plugin
  loads in such a session, but rule matching for the plugin's real commands (quoted Windows paths, compound
  commands, command substitution such as `path=$(bash ".../task-worktree.sh" 12)`) is untested. Expect denials on the
  first supervised tick; they are listed in the Run panel. Acceptance criteria that are not the gate, `test` or
  `git`/`gh`/`jq` need a rule in `RUNNER_EXTRA_ALLOWED_TOOLS`.
- `/delivery-loop:init` and the review skill ask the human questions when run interactively; under the runner they
  can only report them in the final message.
- That `acceptEdits` with `--permission-prompts none` confines reads to the workspace as documented by `--help`.
- The reviewer comment parser against real reviewer output (it is heuristic: status word plus quoted command).

## Chat skills and run_loop_skill

The planner chat loads a playbook per ask with `use_skill` (`loop/skills/*.md`): lookups, planning, audits, bug triage,
backlog grooming, specs, and one playbook per delivery-loop skill (`deliver-task`, `review-task`, `patch-task`,
`task-status`, `decompose`, `author-spec`, `author-styleguides`, `run-loop`). The chat itself has no code tools. To act
like the loop it calls `run_loop_skill`, which runs the plugin's real skill (`next-task`, `deliver-task`, `review-task`,
`patch-task`, `task-status`, `decompose`, `author-spec`, `author-styleguides`, `delivery-tick`, `init`) as one session in the
runner's sandbox: same workspace clone, scoped token, allowlist and caps as a tick, with merging denied.
Every run needs an approval card, and "Auto-approve writes" does not cover it. Arguments are validated against a
per-skill pattern before anything starts (`runner/command.mjs`, `RUNNABLE_SKILLS`). Progress streams into the chat; stopping
the chat stops the run.

## Several sessions, and a main agent

Up to four chats can run at once. Each keeps its own repo and keeps running while another is on screen; showing a chat
brings the board to its repo. Provider and Auto-approve apply to all of them.

A planner chat can act as a main agent. `dispatch_agents` starts one delivery-loop session per repo and returns,
`agent_status` reports on them (and can wait for the next one to finish), and `stop_agent` stops one. Each is an ordinary
runner session: same sandbox, daily cap and one run per repo, up to `RUNNER_MAX_REPOS` (default 4) at once, never
merging. The dispatch needs an approval card listing every task, even with Auto-approve. Dispatched agents keep running
if the chat is stopped or closed; stop them from each repo's Run panel or by asking the chat. Running several at once
spends your Claude usage correspondingly faster.

Above the chat, an agents list shows every repo with a run: working, needs you (failed or escalated), or done and not yet
opened. Selecting one opens that repo's board. The list is held in memory and starts empty after a restart.

## Knowing when an agent needs you, and not having to start one

**Phone notifications** (Settings > Phone notifications, off by default). The board pushes through [ntfy](https://ntfy.sh)
(or a server of your own) when an agent escalates a task, opens a pull request, fails, or finishes. Install the ntfy app
and subscribe to the random topic Settings shows. A message names the repo and says what happened; it never carries issue
text or code. The topic is stored in `.notify.json`; anyone who knows it can read your notifications, so use New topic
if it leaks. Owner only, and not on the hosted board (which runs no agents).

**Comments on diff lines.** In a pull request review, every diff line has a + button. Comments you add there go back with
Request changes: pinned to their lines on GitHub when GitHub accepts them, and always listed in the review text, which is
what the patcher reads.

**Auto-start** (the checkbox in the Run panel, off for every repo). A session starts by itself when something *new*
appears: a ready task, a task with changes requested, or an agent pull request whose checks fail. Work already waiting
when you turn it on is left alone. It never starts while a session runs, always obeys the daily session and spend caps,
and merges only if the autonomy dial says so. State is in `.triggers.json`; `TRIGGER_POLL_MS` (default 60000) sets the
check interval. Auto-start runs on the computer running gh-board, so it only works while that computer is on.

## Remote access (Settings > Remote access)

`tunnel.mjs` publishes the board to your tailnet with `tailscale serve` on HTTPS port 8443. The server stays bound to
loopback. Turning it on creates an access key (`.tunnel.json`, git-ignored); every remote request needs it, requests
from this computer do not. A request counts as remote if it carries proxy headers, so a forwarded request cannot pass as
local by sending `Host: localhost`. Only this computer can turn it on or off or replace the key. It never uses Funnel,
and it refuses a port that already serves something else. Anyone holding the link can act with your GitHub accounts and
spend your Claude usage. The computer must stay on and awake.

## Hosted board (Vercel)

`vercel.json` sends every path to `api/index.mjs`, which runs the same request handler (`hosted.mjs` holds the
differences). Set in the Vercel project: `ACCESS_KEY` (12+ characters; until then every request gets 503),
optionally `GITHUB_TOKEN` and `AI_GATEWAY_API_KEY` (otherwise the deployment's OIDC token is offered to AI Gateway).
`NODEJS_HELPERS=0` keeps request bodies unread for the handler. Sign in on the page with the access key.

Available: boards, issue view/create/update/close/comment, loop status and review pages, and a chat that reads the repo
through the GitHub API. Not available: the runner, code search without a connected computer, the Claude sign-in settings. GitHub tokens and provider keys
added in the UI are saved, encrypted with a key derived from `ACCESS_KEY` (`vault.mjs`), in an Upstash Redis database
connected under the project's Storage tab (`KV_REST_API_URL`, `KV_REST_API_TOKEN`). Changing `ACCESS_KEY` discards them. Chats are saved there the same way. Agent sessions and
pending approvals live in one server instance's memory. When a follow-up reaches an instance without the session, the
browser's copy of the conversation is replayed (newest turns, without tool results). An approval can still fail to arrive.

### Connecting a computer to the hosted board

The hosted chat can search and read the code on a computer running gh-board (`relay.mjs` hosted, `connector.mjs` local).
On the hosted board choose **Connect a computer** in the sidebar. On the computer, enter the address and code under
**Settings > Hosted board**. The code works once, for 10 minutes. It needs the Redis database.

- The computer calls out over HTTPS and opens no port. Every request it makes is signed with its own key.
- It accepts four requests: status, search, read a file, and clone a repository. Search and read cover committed files
  of linked repositories. Cloning needs your approval. It cannot run commands or change files.
- Anyone who controls the hosted board can use those four. Disconnect from either side to end it.
- Each signed-in user connects their own computer; one per user.
- An idle computer asks every 20 seconds, about 130,000 function calls and 260,000 database commands a month. That can
  exceed a free Upstash or Vercel plan, so check your limits. The first request after a quiet spell can take 20 seconds.

### Claude on your subscription (opt-in)

By default hosted Claude chat uses AI Gateway. To use your own subscription instead, add both to the Vercel project and
redeploy:

1. `CLAUDE_CODE_OAUTH_TOKEN`: the token from `claude setup-token`. It lasts about a year.
2. `VERCEL_SUPPORT_LARGE_FUNCTIONS=1`: Claude Code is about 400 MB, over the standard function size (large functions
   are a Vercel beta). With it set, the build installs Claude Code; without it, chat says what is missing.

Optionally set `CLAUDE_MODEL`; the model menu cannot be saved on the hosted board. The agent process gets the token and
a scratch home folder, none of the project's other secrets, and no file or shell tools. A lost session is replayed
from the browser, as above. Anyone who can sign in to the board spends your subscription, so
this is for a board only you use: Anthropic does not allow offering your subscription to other people. Remove the token
to go back to AI Gateway.

## Multiple users (opt-in)

A board has one owner and the people the owner lets in. The owner keeps the whole board. Everyone else is a member, with
their own GitHub token, OpenAI or Gemini keys, Anthropic API key and chats, stored under `.users/<id>` locally or in
their own encrypted database entry when hosted. A member never gets the owner's tokens, keys, Claude sign-in or AI
Gateway, a local checkout, the delivery loop, remote access settings, or a custom provider address. Members may only call
the routes listed in `users.mjs`. Whoever runs the board can technically read the tokens members save on it.

### Which ways of signing in are on: `LOGIN_METHODS`

`LOGIN_METHODS` is a comma-separated list of `github`, `google` and `password`. **Not set, or blank, it means `github`
alone.** A way that is not listed is off even when its credentials are set:

- the sign-in page has no button or form for it, and its `/auth/...` addresses answer like any address that does not exist;
- its routes in Settings do nothing, and Settings does not show it;
- sessions made with it stop being valid. What it stored (email users, a member's saved data) is kept, so listing it
  again brings the people back; they sign in again.

A word that is none of the three is ignored, with one warning in the server log. **The access key always works** and
always signs in as the owner, whatever the list says. Sign-in pages show only where the board asks for a key (hosted,
`ACCESS_KEY` set, or a remote tunnel request).

### Sign in with GitHub

Set all three, then restart or redeploy:

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: a GitHub OAuth app (below).
- `OWNER_GITHUB_LOGIN`: your GitHub username.

And, recommended, `OWNER_GITHUB_ID`: the numeric id of that account (`gh api user --jq .id`).

The sign-in page then shows **Continue with GitHub** as its one button, with the access key folded away below it. If
any of the three is missing there is no button, the key form is the main form, and **Settings > Users** names what is
missing.

**Unless you open sign-up (below), only people the owner added can sign in:**

- **The owner** is the account named in `OWNER_GITHUB_LOGIN`, always. With `OWNER_GITHUB_ID` set, only the
  account with that id counts, whatever it is called. Without it, whoever holds the username is the owner: do not give
  it up, and change the setting before you rename your account.
- **Anyone else** only once the owner has added them in **Settings > Users** by GitHub username. The board asks GitHub
  who that is (`GET /users/<name>`, with the owner's account, or without one) and keeps the account's numeric id, its
  username and avatar at that moment, and the date. Only personal accounts can be added, not organizations. **Invite
  someone** writes a message with the address and the steps; the board sends nothing itself, the owner sends it (copy,
  Gmail, mail app, share menu). Until their first sign-in the person shows as invited: that is a note `seen:<id>` kept
  beside the blocked people, never in their entry on the list, so a slow sign-in cannot put a removed person back.
- **Membership is the numeric id, never the name.** A person who renames their account keeps access; someone who
  registers the old name does not get in. (Adding that name again adds the new account, as a different person.)
- **Someone who was not added** is sent back to the sign-in page with a line naming the username they came with, asking
  them to have the owner add it. No session is made, nothing is stored for them, and the token GitHub issued is not kept
  (the board also asks GitHub to revoke it).
- **Removing someone** takes them off the list first, then ends their sessions and deletes what they stored on the
  board (GitHub tokens, provider keys, Claude key, chats, paired computer), and only theirs. Every request of a member
  who came in with GitHub looks the id up in the stored list, so being removed, or not being there, ends access on the
  next request. If the list cannot be read (the database is down, the file is damaged), nobody but the owner gets in.
- **Blocking someone** (Settings > Users, from the list or by username) writes a note with their numeric id first,
  then does everything removing does, and asks GitHub to cancel the access they gave the board. Only the id, the
  username and the date are kept, so they cannot be added or join again until the owner unblocks them.
- `BLOCKED_GITHUB_LOGINS` (comma separated) still shuts out particular usernames, listed or not.
- **Where the list is kept**: on your own computer in `.github-users.json` in the data folder (mode 0600); hosted, in
  the connected database, one sealed entry per person (`github-users.mjs`), read on every request, never cached, safe
  with several server instances. Changing `ACCESS_KEY` on the hosted board discards it with everything else saved there.

A member's GitHub token comes from the sign-in (scope `repo read:org`). (Or, with a GitHub App, only the repositories they choose: see "Choosing single repositories" below.) **When the owner signs in with GitHub**, the
token from that sign-in is saved only if the board has no GitHub account for that username, or GitHub refuses the token
of the one it has (expired or revoked): signing in repairs the connection. A working account is never replaced. On the
hosted board the newest stored state is loaded first and the change is saved over that.

The sign-in uses the authorization code flow with `state` (kept in an HttpOnly cookie, compared in constant time, used
once) and PKCE (`S256`).

#### Open sign-up: anyone with a GitHub account

**Settings > Users > Who can join** has two choices: **Only people I add** and **Anyone with a GitHub account**. The
choice is stored (sealed, beside the block notes: `.github-door.json` locally, its own entry in the database when
hosted) and read on every sign-in, so it takes effect at once on every server instance. Until the owner chooses there,
`GITHUB_SIGNUP` decides: `open`, or `invited`, which is also what blank or any other word means (another word is named
once in the server log). If the stored choice cannot be read, sign-up is closed.

- **Open needs `OWNER_GITHUB_ID`.** Without it the owner is whoever holds a username, which is not enough once
  strangers can come in: Settings refuses to open sign-up, `GITHUB_SIGNUP=open` is ignored with a line in the log, and
  nobody joins.
- **Joining.** At their first sign-in a new person is written to the same list as the people the owner adds, by
  numeric id, marked as having joined by themselves, with the date. The write only succeeds if there is no entry yet
  (`HSETNX`), so two sign-ins at once on two instances lose nobody and overwrite nobody. Every later request is checked
  against that list exactly as for an added person.
- **`MAX_MEMBERS`** (default 20) is the most people on the list. When it is reached, a new person is told the board
  is full and nothing is stored for them; the owner can still add people by name.
- **Closing sign-up** keeps everyone who joined and stops new people at their next attempt. Settings says so.
- **Removing** someone while sign-up is open deletes what they stored, and they can join again, empty. To keep someone
  out, block them. A block and a sign-in at the same moment cannot both win: the block writes its note before it takes
  the person off the list, the sign-in writes the person and then reads the notes again, and takes itself back out.
- **The sign-in page** says that anyone with a GitHub account can join, what GitHub will be asked for (read and write
  access to repositories, private ones included, and organization membership) and why, and links to **`/privacy`**: a
  public page with no script that says what the board stores, where, for how long, who can reach it and how to delete
  it. `PRIVACY_CONTACT` (an email address or an https address) adds a contact line to it.
- **Delete my account** (Settings > Sign-in session, members only) asks the person to type their own name, then
  deletes their saved keys, GitHub connection, chats, paired computer, sessions and place on the list, asks GitHub to
  cancel the access they gave the board, and signs them out.

#### Limits for members

They apply to every member, however they signed in, hosted or local, and never to the owner. They are counted in the
shared database when hosted (so more server instances do not mean more allowance) and in memory locally. A refusal is
a plain 429 with a `Retry-After` header and a sentence saying when to try again. If the counter cannot be reached the
request is refused with a 503: an outage opens nothing, and the owner is not affected.

| What | Default | Variable |
| --- | --- | --- |
| Requests per minute | 120 | `MEMBER_REQUESTS_PER_MINUTE` |
| Chat messages per hour | 60 | `MEMBER_CHATS_PER_HOUR` |
| Replies being written at once, per person | 2 | `MEMBER_RUNNING_CHATS` |
| Members' replies being written at once, per server instance | 8 | `MEMBER_RUNNING_CHATS_PER_INSTANCE` |
| Saved chats, total size (oldest deleted first) | 5 MB | `MEMBER_STORAGE_MB` |
| Calls from a member's paired computer, per minute | 180 | `MEMBER_COMPUTER_CALLS_PER_MINUTE` |
| An approval left unanswered is taken as no after | 10 minutes | `MEMBER_APPROVAL_SECONDS` |
| Saved chats, number | 300 hosted, 500 local | |
| One chat message, attachments included | 4 MB | |
| Any other request | 256 KB | |
| GitHub sign-ins from one address in 15 minutes | 20 | `GITHUB_SIGNINS_PER_ADDRESS` |
| Files a chat made for download | 30 files, 20 MB per person and instance | |

Hosted, a person removed through one server instance may still have working copies of their tokens on another:
each instance asks the list about everyone it holds every `MEMBER_SWEEP_SECONDS` (default 600) and drops those who
are gone. Their sessions are refused everywhere from the moment they are removed.

The defaults fit a small free database: 20 people at 5 MB of chats each is 100 MB at most. Raise `MAX_MEMBERS` and
`MEMBER_STORAGE_MB` together with the database. A paired computer is answered only while its person is on the board:
pairing, asking for work and answering all check, and a computer whose person was removed, blocked or deleted is
refused and forgotten, as is a pairing code they had not used. A computer's rows expire 90 days after it last asked.

A member's chat is the member's own cost: it runs on the key they saved, never on the owner's key, Claude sign-in or
AI Gateway. What the owner pays for is the server and the database. Hosted, each request of a member costs 5 database
commands (4 before the limits: the session, the list entry, their saved state; 1 for the count, 2 on an instance's first
request of each minute), and a refused one 3. With Auto-approve on, a member's chat still asks before deleting an issue or a
label, closing, committing a file, or creating several issues at once.

#### Creating the GitHub OAuth app

1. On GitHub open **Settings > Developer settings > OAuth Apps > New OAuth App** (github.com/settings/developers). For
   an app owned by an organization, use the organization's settings instead.
2. **Homepage URL**: the address of the board, e.g. `https://<board>`. **Authorization callback URL**:
   `https://<board>/auth/github/callback` exactly (for a board on your own computer, `http://localhost:3000/auth/github/callback`
   with the address and port you open it at). An OAuth app has one callback URL, so a hosted board and a local board
   need an app each.
3. Register it. Copy the **Client ID** into `GITHUB_CLIENT_ID`, choose **Generate a new client secret** and copy it
   into `GITHUB_CLIENT_SECRET` (GitHub shows it once).
4. Optional: tick **Enable Device Flow** if you also want the "Sign in with GitHub" button that connects GitHub
   accounts inside the app (`GITHUB_CLIENT_ID` alone turns that on).

**Some organizations must approve the app.** An organization with OAuth app access restrictions hides its repositories
from an app it has not approved: people sign in fine, but that organization's private repositories are missing or
unreadable. On GitHub's authorization screen the person can press **Request** (or **Grant**, as an owner) next to the
organization, and an organization owner approves it under **Organization settings > Third-party Access > OAuth app
policy**. An organization that enforces SAML single sign-on also asks for an active SSO session when authorizing.

#### Choosing single repositories: sign in through a GitHub App

The OAuth app above asks each person for `repo`: every repository they can open. With a **GitHub App** instead, the
person chooses on GitHub's own page which repositories the board may use (all of an account's, or single ones), and can
change that at any time. The board then holds nothing that opens the rest.

**Off unless all three are set**: `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_SLUG` (the app's short
name, as in `github.com/apps/<slug>`). With none of them, sign-in is the OAuth app exactly as before. With only some,
the log names what is missing and sign-in stays as before. `LOGIN_METHODS`, `OWNER_GITHUB_LOGIN`, `OWNER_GITHUB_ID`,
`GITHUB_SIGNUP` and the list of people work the same in both; `GITHUB_CLIENT_ID`/`_SECRET` are no longer needed for
sign-in once the three are set (keep them for a while, see "At the switch").

**Setting it up** (about one click): in a terminal, `node scripts/github-app-setup.mjs --url https://<board>`. It opens
a page with one button; GitHub shows the app it is about to create; you press **Create GitHub App**; GitHub sends the
browser back to the script on your computer, which fetches the client id and secret and saves the three settings: in
`.env` for a board on your computer, or in the linked Vercel project (`vercel env add`, values over stdin) for an
`https` address. The secret is never printed. The app's private key and webhook secret are not used by the board and are
thrown away. Then restart or redeploy. `--help` lists the options (`--org`, `--only-me`, `--name`, `--save`).
By hand instead: GitHub > Settings > Developer settings > GitHub Apps > New: callback URL
`https://<board>/auth/github/callback`, setup URL `https://<board>/auth/github/setup` with **Redirect on update** ticked,
**Request user authorization (OAuth) during installation** not ticked, webhook not active, the permissions below, and
"Any account" if strangers may join.

**What the app asks for**, all of it, in the repositories the person chose (`PERMISSIONS` in `github-app.mjs`):

| Permission | Level | What the board does with it |
|---|---|---|
| Metadata | read | (GitHub requires it.) The repository itself, its assignees. |
| Issues | read and write | The board, issue pages, comments, labels, milestones, sub-issues, moving cards, deleting an issue (GraphQL), issue search. |
| Pull requests | read and write | The loop's pull request view, its files and reviews; request changes, close, the labels on a pull request. |
| Contents | read and write | The file tree and files, code search, a commit from the chat (classic mode), creating a branch, merging a pull request. |
| Checks | read | The check results shown beside a pull request. |

No organization permission and no account permission. Because of that, GitHub lets a repository's admin add the app
for that repository without an organization owner. Not asked, and what does not work because of it: **Workflows** (a
commit or merge that changes a file under `.github/workflows` is refused by GitHub), **Administration**, members and
teams. Who a person is comes from signing in, which needs no permission.

**Every GitHub call the board makes was checked against that list.** Under these tokens: `GET /user`,
`/user/installations` and `/user/installations/<id>/repositories` (in place of `/user/repos`, which is never asked),
`/repos/...` for issues, comments, labels, milestones, assignees, sub-issues, pulls, reviews, merge, check-runs,
contents and git refs, `/search/issues` (the board's query always carries `is:issue`, which these tokens require) and
`/search/code` (both only see chosen repositories; one that was not chosen is a validation error from GitHub), and
`POST /graphql` for deleting an issue (needs the person to be an admin of the repository). `GET /users/<name>` (the
owner adding someone) is public.

**At the switch**, for people who are already there:

- Nobody loses anything. Chats, keys, the paired computer and the place on the list are kept under the numeric GitHub
  id, which is the same person in both kinds of sign-in. Nothing is migrated or rewritten at start.
- Sessions made by the OAuth sign-in end, so **everyone signs in with GitHub once more**. That sign-in replaces the
  stored OAuth token (the one with `repo`) with the app's, and asks GitHub to cancel the whole OAuth authorization of
  that person. That needs `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` still set; without them the old token is still
  deleted here, and the person can cancel it at github.com/settings/applications (the privacy page says which applies).
  Someone who never comes back keeps their old token stored, sealed and unused, until they are removed.
- After signing in they see an empty list and **Choose repositories**, until they choose.
- **The owner is never shut out.** The access key works as before. Signing in with GitHub is the owner by
  `OWNER_GITHUB_ID` (or the username) in both kinds, with or without the app installed anywhere. The owner's working
  GitHub account on the board (`GITHUB_TOKEN`, a saved token) is not replaced by a sign-in, as before; to move the
  owner to chosen repositories too, disconnect that account and sign in with GitHub.
- A token pasted under **GitHub accounts** still reaches whatever its owner gave it. That stays possible, by the
  person's own choice.
- **Switching back**: remove the three settings. App sessions end, people sign in through the OAuth app again, and an
  account that came from the app shows "sign in again" until they do. Nothing else is touched.

**Tokens.** GitHub gives a user access token that lasts eight hours and a refresh token that lasts six months and is
**spent on use**: the answer is a new pair and the old pair stops working at once. So the pair is not part of a
person's saved state (a slow save from another instance could put an old pair back). It is kept in a cell of its own,
one per person: hosted `gh-board:ghapp:<id>`, sealed and bound to that name like the state; on your own computer
`.gh-app.json` (mode 0600) in the person's folder. The account in the saved state says only "this is the app sign-in
of GitHub id N". A token is renewed five minutes before it runs out, under a lock every instance sees
(`gh-board:ghapp-lock:<id>`, 30 seconds): the instance that gets the lock reads the cell again, spends the refresh
token only if nobody did meanwhile, and writes the new pair; the others wait for it and use what it wrote. An instance
that still holds the old token gets a 401 from GitHub, reads the cell, and asks again with the new one. If GitHub
refuses the refresh token (the person cancelled the authorization, six months without use, or an instance died between
GitHub's answer and the write, a window of one database command), the account shows "GitHub access has ended. Sign
out, then sign in again", and signing in repairs it; nothing stored is lost. Hosted, this costs one more database
command per member per instance per minute, and five per renewal. An app whose owner switched token expiry off works
too: there is nothing to renew.

**The list of repositories** is asked of GitHub each time (`/user/installations`, then each installation's
repositories): what the app is installed on *and* the person can open. Under the list, **Add or remove repositories**
opens GitHub's page for the app in a new tab; coming back to the board reads the list again, and GitHub also sends the
person to `/auth/github/setup`, a public page that changes nothing and trusts nothing in its address, which forwards to
the board.

- **Nothing installed yet**: an empty list with **Choose repositories**, not an error.
- **An organization that needs an owner's approval**: GitHub sends the request to the owners and returns the person
  with `setup_action=request`; the board says an owner has to approve and that the repositories show after that.
  GitHub offers no way to ask whether a request is still waiting, so the note is shown on that return only.
- **Access removed later** (a repository deselected, the app uninstalled or suspended): it is gone from the list at
  the next look; opening it, from an old chat for instance, gives GitHub's answer with "This repository may not be
  among the ones you let this board use" and where to change that.
- A public repository can still be read by typing `owner/name`; writing needs it chosen.

**Taking access back** follows what the OAuth sign-in does: a refused sign-in and a disconnected account revoke that
token; removal revokes the token; blocking and "Delete my account" cancel the person's whole authorization of the app
(`DELETE /applications/<client id>/grant`) and delete the cell; signing in again revokes the pair it replaces. The app
stays *installed* on the person's GitHub account until they remove it there (the board keeps no app private key, so it
cannot uninstall): the privacy page says so and links to github.com/settings/installations.

**The delivery loop** (owner, on your own computer) hands a token to an agent for a whole run. An app token lasts
at most eight hours and stops early if it is renewed meanwhile, so keep a saved token or the GitHub CLI account for
repositories the loop works on.

**Not checked against the real GitHub**: all of the above was built from GitHub's documentation and tested against
local stand-ins. Before telling people, the owner should run the script once, sign in, choose one repository, and
confirm the list, a comment, and "Add or remove repositories".

### Sign in with Google

Off unless `google` is listed in `LOGIN_METHODS`. Then set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, with or
without the GitHub settings above, and restart or redeploy.

- **Who can come in: anyone with a Google account**, as a member. `BLOCKED_GOOGLE_ACCOUNTS` shuts out particular people;
  `ALLOWED_GOOGLE_ACCOUNTS` lets in only those listed. Both take emails or account ids, comma separated, and also apply
  to people already signed in.
- **A member starts with no GitHub account** and adds one in the app with a token. Only `openid email profile` is asked
  for. The board keeps no Google token, only the account id and email, in the session.
- **People are known by their Google account id** (`sub`), stored as `g-<id>`. Nothing is matched by email: someone who
  uses both GitHub and Google is two separate members.
- **The owner** is the account id in `OWNER_GOOGLE_SUB`. An email never makes anyone the owner, because the owner can run
  agents on your computer. To find your id, sign in with Google once and open `/api/auth/status`: it is `googleId`.
  Without this setting, use the access key (or GitHub) to sign in as the owner.

To create the Google client, copy `firebase.example.json` to `firebase.json` (git-ignored, as it holds your support
email), put in your board's address and a support email of the account that owns the project, and run
`firebase deploy --only auth --project <project id>`. The support email is shown on Google's consent screen. Google
compares redirect addresses exactly: `<address>/auth/google/callback`, including the port. Vercel preview addresses are
not covered. Firebase refuses `127.0.0.1`, so a sign-in started there continues on `localhost`.

### Email and password

Off unless `password` is listed in `LOGIN_METHODS`. Then the owner can also add people by email, with no GitHub or
Google account involved (`passwords.mjs`). It needs no other setting: it is there wherever the board asks for a key and
has somewhere to keep users, which is `ACCESS_KEY` set on your own computer (a file, `.password-users.json`, in the
data folder) or a connected database when hosted. Settings > Users shows email users only while it is listed.

- **Nobody signs themself up.** In Settings the owner enters an email and gets a link to pass on; the board sends no
  mail. The link works once, for 72 hours, and lets that person choose a password (12 to 200 characters, nothing else
  demanded). Opening the link does not use it up; a newer link, turning the person off, or removing them kills it.
  The same button makes a reset link: the old password works until the new link is used.
- **They are members**, known as `p-<random id>`, with their own keys, GitHub token (added in the app) and chats.
  Nothing is matched by email: the same address signing in with Google is someone else, and an address that matches
  the owner's makes nobody the owner.
- **The owner's own email login** is the one exception: set under your own name in Settings while signed in as the
  owner, it opens the whole board like the access key. It is told apart by its stored record, read on every request,
  which only that Settings action writes. The access key keeps working whatever happens to it.
- **Turning off or removing** someone ends their sessions at once: every request of a password session looks up the
  stored record, and if it is missing, turned off, or cannot be read (the database is down, the file is damaged), the
  request is refused. Removing also deletes their saved accounts, keys, chats and paired computer, and nothing else.
- **What is stored**: a scrypt hash of each password (N=32768, r=8, p=3, random salt, parameters kept with it) and
  the SHA-256 of each link, never the password or the link. Hosted, every entry is sealed like the vault's.
- **Limits**: 10 tries per address and 20 per account in 15 minutes, counted before the password is looked at and
  for any email typed, so a refusal says nothing about who exists; every failure reads "Wrong email or password."
  An address over its own limit stops counting against the account, so one address cannot lock a person out. Several
  addresses together can, for up to 15 minutes at a time, and only for new sign-ins: open sessions go on, and the
  owner's access key has a count of its own. In return, guesses at one account stay under 2,000 a day however many
  addresses take part. Changing your own password asks for the current one, 10 tries in 15 minutes.
- **Changing `ACCESS_KEY` on the hosted board discards password users** along with everything else saved there: their
  records are sealed with a key derived from it, so afterwards nobody exists, nobody can sign in with a password, and
  the people have to be added again (their saved keys and chats are unreadable too). On your own computer the file is
  not sealed and changing the key changes nothing for them. To start over there, delete `.password-users.json`.
- The sign-in forms are accepted only from the board's own pages (the browser's `Origin`, or `Sec-Fetch-Site:
  same-origin`), so another site cannot sign a visitor in to an account of its choosing.

## Sign-in sessions

Wherever a key is required (hosted, `ACCESS_KEY` set, or a remote tunnel request), the key is exchanged for a random
session token in an HttpOnly cookie (`session.mjs`). Only its hash is stored: in the database when hosted (sign-in
needs one), in `.sessions.json` locally. A session ends after 12 hours without use (automatic refreshes do not count),
7 days after sign-in, on Sign out or Sign out everywhere (Settings), or when its key changes. A password user's sessions
also end when they are turned off or removed, and all but the one in use when they change their password or use a new
link. A GitHub member's sessions end when the owner removes or blocks them or they delete their account, and every session made with a way of signing in ends
when that way is taken out of `LOGIN_METHODS`. Ten sign-in attempts from one address lock it out for 15 minutes. `?key=` links work only on the local board, for the tunnel.

## Security notes

`security.mjs` sets the response headers (CSP limiting scripts to the board and images to the board and GitHub), refuses
cross-site requests (and any request that changes something unless the browser says it comes from the board's own
pages: `Origin` equal to the host, or `Sec-Fetch-Site: same-origin`; a script calling the API has to send one of them), and validates repo names, issue numbers and GitHub API paths. A saved provider key is forgotten when
its address changes; the hosted board also refuses chosen environment variable names and non-public provider addresses.

Between people on a shared board: every sealed value is bound to the place it is stored in (`vault.mjs`), so an entry
copied to another person's place opens as nothing. That holds for members' entries, which are never accepted
unbound. The owner's own state and chats are still written unbound in this release and read in both forms, so that
the code before it can still read them after a rollback (`BIND_OWNER_ENTRIES` in `vault.mjs` says when to turn it on). A member's folder on a hosted instance is emptied when their context is
made and filled from the database. An approval and a generated file answer only to the person whose chat made them;
anyone else gets the answer for an id that does not exist. The platform's gateway credential (`x-vercel-oidc-token`)
is taken only from a request already known to be the owner's and lives with that request alone. Attached and
generated files and provider conversations are kept per person with a cap each, so one person cannot push out
another's. On sign-out, on deleting an account and when a different person signs in on the same browser, the app
clears what the browser remembered about the last person (repository, open chat, provider and model choices) and
keeps the theme and panel sizes. The page itself is served with `Cache-Control: no-cache`, its hashed files as immutable.

**Not a security boundary: the runner.** Loop sessions may run `node`, `python`, `git`, package managers and the
repo's own scripts as your user, with your GitHub token in their environment. A hostile issue, dependency or repository
that steers them can read your files, call this server on localhost, or push and merge through the API, whatever the
denied-command list says. Run the loop only on repositories you trust, protect the base branch on GitHub (require a
human review), and give the runner a fine-grained token limited to that repository, or run it in a container or VM.

## Other coding agents (Codex)

The Claude Code plugin writes and patches tasks with Claude models. A task can instead be handed to **Codex**: Run panel > "Build a task with Codex…" (shown only when the `codex` CLI is installed on the computer running gh-board: `npm i -g @openai/codex`, then `codex login`; or set `CODEX_BIN`).

- Codex edits files in a throwaway git worktree (`codex exec --sandbox workspace-write`). The task text goes in on stdin, fenced as untrusted data, never on a command line.
- Codex gets **no GitHub token and no Claude credential**. Its own login is used; `CODEX_API_KEY` / `OPENAI_API_KEY` reach it only if the server has them.
- gh-board then runs the repo's gate (`GATE_CMD`) on the result. If it fails, nothing is pushed. If it passes, gh-board commits, pushes `agent/codex-issue-N` and opens a pull request that closes the task, labeled `agent-authored` and `status:in-review`.
- It never merges. The independent Claude review and your own merge decision apply as for any agent pull request.
- Counts toward the daily session cap; one run per repo at a time. Codex's cost is not measured (the session shows $0.00).
- Owner only, local only: not available to members or on the hosted board.

## From an idea to something to try, undo, and the run guess

Three things sit on top of the loop. None of them changes anything by itself: every write is a press and a confirmation by the person, and the scheduled parts of gh-board do not use them.

### One story per piece of work

`GET /api/path?repo=&issue=` (or `&pr=`) answers with five steps (planned, building, checking, ready to try, live), one plain line, and where the path stops for this person and why. It is shown in the issue dialog and at the top of a pull request's review. It is made only from what GitHub says at that moment (the task's labels, the pull request, its checks, deployment statuses) plus, for the owner, whether the runner on this computer could start. It is not shown on board cards or inside the chat.

Members get the same story with their own token. For them it stops where building would start, with the reason: building runs on the owner's computer and is not offered to members.

**The link to try** comes from the pull request's head commit: deployment statuses (`environment_url`), then commit statuses and check runs whose name looks like a preview service. Vercel, Netlify, Cloudflare Pages and Render post these once the repository is connected to them. Only `https` links to a public host name are accepted, without a user name, on the standard port; links to the service's own dashboard and to github.com are left out. The host name is shown beside the link and the page is opened in a new tab without a referrer. gh-board never fetches the link.

A fine-grained token needs **Deployments: read** and **Commit statuses: read** (and Checks, which it already uses) for the link to be found. Without them the story says the preview is not known, not that there is none.

With no preview service, the story says how to get one. Connecting a host is done once on that host's site by the repository's owner; gh-board cannot do it.

**Try it on this computer** (owner, local board only) appears when the repository's base branch has `PREVIEW_CMD="..."` in `.claude/delivery.conf`. After a confirmation that says it runs the branch's code as you, gh-board checks the branch out in a folder of its own, runs `WORKTREE_SETUP_CMD` and then `PREVIEW_CMD` with `PORT` set and no GitHub token or Claude key in the environment, and shows `http://127.0.0.1:<port>` once it answers. One at a time; it stops on Stop, when gh-board stops, or after `RUNNER_TRY_MINUTES` (default 30). The command is read from the base branch, so a pull request cannot choose what is run, but the code it runs is the pull request's: this is not a sandbox.

**Ship it** opens the existing merge confirmation with every warning it has. **Change this** takes plain words and posts them through the existing request-changes path; the story then follows the next round.

### Undo

`GET /api/undo` looks, `POST /api/undo` (with `confirm: true`) prepares. It calls GitHub's GraphQL `revertPullRequest` mutation ([reference](https://docs.github.com/en/graphql/reference/pulls)), which opens a new pull request that reverses a merged one. gh-board never merges it; it opens in the review like any other.

- The confirmation lists what is undone (that pull request's code changes on its base branch) and what is not (data that changed while it was live, and later work on top, with the number of later commits when GitHub gives it).
- Already prepared or already merged: found by the marker in the body or GitHub's own "Reverts owner/repo#N" line, and offered to open in place of a second one. Pressing twice makes one.
- Merged into a branch that is not the main one: said in the confirmation.
- GitHub refuses (later work changed the same lines, or no write access): said in plain words, with "Ask the planner" to take it out by hand. GitHub's documentation says only that "you may need to revert individual commits if reverting the pull request causes merge conflicts"; how the API fails in that case is not documented, so any refusal is reported as "could not be undone automatically" with GitHub's own message.
- After a merge, a failed check or failed production deployment on the merge commit turns the story's last step red and makes "Undo this" the main button. This is only known when GitHub has such a result for that commit.

### The time and cost guess

The start dialog shows a range for time and cost before a run, and the runner panel shows what the last run really took beside its guess. The range is the spread of this person's own finished runs, from `.run-history.json` in the data folder (at most 200 runs, seeded once from the logs in `.runs/`). Three or more runs on the same repository, kind, model and size of work give a range; otherwise three on the same repository or five elsewhere give one labelled rough; with less it says "No idea yet". Stopped runs are not counted. "Past guesses" says how often the real time fell inside the range.

On a Claude subscription nothing is charged per run, and the dialog says so; the dollar figure is then labelled as what the same work would cost at API prices. Members cannot start runs, so nothing is kept for them and nothing goes to Redis.

### Building online (not built; the seam)

Every agent session is started through a "place" (`runner/place.mjs`): `{ id, label, check(), spawn(cmd, args, opts), kill(child) }`. The only place is `localPlace()`, this computer. `createRunner({ place })` takes another. Nothing else in the runner knows where a session runs.

An online place for members would have to provide, and gh-board does not have:

1. **A separate machine per run** (a microVM or container that is thrown away afterwards), because the agent runs code from repositories gh-board's owner has never seen. Never the board's own server.
2. **None of the owner's secrets inside it.** Only a GitHub token limited to that one repository and short-lived, and the member's own Claude credential.
3. **The member's own Claude key.** Anthropic does not permit routing other people's requests through one person's Free, Pro or Max plan ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)); each member must bring an API key, billed to them.
4. **Limits**: time, CPU, memory and disk per run, runs per person per day, a spending cap, outbound network limited to GitHub, the package registries and Anthropic.
5. **Logs streamed back with secrets removed, and a kill that always works.**
6. **Someone who pays** and a way to stop abuse (crypto mining is the usual one).

Rough cost of the machine for one 10-minute round on 2 CPUs and 4 GB, from the public price lists (checked December 2026; they change):

| Where | Price | One round |
|---|---|---|
| [Vercel Sandbox](https://vercel.com/docs/sandbox/pricing) | $0.128 per active CPU hour, $0.0212 per GB hour | about $0.02 to $0.06 |
| [E2B](https://e2b.dev/pricing) | about $0.05 per vCPU hour, $0.016 per GiB hour; Pro plan $150 a month | about $0.03 |
| [Modal](https://modal.com/pricing) | $0.142 per core hour, $0.024 per GiB hour | about $0.06 |
| [GitHub Actions](https://docs.github.com/en/billing/reference/actions-runner-pricing) | $0.006 per minute, Linux 2-core | about $0.06 |
| [GitHub Codespaces](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces) | $0.18 per hour, 2-core | about $0.03 |
| [Fly Machines](https://docs.fly.io/about/pricing) | about $33 a month for 1 performance CPU and 2 GB, billed by the second | about $0.01 |

The machine is the small part. The model is the large one: at [API prices](https://platform.claude.com/docs/en/about-claude/pricing) (per million tokens in and out: Haiku 5.5 $0.10 and $0.50, Sonnet 5.6 $2 and $10, Opus 5.6 $4 and $20) a round that the runner's own log puts at $0.40 to $1.30 costs 10 to 50 times the machine it runs on.
