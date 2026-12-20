# Agent World engineering handoff

Read [AGENTS.md](../../AGENTS.md) and the relevant Next.js 16 guides in `node_modules/next/dist/docs/` before changing the app. Run `npm ci` if the guides are missing. Next.js regenerates `AGENTS.md` during development.

Use the working branch `claude/nifty-planck-5un9jk`. Preserve other contributors' changes, push completed checkpoints and open a pull request only when the owner requests it.

## Getting started

Follow [Quick start](../../README.md#quick-start) for a demo or a new installation. The web process and the separate research worker share PostgreSQL. A running web server alone does not process the queue. Use a disposable database for demos and tests.

- `/` resolves to the login page or the office. Only active administrators can access the workspace. Administrators manage other accounts under `/admin/users`.
- `/admin` and `/admin/agents/world` show the office. `/admin/agents` contains the Super Agent conversation, hierarchy, provider state, memories and repository history.
- `/admin/tasks` manages assignments. `/admin/reports` holds versioned reports and decisions. `/admin/performance` shows outcomes and retirement simulations. `/admin/resources` shows worker and usage information.

## Code map

| Area | Entry points |
| --- | --- |
| Session and access | `src/proxy.ts`, `src/server/{session,dal,context}.ts`, `src/services/{users,admin}.ts` |
| Persistence | `src/db/{schema,client,migrate}.ts`, `drizzle/`, `src/test/db.ts` |
| Domain rules | `src/domain/agents/` contains protocol parsing, hierarchy, limits, XP, memory, failover, streaming, repository selection and research contracts. |
| Agent services | `src/services/agents/index.ts` builds runtime dependencies. `runtime.ts` coordinates turns. `store.ts` implements the persistence interface in `store-types.ts`. |
| Provider integrations | `src/services/agents/router.ts`, `providers/`, `fake.ts` and `research-demo.ts` |
| Office and daily reviews | `src/services/agents/{world,world-store,daily,daily-schedule}.ts`, `src/instrumentation.ts` |
| Research | `src/services/agents/assignments.ts` and `research-*.ts`, `scripts/research-worker.ts` |
| User interface | `src/app/admin/`, `src/app/actions/`, `src/app/api/admin/agents/`, `src/components/agents/` |
| Maintenance | `scripts/{agents-doctor,agents-compact,daily,weekly-trending}.ts` |

Keep domain logic independent of Next.js and PostgreSQL. Services that scripts and tests import must run outside the Next.js server. Get the actor from server context and authorize within the service. The proxy provides early routing. Recheck the signed session and current database account on protected requests.

## Runtime invariants

### Conversation and memory

- Only the Super Agent talks to the administrator. Delegation follows direct parent-child links. Check depth, available slots and team size before adding an agent. Chat has a shared budget of 12 calls per turn, including parallel children.
- `POST /api/admin/agents/chat` streams `agent_started`, `delegated`, `reply`, `done` and `error` events. Fall back to the server action only if no event arrived. Replaying a partially executed turn could duplicate effects.
- The chat router can use CLI or API transports and fail over between configured providers. The live research worker uses the dedicated ChatGPT-authenticated Codex adapter. Keep test providers explicit.
- Agents recall private facts, episodes and lessons. Compaction replaces eligible episodes atomically per agent and records provenance. Preserve facts, lessons, recent episodes and high-importance entries.
- Treat model output, retrieved memories and repository text as untrusted data. Keep prompts off command lines, preserve the CLI environment allowlist and avoid logging secrets, credentials, raw replies or briefs. Never read CLI login files.

### Background research

1. A queued assignment is the administrator's authorization to start. An assignment ID spans retries and revisions. An attempt ID identifies a worker claim. A task ID identifies an individual agent invocation. Keep these separate in messages, events and reports.
2. `research-queue.ts` serializes claims and usage reservations in short transactions. Maintain a single active attempt, renew its lease and reject stale owners. Avoid holding database locks while calling a provider or downloading a README.
3. Reserve before each provider execution. The six-call assignment limit includes failures and revisions. The 30-call allowance resets at midnight in `Asia/Tashkent`. Preserve completed stages across retries and pauses. Cancellation must block later calls and publication.
4. `research-sources.ts` stores immutable snapshots of pasted material and bounded public README downloads. The directed runtime lets specialists analyze sources without choosing new actions. Validate each cited source ID and exact quotation against the snapshot before publishing a report for review.
5. Preserve previous reports and review decisions. Only the administrator can approve a report or send revision feedback. Assignment conversations remain separate from ordinary chat history.

See [Autonomous research](../../README.md#autonomous-research) for operator instructions and recovery behavior.

### Office and retirement

`GET /api/admin/agents/world` returns a snapshot for the selected agent. Scope activity to active turn leases and keep historical task IDs stable. Confirmed corrections distribute lessons to active agents and future hires. Academy questions piggyback on ordinary model calls.

The daily review waits for active turns to finish. It archives an eligible specialist and transfers the active team to a successor in one transaction. Preserve historical references to the retired agent. Never hard-delete an agent during retirement. Exclude research tasks and their errors from the actual retirement decision. The research ranking on Performance is read-only. Exhausted budgets, provider failures and missed Academy questions do not count as confirmed errors.

### Repository adoption

`npm run agents:weekly` and **Run adoption now** share repository selection, README filtering and run history. The manual run uses a lock and cooldown. Store redacted outcomes in `adoption_runs`. Review README text without executing repository code. Keep the optional GitHub token out of public research imports.

## Checks before pushing

- Review changes to `src/db/schema.ts` alongside generated SQL and snapshots. Apply migrations to a fresh development database and test upgrades on a copy of an existing database. Preserve existing records and applied migration history.
- Run `npm run lint && npm run typecheck && npm test && npm run build`. The test role needs `CREATEDB` for isolated database clones.
- Follow [Verification](../../README.md#verification) for Playwright. Cover sign-in, administrator-only access, live delegation, corrections, queued research after browser close, citations and approval history.
- Use `npm run agents:doctor -- --no-call` to inspect chat provider configuration. Only a live run on a network-enabled host with a valid login verifies the Codex research path. Report live checks separately from demo tests.
