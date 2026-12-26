# Krikbuzz Live

Real-time cricket match centre with AI. No npm packages: only Node.js.

## 1. Run it (VS Code)
1. Install Node.js (latest LTS; 22.13 is the minimum) from https://nodejs.org, then check with `node -v`.
2. Unzip, then in VS Code: File > Open Folder > `krikbuzz-live`.
3. Terminal > New Terminal:
   - Windows PowerShell: `copy .env.example .env`
   - macOS / Linux: `cp .env.example .env`
4. Edit `.env`: set `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` and (for AI) `LLM_API_KEY`.
5. `npm start` and open http://localhost:3000. (F5 also works, for debugging. `npm run dev` restarts on save.)
6. `npm test` runs the unit and contract tests. `npm run load` checks 50 live clients (server must be running).

There is nothing to `npm install`. An "ExperimentalWarning: SQLite" message is harmless.

## 2. AI setup
Create a key at https://console.groq.com and put it in `LLM_API_KEY`. Restart. The startup line shows the model.
Any OpenAI-compatible API works: change `LLM_BASE_URL` and `LLM_MODEL`
(Gemini base URL: https://generativelanguage.googleapis.com/v1beta/openai, OpenRouter: https://openrouter.ai/api/v1).

| Feature | With a key | Without a key or when over quota |
|---|---|---|
| Commentary | written by the model | fixed template lines (NOT AI) |
| Moderation | word list + model | word list only |
| Ask | offline natural-language intent matching, then optional model fallback | offline natural-language intent matching |
| Innings summary | model text + computed highlights | headline + computed highlights |

**Quota warning.** One ball every 2.5 s is 24 calls a minute, about 34,000 a day. Free plans are far smaller,
so many lines will be templates. Check your limits in the provider console. Before a demo or evaluation,
use a paid tier if you need AI commentary on every ball. `LLM_ONLY_WHEN_WATCHED=true` saves quota.
`LLM 429` in the terminal means you hit the limit; `LLM 404` usually means the model name was retired.

## 3. How it works
    simulator / admin -> match.bowl() [1 transaction: ball + state + prediction scores]
                      -> WebSocket fan-out (immediately) -> commentary (later, separate message)

| File | Job | Change it when |
|---|---|---|
| src/server.js | HTTP routes, simulator timer | adding an endpoint |
| src/engine.js | cricket rules, teams, scoring points | changing rules or squads |
| src/match.js | balls, predictions, leaderboard | changing prediction logic |
| src/ws.js | WebSocket, replay | realtime problems |
| src/bus.js | Redis pub/sub between instances | scaling |
| src/ai.js, src/llm.js | commentary, moderation, summary, model calls | AI behaviour |
| src/ask.js, src/stats.js | "Ask the match" natural-language understanding and grounded answers | adding supported cricket question intents |
| src/auth.js, src/db.js | passwords, tokens, tables | accounts or data |
| public/ | web app (PWA) | the UI |

### Design choices (for the walkthrough)
- **Missed balls:** every ball has an increasing `seq`. The client reconnects with `?since=<lastSeq>`. The server
  reads all later balls from the database and adds the client to the room in the same synchronous step, so
  replay always comes before live balls, with no gaps or duplicates.
- **No invented stats:** the model never writes numbers in answers. It only picks a question type; code computes the
  answer from stored balls. Commentary and summaries containing a number not in the facts are discarded.
  This checks numbers only, so a line could still describe a shot that was not recorded.
- **What breaks first at 100,000 fans:** one Node process cannot hold them all (file descriptors, CPU and bandwidth
  for fan-out). Chat is next: every message goes to every fan. Then SQLite, which is one file on one machine.
  Fix: many WebSocket servers behind a load balancer, Postgres for data, Redis (or NATS) for fan-out, chat rooms
  split into shards, one dedicated simulator process.

### Contract choices (the statement does not specify these)
- `over` in predictions is 1-based: the first over is 1. Only the next unstarted over is open (in innings 1,
  also innings 2 over 1). A locked or repeated prediction returns 409.
- An over cut short by the end of an innings is still scored on the runs made.
- Chat rate limit returns 429; blocked messages return 422.
- `POST .../simulate` body: `{"balls":6,"outcome":"four"}` (both optional).
- `since` omitted on the WebSocket means live balls only; `since=0` replays everything.
- "Ask" covers the current game only. Ties in the top score list every name.
- Simplified rules: no free hits, run-outs, byes or super over.

## 4. Two instances (bonus G1)
Start Redis (`docker run -p 6379:6379 redis`), set `REDIS_URL=redis://localhost:6379`, then in two terminals
(PowerShell: `$env:PORT=3001; $env:SIMULATOR="off"; npm start`):

    npm start
    PORT=3001 SIMULATOR=off npm start

Both must use the same database file, so this works on **one machine only**. Separate machines need Postgres.

## 5. Put it online (the test needs a live link)
1. Push the folder to a GitHub repository (`.env` is ignored; never upload it).
2. On a host that runs Docker and supports WebSockets (for example Render: New > Web Service > your repo),
   deploy using the included Dockerfile.
3. Add environment variables: `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `LLM_API_KEY`.
4. Check `https://<your-app>/api/health`, then `npm run load -- https://<your-app> 50`.

Render's free plan sleeps after 15 idle minutes (about a minute to wake) and erases local files on every restart,
so users and leaderboard reset. For evaluation use a paid instance with a persistent disk mounted at `/app/data`,
or keep the free one awake and accept resets.

## 6. Maintain and fix
Routine: run `npm test` before every commit; commit small changes (`git add -A && git commit -m "..."`);
update Node LTS; rotate keys if leaked; back up `data/` with the server stopped. The database keeps every ball
and grows continuously; delete `data/` to reset everything (this also deletes users).

To fix a bug: read the first error in the terminal (or browser F12 > Console / Network), reproduce it, find the
file in the table above, add a test that fails, fix, run `npm test`.

| Problem | Fix |
|---|---|
| `node` is not recognised | install Node, restart VS Code |
| `EADDRINUSE` | port taken: stop the other terminal (Ctrl+C) or set `PORT=3001` |
| `No such module: node:sqlite` | Node is too old: `node -v`, update |
| `JWT_SECRET must be set` | add it to the host's environment variables |
| Logged out after restart | `JWT_SECRET` is empty, so it changes each start |
| Admin gets 401/403 | set both admin variables, restart, log in again |
| Page stuck "Reconnecting" | server stopped, or the host/proxy blocks WebSockets |
| Old UI after editing | hard refresh (Ctrl+Shift+R) or unregister the service worker in F12 > Application |
| Template commentary only | check key, model, and `LLM 429/404` messages |
| Score looks frozen | check the terminal for `simulator:` errors; is `SIMULATOR=off`? |

## 7. Not included
Push notifications for wickets. Voice "Ask" needs a browser with speech recognition (e.g. Chrome).
