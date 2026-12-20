# Agent ecosystem: hand-off

Read this first if you are a new agent (Codex, Claude Code, anything else) or a new person picking this up.
Also read `AGENTS.md`: this repo uses Next.js 16, which differs from older versions, and its docs are in
`node_modules/next/dist/docs/` (run `npm ci` first).

Branch: `claude/nifty-planck-5un9jk`. No pull request has been opened; do not open one unless the owner asks.

## What was built

The administrator landing page at `/admin` is now Agent World. Its deep link is `/admin/agents/world`. The original tracker administration UI now lives in the separate repository `javo1009/ascent-cfa-admin`. Administrator accounts, the live office and the agent hierarchy are separate tabs. Student and teacher areas use their existing logins.

Apply migrations through 0009 before startup. See [Agent World in the README](../../README.md#agent-world) for the daily review schedule, shared lessons and offline delegation demo. The authenticated world endpoint uses per-turn leases and task events. A daily review archives an agent and transfers its active team in one transaction. Never hard-delete an agent to implement retirement.

- **Autonomous research** uses a separate local process, `npm run agents:worker`. See [worker setup and limits](../../README.md#autonomous-research). The queue is independent of browser sessions. Live jobs use a signed-in Codex CLI. Research errors only affect retirement simulations.
- **One Super Agent** is the only thing the admin talks to. It can spawn and delegate to sub-agents. Messages only travel
  parent to child and back; siblings never talk, and only the root talks to the user.
- **Providers: Claude and OpenAI**, reached through the vendors' own CLIs that the owner logged in to
  (`claude`, `codex`), so no API keys are needed. API keys still work if set, and win over the CLI.
  If a provider hits a usage limit, the router marks it exhausted for a while and the next provider answers
  (Claude, then OpenAI). DeepSeek was removed because it has no login-based access (migration 0004).
- **Gamification.** Every agent has XP and a level. A higher level gives more sub-agent slots (`slotsFor`), capped by
  depth 3 and 25 agents in total. The model only *requests* spawns; `canSpawn` decides.
- **Memory.** Every agent has its own persistent memory (fact, episode, lesson), recalled by importance, recency and
  keyword overlap. `npm run agents:compact` merges old, low-importance episodes (`importance <= 3`) for agents over
  the threshold into fewer, denser memories in one DB transaction while keeping high-importance memories (`>= 4`),
  facts, lessons, and the newest episodes intact.
- **Streaming chat.** `POST /api/admin/agents/chat` streams Server-Sent Events (`agent_started`, `delegated`,
  `reply`, `done`, `error`) to `/admin/agents` via an optional `onEvent` callback on `runTurn` / `chat`, keeping the
  per-turn limits (12 LLM calls, depth 3, wall-clock deadline) unchanged. `ChatPanel` falls back to the
  `sendToSuperAgent` server action if streaming fails before events arrive.
- **Weekly job & manual run (Adoption v2).** `npm run agents:weekly` (trigger `"cron"`) and the admin-only
  **Run adoption now** button on `/admin/agents` (trigger `"manual"`, advisory-locked with a 10-minute cooldown)
  find the most-starred GitHub repository created in the last 7 days matching `SelectionPolicy` (min stars,
  exclude forks/archived/disabled, require description, exclude awesome/list repos, optional language allow-list,
  topic deny-list, and min README length). Every run is recorded in `adoption_runs` (redacted errors, max 500 chars),
  and the last 10 runs are shown on `/admin/agents`. "Adopt" means study and remember only: nothing is forked,
  vendored or run.
- **Hard limits per turn.** At most 12 model calls, depth 3, a wall-clock deadline. A turn that hits a limit returns a
  partial answer instead of looping.

## Decisions (agreed with the owner) and why

| Decision | Reason |
| --- | --- |
| Separate module in this repo, admin only | Reuses auth, DB, CI; does not touch the CFA tracker code. |
| Web chat at `/admin/agents` | The owner wants one conversation with one agent. |
| Official CLIs, not API keys | The owner cannot provide API keys. We only launch the owner's own installed CLI and never read tokens. |
| Claude CLI is opt-in (`AGENTS_USE_CLAUDE_CLI=1`) | Anthropic's terms for subscription use through scripts are unverified (see README "Limits and policy"). |
| App and weekly job run on the owner's own machine | The CLIs need a persistent machine where the owner logged in. Vercel serverless and GitHub Actions cannot hold that login, so the Actions workflow was removed. |
| CLI children run with no tools, a scrubbed environment, an empty temp folder, prompt on stdin | Prompts contain untrusted text (fetched READMEs, child-agent output). A CLI with shell access would be a prompt-injection hole. |
| "Adopt" = study and store | Lowest risk (no licence or supply-chain exposure). |

## Code map

Layering follows the rest of the repo: pure logic in `domain`, database and orchestration in `services` (no
`server-only` import, so scripts and tests can use them), thin server actions, UI in components.

- `src/domain/agents/`: pure and unit-tested. `types.ts` (shared contract), `protocol.ts` (the JSON every agent answers
  with, `parseAgentReply`), `gamification.ts`, `failover.ts` (`classifyError`, cooldowns), `hierarchy.ts`, `memory.ts`
  (recall, `compactionCandidates`, `planAgentCompaction`, prompt/parser helpers), `stream.ts` (SSE event contract,
  formatter and incremental parser), `trending.ts` (GitHub query, `SelectionPolicy`, ranking with rejection reasons,
  README check, Zod env parsing).
- `src/services/agents/`
  - `index.ts`: the admin-only public API (`createRuntimeDeps`, `chat`, `compactMemories`, `runManualAdoption`, `getOverview`, `getAgentMemories`).
  - `runtime.ts`: one turn (recall, call model, spawn and delegate in parallel, synthesize, award XP, optional `onEvent` callback).
  - `compaction.ts`: atomic per-agent memory compaction through the failover router (`compacted_from` + `audit_log` trail).
  - `router.ts`: provider choice and failover. `store.ts` / `store-types.ts`: database access behind the `AgentStore` interface.
  - `adoption.ts`: the weekly adoption flow and `adoption_runs` recording. `fake.ts`: deterministic fake provider (`AGENTS_FAKE_PROVIDER=1`).
  - `providers/`: `claude-cli.ts`, `codex-cli.ts`, `cli-runner.ts` (safe process runner), `cli-common.ts` (error mapping,
    login state), `anthropic.ts` and `openai.ts` (API-key adapters), `index.ts` (`createProviders` picks the transport).
- `src/app/actions/agents.ts`, `src/app/api/admin/agents/chat/route.ts` (SSE route using `adminRouteContext`),
  `src/app/admin/agents/*`, `src/components/agents/*` (including `adoption-runs.tsx`): the page and streaming chat.
- `scripts/weekly-trending.ts`, `scripts/agents-compact.ts`, `scripts/agents-doctor.ts`: weekly job, memory compaction job, and setup check.
- Database: `src/db/schema.ts`; migrations `drizzle/0003_agents.sql` (tables), `drizzle/0004_remove_deepseek.sql`,
  `drizzle/0005`–`0008` (Agent World, turn scoping, history references, research) and `drizzle/0009_agents_compaction_adoption_runs.sql`
  (`agent_memories.compacted_from` and the `adoption_runs` table).
- Tests: `src/domain/agents/__tests__/`, `src/services/agents/__tests__/` (`memory-store.ts` is an in-memory `AgentStore`),
  `e2e/agents.spec.ts` (plus `e2e/fake-github-preload.mjs` for E2E-only GitHub mocking).

## Run and verify

```bash
npm ci
cp .env.example .env.local          # set DATABASE_URL and SESSION_SECRET
npm run db:migrate
npm run user:create                 # make an admin
npm run agents:doctor               # checks both providers (add -- --no-call to avoid spending usage)
npm run agents:compact -- --dry-run # preview memory compaction (no AI calls, no writes)
npm run dev                         # then sign in as admin and open /admin/agents
```

Checks (same as CI):

```bash
npm run lint && npm run typecheck && npm test && npm run build
```

Integration tests (`*.int.test.ts`) need Postgres and a user with `CREATEDB`:
`DATABASE_URL_TEST=postgres://USER:PASS@127.0.0.1:5432/ascent_test npm test`.

End-to-end (no keys, no network): start the app with `AGENTS_FAKE_PROVIDER=1` against a seeded database
(`npm run db:seed -- --demo`), then run `AGENTS_FAKE_PROVIDER=1 E2E_BASE_URL=http://localhost:3000 npx playwright test`.

Settings are documented in `.env.example` and README "Agents".

## Verified and not verified

Verified with real CLIs (in a cloud sandbox, 2026-12): a Super Agent turn through `claude` including spawning a
sub-agent, delegation and synthesis; the weekly adoption flow end to end through `claude`; the `codex exec` flags the
adapter uses are accepted by codex 0.179.0; codex's logged-out error text is recognised as "needs login";
`agents:doctor` verdicts; 570 unit and integration tests, lint, typecheck, build and 12 Playwright tests passed.

**Not verified yet:**

- A real completion through `codex` (the sandbox had no ChatGPT login). The JSON-lines parser is only unit-tested.
- The real wording of a usage-limit message from either CLI. The matching is based on plausible texts (`cli-common.ts`).
- The page in a browser in light mode, and the "Needs login" card.
- Reading READMEs of arbitrary third-party repos: the cloud sandbox blocks that (GitHub answers 403), but a normal machine does not.
- The Claude CLI on a real Pro/Max login for unattended use; see the policy note in the README.

## Next steps

1. Owner: install and log in (`claude login`, `codex login`, on a headless server `codex login --device-auth`), set
   `AGENTS_USE_CLAUDE_CLI=1` if desired, run `npm run agents:doctor`, schedule `npm run agents:weekly` (Sundays) as the
   same OS user. If `agents:doctor` rejects a Codex flag, fix `buildCodexArgs` in `providers/codex-cli.ts`.
2. `codex exec -c ...` is marked deprecated in codex 0.179; the adapter still uses `-c approval_policy=...` and
   `-c shell_environment_policy.inherit=...`. Watch for removal and move to dedicated flags or `config.toml`.
3. Optional ideas, ask the owner first: choosing the provider per task, a "run weekly adoption now" button, or a UI
   trigger for `agents:compact`.

## Gotchas

- Do not copy, read or log CLI login files or tokens. `scrubEnv` in `cli-runner.ts` removes secrets before a CLI starts;
  keep it that way.
- Codex cannot have its shell tool switched off; it relies on a read-only sandbox. Keep prompts free of anything you would
  not want echoed back.
- `AGENTS.md` is regenerated by `next dev`. Do not edit it by hand.
- Never commit `.env.local` or any key. No student or teacher personal data may go into agent prompts or memory.
- Do not rewrite migration `0003` (it may already be applied somewhere); add new migrations instead.
