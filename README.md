# Agent Backlog

[![CI](https://github.com/thejayer/agent-backlog/actions/workflows/ci.yml/badge.svg)](https://github.com/thejayer/agent-backlog/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/thejayer/agent-backlog)](LICENSE)

A small task board that your **coding agents claim work from**.

Most backlogs are written for humans. Agent Backlog stores each task as a
structured **work packet** that renders itself as a ready-to-use agent prompt,
and gives agents a tiny HTTP contract to **claim** a packet (with a lease, so two
agents never grab the same one) and **write status back** (branch, PR, tests,
files changed, blockers, next steps). A human console sits on top for triage,
review, and GitHub sync.

It runs out of the box with **zero cloud setup** — file-backed storage, one
command to start. Firestore is an optional backend when you want to deploy it.

![Agent Backlog console: backlog packets, selected packet workspace, and generated agent prompt](docs/screenshots/console-backlog.png)

The operator console above is the local file-backed app after `npm run dev` —
no cloud account required.

![Today view: next ready packet, attention inbox, and live agent runs](docs/screenshots/console-today.png)

> **Working name.** "Agent Backlog" and the `agent-backlog` package name are
> placeholders — rename freely. Internally the app/env vars use the `MANAGE_`
> prefix; that is just a name, not a dependency on anything external.

## Architecture

Four moving parts:

1. **Packets** — structured tasks (summary, outcome, acceptance, files, tests)
   that render as agent prompts (`GET /agent/{key}.md`).
2. **Lease claim** — `POST /api/agent/next/claim` hands a packet to one agent
   for `leaseMinutes`. A live lease returns `409`; expired leases reopen.
3. **Status writeback** — `POST /api/agent/tasks/{key}/status` records
   `needs_review` / `done` / `blocked` plus branch, PR, tests, and blockers.
4. **Storage** — JSON files under `manage/data/` by default. Set
   `MANAGE_STORAGE_BACKEND=firestore` when you want a hosted backend.

The rest of this README is the HTTP/CLI contract, auth model, and deploy path.

## Quickstart

```bash
npm install
npm run dev          # Vite dev server + API at http://127.0.0.1:5186
```

Open http://127.0.0.1:5186 and sign in with the local **operator** token
**`manage-local`**. Agents use a separate bearer token, **`manage-local-agent`**,
when those env vars are unset. You'll get a seeded demo backlog across a few
example repos.

To run the built app the way it ships in production:

```bash
npm run build        # bundles the UI into dist/manage
npm start            # serves UI + API from manage/server.mjs (PORT=4186)
```

Verify the core flow without a browser:

```bash
npm run smoke        # boots the server and exercises the agent endpoints
```

## How an agent uses it

```bash
export MANAGE_AUTH_TOKEN="manage-local-agent"   # the agent bearer token

# 1. Read the instructions and claim the next ready packet for a repo
curl -H "Authorization: Bearer $MANAGE_AUTH_TOKEN" \
  -X POST http://127.0.0.1:5186/api/agent/next/claim \
  -H 'Content-Type: application/json' \
  -d '{"repo":"web-app","agent":"Codex","leaseMinutes":90}'

# 2. Fetch a specific packet as a copy-paste prompt
curl -H "Authorization: Bearer $MANAGE_AUTH_TOKEN" \
  http://127.0.0.1:5186/agent/TASK-101.md

# 3. Write status back when a PR is open
curl -H "Authorization: Bearer $MANAGE_AUTH_TOKEN" \
  -X POST http://127.0.0.1:5186/api/agent/tasks/TASK-101/status \
  -H 'Content-Type: application/json' \
  -d '{"status":"needs_review","note":"Opened a PR","githubPrUrl":"https://github.com/your-org/web-app/pull/1"}'
```

There's also a lifecycle CLI that wraps these calls:

```bash
npm run agent -- doctor
npm run agent -- next-key
npm run agent -- create --title "Harden login rate limits" --repo web-app --ready
npm run agent -- claim-next --repo web-app
npm run agent -- progress TASK-101 --note "Implementation started"
npm run agent -- heartbeat TASK-101 --state running --step "Writing tests"
npm run agent -- extend TASK-101 --lease-minutes 60
npm run agent -- reclaim TASK-101
npm run agent -- release TASK-101
npm run agent -- review TASK-101 --branch codex/task-101-fix --pr https://github.com/your-org/web-app/pull/1
npm run agent -- closeout TASK-101 --repo your-org/web-app --pr 1   # verifies the merged PR via gh
```

## Core ideas

- **Work packet** — a task with the context an agent needs: summary, desired
  outcome, acceptance criteria, relevant files, test commands, and handoff
  fields. `GET /agent/{key}.md` renders it as a prompt; `GET /api/agent/tasks/{key}`
  returns the structured JSON plus the rendered prompt.
- **Lease-based claiming** — `POST /api/agent/next/claim` (or `/tasks/{key}/claim`)
  marks a packet claimed for `leaseMinutes`. A second claim on a live lease gets
  `409`. Expired leases become available again automatically.
- **Run health + recovery** — claimed and in-progress packets expose derived
  `agentRunHealth` (`healthy`, `expiring`, `stale`, `incomplete`, `failed`, or
  `idle`). Authenticated callers can `extend` the lease, `reclaim` a stuck run,
  or `release` it back to `ready_for_agent` without waiting the lease out.
- **Packet room** — each packet has a durable Room timeline
  (`lifecycle`, `human_note`, `heartbeat`, `github`) that survives the 20-event
  `agentEvents` cap. File storage appends `manage/data/packet-events.jsonl`;
  Firestore uses `MANAGE_FIRESTORE_PACKET_EVENT_COLLECTION` (default
  `${MANAGE_FIRESTORE_COLLECTION}_packet_events`). Agents may heartbeat and
  ingest allowlisted GitHub signals; operator notes require
  `workspace:update`. Heartbeats do not extend claims or leases.
- **Status writeback** — `POST /api/agent/tasks/{key}/status` records
  `needs_review` / `done` / `blocked` with branch, PR, tests run, files changed,
  blockers, and next steps, and appends to a per-packet event log.
- **Review completion gate** — marking a packet `done` requires delivery
  evidence: a reviewer-facing note, a linked PR that GitHub reports as merged,
  successful test results, and changed files. Operators can still complete
  without that evidence by recording an explicit override reason on the packet.
  Agent writebacks that claim `done` without verified evidence are rejected.
- **Readiness + priority ranking** — `next` hands out the highest-priority,
  most-complete `ready_for_agent` packet first.
- **Initiatives** — group packets into an outcome with owner, health, completion
  criteria, and optional generic bootstrap templates. Linked `TASK-*` packets
  roll up progress and a release timeline (completions, merged PRs, deployments).
- **GitHub sync (optional)** — incremental, freshness-aware cache of open
  PRs/issues/branches, merged PRs, and failed runs. Syncs skip already-fresh
  pages, stay inside a request budget, and surface stale vs fresh on Repos /
  system status. Auto-link packets and import issues; `{"mock":true}` works
  without a GitHub token.
- **Merged-PR reconciliation** — compare cached merged PRs with backlog and
  shipped packets, match by `TASK-*` key in the title or branch when possible,
  and open a follow-up draft when a merge has no matching packet.
- **Today attention inbox** — ranks packets that need a human now: incomplete
  review handoffs, aging reviews, stuck or stale agent runs, and unlinked
  merged PRs. Each item deep-links to Review, Agents, or Repos.
- **Shipped calendar** — a day calendar of completed packets (`completedAt`)
  and merged PRs from the GitHub cache (`mergedAt`). Packet rows deep-link
  back to the backlog.
- **URL-backed views** — destination, Backlog filters, search, and packet
  selection live in the query string, so a link or refresh restores the same
  console. Operators can also save named filter views (per GitHub principal,
  or a shared `token:operator` namespace for break-glass sessions).

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Liveness + storage kind (public) |
| GET | `/api/auth/session` | Current session (public) |
| GET | `/api/work-items` | List packets |
| POST | `/api/work-items` | Create a packet |
| PATCH | `/api/work-items/{key}` | Edit a packet |
| GET | `/api/initiatives` | List initiatives |
| POST | `/api/initiatives` | Create an initiative (outcomes, packet links, templates) |
| PATCH | `/api/initiatives/{id}` | Edit an initiative |
| GET/POST | `/api/saved-views` | List or create principal-scoped Backlog views |
| PATCH/DELETE | `/api/saved-views/{id}` | Rename, update, or delete a saved view |
| GET | `/api/agent/next?repo=&label=` | Peek at the next ready packet |
| GET | `/api/agent/next-key` | Next unused `TASK-*` key |
| POST | `/api/agent/next/claim` | Claim the next ready packet |
| POST | `/api/agent/tasks` | Create a packet (agent lifecycle) |
| POST | `/api/agent/tasks/{key}/claim` | Claim a specific packet |
| POST | `/api/agent/tasks/{key}/status` | Write status back |
| POST | `/api/agent/tasks/{key}/recovery` | Recover a run: `extend`, `reclaim`, or `release` (operator) |
| GET | `/agent/{key}.md` | Packet as a Markdown prompt |
| GET | `/agent/instructions.md` | Agent onboarding instructions |
| GET | `/api/agent/bootstrap` | Machine-readable endpoint + command map |
| POST | `/api/github/sync` | Incremental GitHub cache refresh (`{"mock":true}` for demo) |
| GET/POST | `/api/github/reconciliation` | Match cached merged PRs to packets, or create a follow-up |
| GET/POST | `/api/backups` | List / create state snapshots |

All routes except the public ones require a signed operator session cookie,
`Authorization: Bearer <MANAGE_AUTH_TOKEN>` for agent lifecycle routes, or
`Authorization: Bearer <MANAGE_VIEWER_TOKEN>` for read-only workspace GETs.

## Auth

Roles: **operator/admin** (full), **viewer** (`workspace:view`), **agent**
(`agent:read` + `agent:lifecycle`).

- **Agents** use `MANAGE_AUTH_TOKEN` as a bearer token for claim, status,
  bootstrap, next, next-key, and `POST /api/agent/tasks`. That token **cannot**
  create a browser session. During rotation, set `MANAGE_AUTH_TOKEN_PREVIOUS` to
  the old agent token, redeploy, move callers to the current token, watch for
  `Manage agent request authenticated with MANAGE_AUTH_TOKEN_PREVIOUS` in the
  logs, then unset previous and redeploy. Env is read at process start.
- **Viewers** (optional `MANAGE_VIEWER_TOKEN`) use a bearer token for
  `workspace:view` GETs (`/api/initiatives`, `/api/work-items`,
  `/api/github/sync`, `/api/github/reconciliation`). The viewer token must
  differ from the agent and operator tokens; a collision disables it (and
  refuses to start in production). It cannot mint a cookie, cannot complete
  packets, and cannot call agent or write routes.
- **Humans** sign in with GitHub OAuth (allowlisted logins via
  `MANAGE_ALLOWED_GITHUB_LOGINS`) and/or a separate operator / break-glass token
  (`MANAGE_OPERATOR_TOKEN`, local default `manage-local`). The two tokens must
  differ. GitHub sign-in is a redirect, not a form post.
- Cookie-authenticated writes require a same-origin `Origin` header or
  `x-csrf-protection: 1`.
- `POST /api/auth/login` is rate-limited per client IP (default 10 failures per
  15 minutes; `MANAGE_LOGIN_RATE_LIMIT_MAX`, `MANAGE_LOGIN_RATE_LIMIT_WINDOW_MS`).
  The limiter uses `req.socket.remoteAddress` and does not trust
  `X-Forwarded-For` unless `MANAGE_TRUST_PROXY=true`. When that opt-in is on,
  the key is the right-most address by default (the hop the trusted proxy
  appended; `MANAGE_TRUST_PROXY_HOPS` counts from the right). Overwriting
  proxies still work; appending proxies should keep the default of 1 hop.
  Behind a reverse proxy without the opt-in, all clients share the proxy's IP.
  Concurrent in-flight login POSTs from one key count toward the limit, so
  several legitimate sign-ins at the same moment can get a brief `429`.
- In production the server **refuses to start** if `MANAGE_AUTH_TOKEN` or
  `MANAGE_AUTH_SECRET` is missing, or if the operator, agent, or viewer tokens
  collide.

The production Node server (`npm start` / the container) sets
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: strict-origin-when-cross-origin`,
`Permissions-Policy: camera=(), microphone=(), geolocation=()`,
`Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Resource-Policy: same-origin`, and a strict
`Content-Security-Policy` on every response. HTTPS requests also get
`Strict-Transport-Security: max-age=31536000; includeSubDomains`
(plain HTTP, including local smoke tests, does not). `/api` and `/agent`
responses also get `Cache-Control: no-store` after the path is normalized
(query/fragment stripped, leading slashes collapsed, percent-decoding,
lowercased). `npm run dev` serves the API through Vite middleware, so those
headers apply only when `manage/server.mjs` handles the request.

## Storage

- **`file`** (default) — JSON under `manage/data/`, with automatic pre-write
  snapshots. No external services.
- **`firestore`** — set `MANAGE_STORAGE_BACKEND=firestore` and provide GCP
  credentials. Packets are stored as one document each, with a
  `work-items-counter` for the next `TASK-N` key. Writes carry a revision;
  a stale write returns `409`. Mutating agent/operator calls accept an
  `Idempotency-Key` header or `idempotencyKey` body field. Snapshots that
  exceed Firestore's 1 MB document limit are stored as chunks and restored
  as a single snapshot. `@google-cloud/firestore` installs as an optional
  dependency and is only loaded in this mode.

See [`.env.example`](.env.example) for the full configuration surface.

## Deploy

```bash
docker build -t agent-backlog .
docker run -p 8080:8080 \
  -e NODE_ENV=production \
  -e MANAGE_AUTH_TOKEN=... \
  -e MANAGE_AUTH_SECRET=... \
  -e MANAGE_OPERATOR_TOKEN=... \
  agent-backlog
```

The image builds the UI and serves UI + API from `manage/server.mjs` on `:8080`
as the unprivileged `node` user. Only the runtime import graph is copied into
the image (no tests, no `scripts/`).

## Tests

- `npm run smoke` — Node-only API smoke (no browser).
- `npm run test:unit` — Vitest unit tests for run health, recovery, navigation, and the CLI.
- `npm test` — Playwright UI + API suite (`npx playwright install chromium` first).
- `npm run test:a11y` — Playwright axe gate for shell, composers, and mobile settings.

## License

MIT — see [LICENSE](LICENSE).
