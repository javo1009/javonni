# Agent World

Agent World is a private workspace for managing an AI team. Talk to the Super Agent, watch specialists work in the office, queue research and review the evidence behind a report. The web app and background worker share PostgreSQL, so research can continue after you close the browser.

## Windows 10/11 x64

1. Extract the entire ZIP to a short, writable path such as `C:\Users\you\AgentWorld`.
2. Double-click **Start Agent World.cmd**. The first launch needs internet access to download a checksum-verified portable Node.js and install dependencies, including PostgreSQL 16. Allow several minutes for setup.
3. Sign in at [the local office](http://127.0.0.1:3000/login) with `admin@ascent.demo` and `ascent-demo-2027`. This isolated demo uses scripted answers. Keep private information out of it.

Leave the terminal open while the web app and worker run. Press **Ctrl+C** there to stop them. Run the same file again to reopen your workspace. The database and private keys stay in `%LOCALAPPDATA%\AgentWorld` across updates. Keep that directory private. Use one launcher at a time. The web app and database listen only on this computer.

For live research, install the [Codex CLI](https://developers.openai.com/codex/windows/), sign in with ChatGPT using `codex login`, then open **Start Agent World Codex.cmd**. Set `AGENTS_CODEX_BIN` to the full path of the native `codex.exe` if detection fails. At first launch choose a local password for `admin@agentworld.local`. This workspace has its own database and uses your Codex allowance. Messages and queued research can send source material to Codex.

If Windows reports a missing runtime DLL or error `0xc0000135`, install the [Microsoft Visual C++ x64 Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe). If a port is busy, check for another copy using port 3000, 55435 (demo) or 55436 (Codex).

## Quick start

Use Node.js 22, npm and PostgreSQL 16. For an isolated local demo, start a disposable database with Docker or supply your own database URL.

```sh
docker run -d --name agent-world-pg -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=ascent -e POSTGRES_PASSWORD=ascent -e POSTGRES_DB=ascent postgres:16
npm ci
cp .env.example .env.local
openssl rand -base64 32
```

Set `SESSION_SECRET` in `.env.local` to the generated value. Check `DATABASE_URL` and set `AGENTS_FAKE_PROVIDER=1` for the demo. Then run the following in the project directory.

```sh
npm run db:migrate
npm run db:seed -- --demo
npm run dev
```

Start `npm run agents:worker` in a second terminal in the same directory. Open [the local sign-in page](http://localhost:3000/login). The demo administrator is `admin@ascent.demo` with password `ascent-demo-2027`. **Use this account only on a disposable database.** The demo provider returns scripted answers and makes no model calls. GitHub operations still need network access.

For your own installation, use a fresh database, skip the demo seed and create the first administrator with `npm run user:create -- you@example.com "Your Name" admin`. Enter the password at the prompt. Further administrators can be added under **Administrators**. There is no public registration.

## Workspace

| Page | What to do |
| --- | --- |
| **Office** `/admin` | Inspect a desk, follow live delegation and review completed answers. |
| **Tasks** `/admin/tasks` | Save a brief, prioritize work, queue or cancel tasks, retry failures and decide on reports. |
| **Reports** `/admin/reports` | Search findings and compare quotations with saved sources and previous decisions. |
| **Performance** `/admin/performance` | Check completion, duration, confirmed errors, Academy results and simulated retirement. |
| **Resources** `/admin/resources` | Check the worker heartbeat, remaining allowance and reported or estimated token counts. |
| **Agents** `/admin/agents` | Talk to the Super Agent, inspect the team, memories and provider state, and review GitHub runs. |
| **Administrators** `/admin/users` | Manage administrator accounts and access. |

The root URL sends signed-out visitors to `/login` and signed-in administrators to `/admin`. The office also has a deep link at `/admin/agents/world`.

### First delegation

In demo mode, send `/spawn Analyst` to the Super Agent. It creates or reuses a specialist and delegates a task. The office polls for activity while visible. Select the agent and open **Tasks** to review the answer after it finishes.

Only the Super Agent communicates directly with the administrator. Agents can delegate to their direct reports. A chat turn has a 12-call budget, a maximum depth of three and a deadline. Agents earn XP for completed work and can gain more reporting slots as they level up. The default team limit is 25 active agents.

### Autonomous research

1. Open **Tasks → New task**. Enter instructions, acceptance criteria and either pasted reference text or a public GitHub repository in `owner/repo` form. For a demo without GitHub access, paste a paragraph and ask for a finding supported by an exact quote.
2. **Save to backlog** keeps work on hold. **Queue task** authorizes the worker to use the brief, relevant memories and source material. Live jobs send this context to Codex. Keep secrets and personal information out of it.
3. Check **Resources** for a recent worker heartbeat. One assignment runs at a time, highest priority first, then oldest. The Super Agent coordinates research, technical feasibility and quality review. Existing specialists can fill roles when reporting slots are full.
4. Open **Reports** to compare the summary, findings, risks and recommendations with the references. Each finding must quote a saved source exactly. Check that the quote supports the claim before approving. Return to **Tasks** to approve or request a revision. Previous versions and feedback remain available.

The initial pass normally uses four provider calls and each revision one. The worker reserves each call before execution. Failures and retries count toward the lifetime limit of six calls per assignment and the shared limit of 30 calls per Tashkent day. At midnight in `Asia/Tashkent`, a new daily allowance becomes available. Cancellation prevents subsequent calls and report publication. An in-flight call can still count.

If the worker stops, restart it against the same database. A replacement can reclaim interrupted work after the 45-second lease expires. It reuses saved specialist responses in the same provider mode. For a single poll, run `npm run agents:worker -- --once`. Missing login pauses the queue. If Codex rejects a session, sign in again and restart the worker.

### Corrections and daily review

In an agent's **Tasks** panel, choose **Review answer**. Describe the situation and the correct practice, then review the proposed lesson and question before confirming. Active agents and future hires receive the lesson. The Academy includes a pending question in a subsequent model request. A first pass awards 5 XP. Missed questions return to the queue.

The self-hosted Node server reviews completed days on startup and at midnight in Tashkent, deferring while agents are busy. The active specialist with the most eligible confirmed errors retires. Ties are resolved by highest error rate and then agent ID. The Super Agent stays. If no specialist has eligible errors, nobody retires. A successor starts at level 1 and inherits the role, reporting line, active team and shared lessons. The archived agent retains its history and private memories.

**Research errors only affect the simulation** on Performance. Provider failures, exhausted budgets and missed Academy questions do not count as confirmed task errors. Corrections after a day closes still teach the team.

## Live providers

**Research** requires the Codex CLI with a ChatGPT login on the worker host. Run these commands as the OS user that will run the worker.

```sh
npm install -g @openai/codex
codex login
codex login status
AGENTS_FAKE_PROVIDER=0 npm run agents:worker
```

On a headless host, use `codex login --device-auth`. Stop any demo worker before starting live work. The research worker never falls back to API keys or other providers.

**Chat, memory compaction and repository adoption** share a provider router. Remove `AGENTS_FAKE_PROVIDER=1` from the web app's environment and restart it for live chat. The router can use the logged-in Codex CLI automatically. To opt in to Claude CLI, install `@anthropic-ai/claude-code`, run `claude login` and set `AGENTS_USE_CLAUDE_CLI=1`. A configured `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` takes precedence over the same vendor's CLI. Unavailable providers can fail over to the next configured provider.

Run `npm run agents:doctor -- --no-call` to check provider configuration without a model call. Omit `-- --no-call` to test live completions, which consume usage. The doctor checks the chat providers. Check **Resources** separately for worker availability. See [the environment template](.env.example) for model overrides, timeouts, limits and GitHub filters.

### Limits and policy

- Check the current provider terms for unattended CLI use on your plan. CLI requests consume the account's allowance. Chat and scheduled jobs can make multiple requests.
- Keep CLI logins on a dedicated host account. The runner uses a temporary working directory, a restricted environment, stdin prompts, timeouts and output caps. Research requests a read-only sandbox and rejects responses containing tool activity. Keep untrusted source material away from credentials and sensitive files.
- Use `AGENTS_CODEX_BIN` or `AGENTS_CLAUDE_BIN` when the executable is unavailable on the service's PATH. On Windows, point to a real executable or use WSL. The runner does not invoke shell shims.

## Operations

| Command | Purpose |
| --- | --- |
| `npm run db:generate` | Generate a migration after a schema change. Inspect the SQL before applying it. |
| `npm run db:migrate` | Apply pending migrations. Uses `DATABASE_URL_UNPOOLED` when available. |
| `npm run agents:daily -- --dry-run` | Preview overdue reviews. Omit the flag to process them. |
| `npm run agents:compact -- --dry-run` | Preview eligible memories without writes or model calls. |
| `npm run agents:weekly -- --dry-run` | Search GitHub and record a preview of candidate selection. |
| `npm run build && npm start` | Build and serve the production web app. |

**Memory.** Agents recall facts, episodes and lessons by relevance, importance and recency. `npm run agents:compact` combines older, low-importance episodes per agent and records the change in the audit log. It preserves facts, lessons, high-importance entries and the newest episodes. Adjust the selection with `-- --threshold=20 --keep=5`.

**Repository adoption.** Schedule `npm run agents:weekly` from the project directory under the OS account that owns the CLI login. The job looks for an eligible, previously unseen GitHub repository created in the last seven days. The Research Scout reviews its README and records useful lessons without running repository code. The **Agents** page lists recent runs and offers **Run adoption now**, with a default ten-minute cooldown. A dry run still contacts GitHub and writes run history.

**Daily scheduling.** For an external scheduler, set `AGENTS_DAILY_ENABLED=0` and run `npm run agents:daily` at 19:00 UTC each day. The self-hosted scheduler catches up after downtime. Vercel skips the in-process timer.

### Deployment and security

- Use a unique `SESSION_SECRET` of at least 32 characters and HTTPS. Sessions last seven days. Changing the secret invalidates all sessions. Disabling an account blocks access on its next request. Add login rate limiting before exposing the app to the internet.
- Keep `.env.local` and provider credentials out of source control. Never enable demo credentials in production.
- Use a dedicated PostgreSQL database for a new installation. Back up existing deployments before running migrations. The app and worker must use the same database. Check `/api/health` for database connectivity.
- On Vercel, configure PostgreSQL and the session secret in the project's environment variables. The `vercel-build` script runs database setup before building. Optional `ADMIN_EMAIL`, `ADMIN_NAME` and `ADMIN_PASSWORD` provision a first administrator. Remove the bootstrap password afterward. Keep preview and production databases separate.
- Run the research worker on a persistent host. Serverless web deployments need a separate worker and daily scheduler. For CLI-backed web chat, run the web server where the logged-in CLI is installed.

## Verification

CI runs the following checks with PostgreSQL. Vitest creates and migrates a template database and clones isolated databases for integration tests. The test role needs `CREATEDB`. Export `DATABASE_URL_TEST` in the test shell to override the local default.

```sh
npm run lint && npm run typecheck && npm test && npm run build
```

For browser tests, use a fresh, migrated demo database, seed the demo administrator and stop the continuous worker. Install Chromium with `npx playwright install chromium` or set `PW_CHROMIUM_PATH`. Run the following in separate terminals with the same database settings.

```sh
# Terminal 1
AGENTS_FAKE_PROVIDER=1 NODE_OPTIONS="--import ./e2e/fake-github-preload.mjs" npm run dev

# Terminal 2
AGENTS_FAKE_PROVIDER=1 E2E_FAKE_GITHUB=1 E2E_RESEARCH=1 npm run test:e2e
```

The GitHub preload intercepts requests for the adoption test. The research test queues a brief, closes the page, runs one worker poll, reopens the report and approves it. Set `E2E_BASE_URL` if the server is elsewhere. See [the engineering handoff](docs/agents/HANDOFF.md) for the code map and invariants.
