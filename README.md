# Ascent

**Agent World** is the administrator workspace. Open `/admin` to see the live office and coordinate specialist agents. The original study administration panel (overview, curriculum, question coverage and CSV import) now lives in its own repository, [javo1009/ascent-cfa-admin](https://github.com/javo1009/ascent-cfa-admin). Student and teacher areas remain available with their own logins.

Ascent is a study tracker for CFA® Level I candidates and the teachers who prepare them. Students track all 102 modules of the 2027 curriculum, their study hours and mock exams against a plan, and see at a glance whether they are ahead or behind. Teachers see how every student is pacing and send **homework as files**: upload a worksheet, students download it, complete it and upload their work, and the teacher marks it and sends feedback back.

CFA® and Chartered Financial Analyst® are trademarks of CFA Institute. Ascent is not affiliated with or endorsed by CFA Institute. The curriculum data is the public module list (topic and module titles, exam-weight ranges). The bundled practice questions are original. See [`docs/cfa-platform/TRACKER-CONCEPT.md`](docs/cfa-platform/TRACKER-CONCEPT.md) for the design and the study features.

## Features

**Students**
- Overview: hours this week vs target, chapters read, time to exam, study pace (ahead / on pace / behind), today's focus topic, the topic roadmap and next actions.
- All chapters: 102 modules with Read / Practice / Reviewed ticks, practice score and confidence rating, filters and search.
- Study hours (log + focus timer + streaks), mock exams (trend and deadlines), practice questions, backup export/import (compatible with the original sample dashboard).
- Study-smarter features: spaced-review queue, finish forecast, streaks, confidence calibration, exam-weighted coverage, focus timer, mock deadlines, weak-chapter practice.
- Homework: download the handout, upload completed files, answer questions, hand in, see marks and feedback files.

**Teachers**
- Classes with join codes; class exam date, plan start and weekly target.
- Class overview: KPIs, who needs attention (inactive, behind on hours or roadmap, missed homework, mock drop, low scores), sortable student table with CSV export, class progress by topic.
- Student view: the student's full tracker (read-only), alerts and homework history.
- Homework builder with file handouts, file-upload / written / multiple-choice items, due-date control; submissions queue, marking with per-item feedback and returned feedback files, CSV export.
- Question bank browser.

**Admins**
- Live office, Super Agent chat, specialist hierarchy, task review, shared lessons, academy and daily succession. Administrator accounts are managed separately at `/admin/users`.

## Quick start (local)

Requirements: Node.js 22, PostgreSQL 14+ (16 recommended).

1. **Postgres.** Create a role that can create databases (the test runner needs it) and a database:

   ```bash
   # with Docker
   docker run -d --name ascent-pg -p 5432:5432 -e POSTGRES_USER=ascent -e POSTGRES_PASSWORD=ascent -e POSTGRES_DB=ascent postgres:16

   # or with a local install
   createuser --createdb --pwprompt ascent   # password: ascent
   createdb -O ascent ascent
   ```

2. **Install and configure.**

   ```bash
   npm ci
   cp .env.example .env.local
   # set SESSION_SECRET to the output of: openssl rand -base64 32
   ```

3. **Create the schema and load data.**

   ```bash
   npm run db:migrate
   npm run db:seed              # 2027 curriculum (102 modules) + sample questions
   # or, for a local demo with accounts and activity:
   npm run db:seed -- --demo    # adds demo users (*@ascent.demo, shared password), a class and history
   ```

   The demo seed prints the shared password. Set `NEXT_PUBLIC_DEMO_MODE=1` in `.env.local` to show the demo logins on the sign-in page.

4. **Create your own admin** (skip if you only use the demo accounts):

   ```bash
   npm run user:create -- you@example.com "Your Name" admin   # prompts for a password
   ```

5. **Run it:** `npm run dev`, then open http://localhost:3000.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server. |
| `npm run build` / `npm start` | Production build and server. |
| `npm run lint` | ESLint. |
| `npm run typecheck` | Generates route types (`next typegen`) and runs `tsc`. |
| `npm test` | Vitest: unit tests plus integration tests against Postgres. |
| `npm run db:migrate` | Applies SQL migrations from `drizzle/`. Uses `DATABASE_URL_UNPOOLED` if set, else `DATABASE_URL`. |
| `npm run db:generate` | Generates a new migration after changing `src/db/schema.ts`. |
| `npm run db:seed [-- --demo]` | Loads the 2027 curriculum and sample questions; `--demo` adds demo accounts and activity. **Never use `--demo` on a production database.** |
| `npm run user:create -- <email> <name> <role>` | Creates a user. Password from `ASCENT_NEW_PASSWORD` or a hidden prompt; at least 10 characters. |

All scripts load `.env.local` when it exists.

## Curriculum and questions

The 2027 Level I curriculum (10 topics, 102 modules, exam-weight ranges, study-week allocation) ships in `src/db/seed/official-2027.json` and is loaded by the seed and by deploy setup. A database that still holds the v1 sample curriculum has it replaced.

## Homework files

Handouts, student uploads and feedback files are stored in Postgres (`bytea`): 4 MB per file, PDF / Word / Excel / PowerPoint / CSV / text / PNG / JPG (checked by content, not just extension), 5 per upload slot, 100 MB per user. Downloads go through `/api/files/<id>`, which checks who is asking and always serves an attachment.

## Architecture

- **Next.js 16 App Router, React 19, Tailwind 4, TypeScript.** Server Components render pages; mutations are Server Actions in `src/app/actions/*`.
- **Domain engines are pure** (`src/domain/*`): the tracker (roadmap, pace, review queue, forecast, calibration), alerts, backup format and the question CSV parser. No framework or database imports, fully unit-tested.
- **Services enforce authorization** (`src/services/*`): every function takes the authenticated `Actor` and checks role and ownership (a teacher sees only students in their own classes; admin functions refuse non-admins). They throw `ForbiddenError` / `NotFoundError` / `ValidationError`, which `runAction` turns into form messages.
- **Data access layer** (`src/server/dal.ts`, `context.ts`): reads the signed session cookie, then re-loads the user from the database on every request (disabled users lose access immediately). `src/proxy.ts` does only optimistic redirects from the cookie; it is not a security boundary.
- **Database:** Postgres via Drizzle ORM and the `postgres` driver (`src/db/*`), with `prepare: false` so pooled (PgBouncer-style) URLs work. Schema in `src/db/schema.ts`, SQL migrations in `drizzle/`. The curriculum is written atomically by `src/db/curriculum-writer.ts`.
- **Health check:** `GET /api/health` returns `{ ok, db, latencyMs }` after a `select 1` with a 3-second timeout; 503 when the database is unreachable. It reveals nothing else.
- **Agents** (`src/domain/agents/*`, `src/services/agents/*`): an admin-only Super Agent that delegates to sub-agents, with provider failover, XP/levels and persistent memory. See [Agents](#agents-super-agent-ecosystem).

## Agents (Super Agent ecosystem)

New to this part of the project, or continuing it in another tool? Start with [docs/agents/HANDOFF.md](docs/agents/HANDOFF.md).

Admins can chat with a **Super Agent** at `/admin/agents`. It plans the work and may delegate to specialist sub-agents, which it can also create itself.

- **Hierarchy.** One root (the Super Agent) with child agents in a tree. You talk only to the root; agents talk only to their direct parent or child, never to siblings. Delegation answers come back to the parent for one synthesis step.
- **Providers and failover.** Two providers, **Anthropic (Claude)** and **OpenAI (Codex)**. Each agent prefers one. If it hits a usage limit, is over a spend cap, is not logged in, overloaded or down, the router tries the next provider (order: `AGENTS_PROVIDER_ORDER`, default Claude then OpenAI). A provider that reports a usage limit is skipped for at least an hour and shown on the page as "Limit reached until ...".
- **XP, levels and slots.** Agents earn XP for finished tasks, successful delegations, surviving a failover, lessons and adopted repos. Levels (max 20) unlock more child slots, so a busy, useful agent can grow a bigger team, up to `AGENTS_MAX_TOTAL` agents overall.
- **Memory.** Agents store facts, episodes and lessons, and recall the most relevant ones (by importance, recency and keyword overlap) on each turn. Do not paste personal data about students or teachers into the chat; it is kept as memory. Run `npm run agents:compact` (or `-- --dry-run`) to compact old, low-importance episodes (`importance <= 3`) for agents over the memory threshold (default 20, keeping the newest 5 episodes) into fewer, denser memories in one DB transaction. High-importance memories (`>= 4`), facts and lessons are never compacted, an audit trail is recorded (`agent_memories.compacted_from` and `audit_log`), and memories stay untouched if the LLM fails.
- **Streaming chat.** The chat panel streams live progress from `POST /api/admin/agents/chat` as Server-Sent Events (`agent_started`, `delegated`, `reply`, `done`, `error`), reusing admin auth and keeping the per-turn limits (12 LLM calls, depth 3, wall-clock deadline). If streaming fails before any events arrive, it falls back automatically to the `sendToSuperAgent` Server Action.

### Agent World

Run `npm run db:migrate` before starting the upgraded app. Open `/admin` or `/admin/agents/world`. For a local demo, start with `AGENTS_FAKE_PROVIDER=1 npm run dev` and send `/spawn Analyst` in chat. The offline provider creates a specialist or reuses the existing one. It still obeys the usual team and turn limits.

- Select a desk or use **Inspect agent**. The office polls the authenticated activity feed every two seconds while visible. Live states come from running tasks. Short animations can finish after a task returns.
- Under **Tasks**, review an incorrect answer. Describe a general situation and the correct practice. Read the lesson and test preview before confirming. Never paste private data, secrets or raw conversations. The system shares only the approved lesson with each active agent and future hires. Invalid structured replies and attempts to delegate to an unknown child use built-in lessons.
- **Academy** asks one pending question during the next ordinary model request. A first pass is worth 5 XP. Missed questions return to the queue. Quiz misses, provider failures and exhausted call budgets do not count as confirmed task errors.
- At midnight in Asia/Tashkent the self-hosted Node server reviews the previous day. It catches up on startup and defers while turns are running. One active specialist with the most confirmed task errors retires. Ties use the highest error rate, then agent ID. The Super Agent stays. No eligible errors means no retirement. Corrections after a day closes still teach the team and leave the recorded decision intact.
- The successor starts with a new ID at level 1 and keeps the role, name, provider, reporting line, active team and shared lessons. Prior messages and private memories remain with the archived agent. Daily reviews link to the archive and successor.

To preview overdue days run `npm run agents:daily -- --dry-run`. To process them immediately run `npm run agents:daily`. Both commands use the project database. A persistent self-hosted server runs this automatically. To use an external scheduler instead, set `AGENTS_DAILY_ENABLED=0` and schedule the CLI at 19:00 UTC each day. Vercel skips the in-process timer and requires an external scheduler. Repeated execution is safe.

### Autonomous research

Run `npm run db:migrate` and start the web app. Start **one separate worker** in a second terminal on the local machine with the same `DATABASE_URL`. For live research, sign in using ChatGPT with `codex login` and run `AGENTS_FAKE_PROVIDER=0 npm run agents:worker`. Leave it running while the browser is closed. For a demo on a separate database run `AGENTS_FAKE_PROVIDER=1 npm run agents:worker`. Use `-- --once` to poll just once. Demo reports illustrate the workflow and do not evaluate the evidence.

1. In **Tasks**, create a brief with acceptance criteria and pasted text or a public GitHub `owner/repo`. Saving to backlog allows prioritization before work starts. Queueing authorizes the worker to send the brief, relevant memories, notes and sources to Codex. Exclude secrets and personal information. GitHub requests are public, bounded README downloads. They still require network access in demo mode.
2. **Office** shows the team at work. The Super Agent coordinates research, feasibility and evidence review, reusing available staff when slots are full. **Reports** shows findings, exact quotes, source snapshots and review history. Check whether each quote actually supports the claim. In **Tasks**, approve the report or request changes with feedback. Revisions reuse the existing report and sources.
3. **Resources** shows the worker heartbeat, provider mode, attempts and reported or estimated tokens. High priority goes first, then oldest. The first pass normally uses four calls and each revision uses one. Six calls per assignment include retries and failed calls. The shared allowance resets at midnight in Asia/Tashkent after 30 calls. A cancellation stops further calls and publication. A call already in flight can still count.
4. Missing login pauses the queue. After a rejected session, sign in again and restart the worker. On interruption, a replacement worker can reclaim unfinished work after the 45-second lease expires. Saved specialist replies are reused in the same provider mode. Reports and approval decisions remain in PostgreSQL. Failed assignments can be retried while calls remain.
5. **Performance** shows completion, timing, errors, Academy progress and simulated daily retirement for research. Corrections still teach shared lessons. Research errors never trigger an actual retirement. Existing daily chat reviews continue separately.

To check the browser-close flow, use a fresh demo database, the web server in demo mode and no continuous worker. Run `E2E_RESEARCH=1 AGENTS_FAKE_PROVIDER=1 npm run test:e2e -- e2e/research.spec.ts`. The test starts a single worker poll against that database.

### Setup: log in, no API keys

The app does not need API keys. It launches the vendors' own command-line tools, which keep their own login. Because those tools are installed and logged in on one computer, **the app must run on that computer** (your own PC or a server you control). It does not work on Vercel or other serverless hosting: there is no CLI and no login there. Run the app (`npm run build && npm start`, or `npm run dev`) as the same OS user that logs in below.

1. Install the CLIs on that machine. Check each vendor's current instructions, the npm packages below are the usual route:
   - OpenAI Codex: `npm install -g @openai/codex`
   - Claude Code: `npm install -g @anthropic-ai/claude-code`
2. Log in once as that OS user:
   - `codex login` (on a headless server: `codex login --device-auth`)
   - `claude login`
3. In `.env.local` set `AGENTS_USE_CLAUDE_CLI=1` to let the app use the Claude CLI. It is off by default, see "Limits and policy" below. The Codex CLI is used automatically as soon as `codex` is on the PATH.
4. Check it: `npm run agents:doctor`. For each provider it shows the transport (CLI login or API key), whether the CLI or key is present, the CLI version, and makes one tiny test call. The verdict is one of: ok, not installed (with the install command), needs login (with the exact command), usage limit until a time, or other error. It exits 0 when at least one provider is ok. `npm run agents:doctor -- --no-call` checks the setup without spending any usage. It needs no database.
5. Open `/admin/agents`. The "AI providers" card shows each provider's transport and state (Available, Needs login, Limit reached until ..., or Not installed or no key). The page asks each CLI for its login status (`claude auth status`, `codex login status`, cached for about 30 seconds), so "Needs login" shows before the first failed call, with the command to run.

Optional: API keys still work. If `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is set, that provider uses the HTTP API instead of the CLI (a key always wins). Mixing is fine, for example Codex by login and Claude by key.

### Weekly job

`npm run agents:weekly` finds the most-starred new GitHub repository (created in the last 7 days) that matches the selection policy and has not been adopted yet. The Research Scout agent reads its README, writes a summary and ideas for this project, and stores them as lessons in its memory. Every run (manual, cron, dry-run, or failed) is recorded in `adoption_runs`; the last 10 runs and a **Run adoption now** button (admin only, concurrency-locked with a 10-minute cooldown) appear on `/admin/agents`. Add `-- --dry-run` to print every candidate with its rejection reason and the chosen repo (no README fetch, no AI calls, no writes to `adopted_repos`). Set `GITHUB_TOKEN` (optional, public data only) to avoid GitHub API rate limits.

Schedule it on the same machine **and as the same OS user** that ran `claude login` / `codex login`, otherwise the CLIs are not logged in for the job. GitHub Actions cannot be used for this: a hosted runner has no CLI login. Run it from the project folder (it loads `.env.local`). Examples for Sundays at 09:00:

- cron (Linux/macOS), `crontab -e`:
  `0 9 * * 0 cd /path/to/project && npm run agents:weekly >> /tmp/agents-weekly.log 2>&1`
- Windows Task Scheduler: create a weekly task (Sunday, 09:00), "Run only when user is logged on" as your own user, program `cmd.exe`, arguments `/c cd /d C:\path\to\project && npm run agents:weekly`.
- systemd user timer (`~/.config/systemd/user/agents-weekly.service` and `.timer`):
  ```ini
  # agents-weekly.service
  [Service]
  Type=oneshot
  WorkingDirectory=/path/to/project
  ExecStart=/usr/bin/npm run agents:weekly

  # agents-weekly.timer
  [Timer]
  OnCalendar=Sun *-*-* 09:00:00
  Persistent=true
  [Install]
  WantedBy=timers.target
  ```
  Then `systemctl --user enable --now agents-weekly.timer`. Use a user unit (not a system unit) so it runs as the user who logged in. Under cron/systemd the `PATH` is short: if `npm`, `claude` or `codex` are not found, set `AGENTS_CLAUDE_BIN` / `AGENTS_CODEX_BIN` to the full path (and use the full path to `npm`).

### Configuration

All optional, see `.env.example`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AGENTS_USE_CLAUDE_CLI` | off | Set to `1` to allow the Claude CLI (opt-in, see policy below). |
| `AGENTS_CLAUDE_BIN`, `AGENTS_CODEX_BIN` | `claude`, `codex` | Path of the CLI binary if it is not on the PATH. |
| `AGENTS_CLI_TIMEOUT_MS` | 120000 | Per CLI call timeout; the process is killed after it. |
| `AGENTS_CLI_CONCURRENCY` | 2 | Max CLI processes at once (parallel child agents queue). |
| `AGENTS_CLI_MAX_OUTPUT_BYTES` | 1000000 | Max output read from one CLI call. |
| `AGENTS_CLAUDE_MODEL_STRONG` / `_FAST`, `AGENTS_CODEX_MODEL_STRONG` / `_FAST` | CLI default | Model per tier for the CLIs. Unset means the CLI's own default. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | none | Optional API keys; they take priority over the CLI for that provider. |
| `ANTHROPIC_MODEL_STRONG` / `_FAST`, `OPENAI_MODEL_STRONG` / `_FAST` | built-in guesses | Models for the API transport. The defaults are unverified: override them if a provider rejects one. |
| `AGENTS_PROVIDER_ORDER` | `anthropic,openai` | Failover order. |
| `AGENTS_MAX_TOTAL` | 25 | Max active agents. |
| `AGENTS_DEADLINE_MS` | 50000 (180000 with a CLI) | Wall-clock budget of one chat turn. CLI calls are slower, so the default is longer when a CLI is in use. |
| `AGENTS_DAILY_ENABLED` | on for self-hosted Node | Set to `0` to disable automatic startup and midnight review. The CLI remains available. |
| `AGENTS_FAKE_PROVIDER` | off | `1` replaces all real calls with deterministic fakes (tests, demos). |
| `GITHUB_TOKEN` | none | Weekly job only: raises the GitHub rate limit. |
| `AGENTS_ADOPT_MIN_STARS` | 25 | Minimum star count for adopting a trending repo. |
| `AGENTS_ADOPT_EXCLUDE_FORKS` | `true` | Exclude forks (also adds `fork:false` to the search query). |
| `AGENTS_ADOPT_EXCLUDE_ARCHIVED` | `true` | Exclude archived repos (also adds `archived:false` to the search query). |
| `AGENTS_ADOPT_REQUIRE_DESCRIPTION` | `true` | Skip repos without a non-empty description. |
| `AGENTS_ADOPT_EXCLUDE_LISTS` | `true` | Skip `awesome-*` and list/collection repositories. |
| `AGENTS_ADOPT_LANGUAGES` | unset (any) | Comma-separated allow-list of repository languages. |
| `AGENTS_ADOPT_DENY_TOPICS` | unset (none) | Comma-separated deny-list of repository topics. |
| `AGENTS_ADOPT_MIN_README_CHARS` | 0 | Optional minimum trimmed README length (checked after fetch). |
| `AGENTS_ADOPT_COOLDOWN_MS` / `_MINUTES` | 600000 (10 min) | Cooldown between manual/real adoption runs. |

### Limits and policy (read this)

- **Anthropic / Claude: unverified, opt-in.** As we understand Anthropic's terms, third-party applications are not allowed to offer "log in with Claude.ai" or to route requests through a user's Claude Pro/Max subscription credentials. This app does none of that: it only starts the official `claude` program that you installed and logged in yourself, on your own machine, and it never reads, copies or stores any token or credential file. But whether using a subscription login this way (non-interactive `claude -p` calls from an unattended script such as the weekly job) is permitted is **not verified**, and the rules can change. That is why the Claude CLI is off until you set `AGENTS_USE_CLAUDE_CLI=1`. Check Anthropic's current terms yourself, or use an `ANTHROPIC_API_KEY` instead, which is the clearly supported route. The Codex CLI lets you sign in with a ChatGPT account; whether unattended use on your plan is covered is likewise not verified here, so check OpenAI's current terms too.
- **Shared usage limits.** Calls through a CLI login use your subscription's usage allowance, shared with your normal use of Claude or ChatGPT (5-hour and weekly windows). Agent turns with sub-agents make several calls and can use it up fast. When a limit is hit, the provider is marked "Limit reached until ..." and the other provider takes over.
- **Slower.** A CLI call starts a process and takes noticeably longer than an API call (often several seconds to a minute), so a turn with delegation can take minutes. Hence the longer default deadline and the concurrency cap.
- **Safety.** Admin only. Every turn has hard limits (at most 12 model calls, depth 3, a deadline) and cuts itself short instead of looping. The CLIs are started with all tools disabled (Claude: no tools; Codex: read-only sandbox, never asks for approval), with no shell, in an empty temporary folder, with a scrubbed environment (only PATH, HOME and similar; `DATABASE_URL`, `SESSION_SECRET`, API keys and `GITHUB_TOKEN` are never passed to them), a size cap and a timeout. The prompt goes through stdin, not the command line. Model output is validated before it is acted on; child answers and fetched READMEs are untrusted data, passed inside delimited blocks the model is told never to obey, and nothing in them is executed or fetched. API keys and the GitHub token are never logged or shown in errors. Chat messages are audited by length only, not content.
- **Codex caveats.** Codex has no way to switch its shell tool off, so it relies on the read-only sandbox, no approvals, an empty environment for its shell commands and an empty temporary folder. A prompt-injected Codex could in theory still read files its OS user can read (for example its own login file) and repeat them in a reply, so only point the weekly job at repositories you are comfortable reading, and keep the machine's account dedicated to this app if you can. The flags used for Codex come from its documentation and were not run against a real `codex`.
- **Windows.** The app starts CLIs without a shell, which cannot run npm's `.cmd` shims. If `claude` or `codex` are installed through npm, point `AGENTS_CLAUDE_BIN` / `AGENTS_CODEX_BIN` at the real `.exe` (or run the app under WSL).
- **Headless servers.** Tokens made with `claude setup-token` (`CLAUDE_CODE_OAUTH_TOKEN`) are deliberately not passed on to the CLI. Log in once on the machine instead (`claude login`; for Codex on a server without a browser, `codex login --device-auth`).
- **How much was tested.** The Claude CLI adapter was called once for real in the development sandbox (it returned the expected JSON); the Codex adapter and the login/limit error wording of both CLIs are covered only by unit tests with a fake process spawner. Run `npm run agents:doctor` on your machine to confirm everything works with the CLI versions you installed.

## Testing

```bash
npm test                 # everything (unit + integration)
npm run test:e2e         # Playwright, against a running app with the demo seed (see playwright.config.ts)
npx vitest run src/domain   # pure unit tests only (no database needed)
```

Integration tests (`*.int.test.ts`) need Postgres. The global setup creates and migrates a template database (`ascent_test` by default, override with `DATABASE_URL_TEST`); each test file then clones its own private database from it and drops it afterwards, so files run in parallel without interfering and the dev database is never touched. The database user needs `CREATEDB`.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, tests against a Postgres 16 service and a production build on every push and pull request.

## Security notes

- Passwords are hashed with scrypt (`node:crypto`, per-user salt, constant-time compare). Unknown emails take about as long as wrong passwords.
- Sessions are HS256-signed JWTs in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production), valid 7 days. `SESSION_SECRET` must be at least 32 characters; the app refuses to sign sessions otherwise.
- Every Server Action and service re-checks authorization; ids from forms are never trusted alone.
- **No rate limiting yet.** Before going public, protect the login and registration actions, e.g. with a [Vercel Firewall](https://vercel.com/docs/vercel-firewall) rate-limit rule on `/login` and `/register`, or an Upstash Redis limiter inside the login action.
- **Demo accounts must never exist in production.** They share a published password. Run `db:seed -- --demo` only against a throwaway database, and leave `NEXT_PUBLIC_DEMO_MODE` unset in production.
- Administrator account changes are recorded in `audit_log`. Approved corrections record the reviewing administrator in `agent_errors`.

## Deploying

Import the repository in Vercel, connect a Neon Postgres database (Storage), set `SESSION_SECRET` (plus `ADMIN_EMAIL`/`ADMIN_PASSWORD` for the first admin) and deploy. The `vercel-build` script runs migrations and loads the 2027 curriculum automatically before `next build`; no local tools are needed. Step-by-step: [`docs/cfa-platform/DEPLOY.md`](docs/cfa-platform/DEPLOY.md).

## Known limitations

- Practice questions are a small original set. The legacy CSV import interface lives in the ascent-cfa-admin repository.
- Resetting a password does not sign out existing sessions (sessions are stateless 7-day tokens), and there is no self-service password change, password reset email or email verification.
- No rate limiting yet (see Security notes).
- Homework files live in the database; for larger files move storage to an object store (only `src/services/files.ts` touches the bytes).
- Upgrading from v1 drops the old plan / learning-objective tables; v1 progress is not carried over.
