# Development status

Deadline: Sun 27 Dec 2026, 11:59 PM IST. Target: submit on the night of 26 Dec.

## Architecture

| Part | What it is |
|---|---|
| `apps/web` | The browser app: React, Vite, Tailwind, zustand. The canvas shows the shared document |
| `apps/server` | The API (Express) and the live connection (WebSocket) in one process |
| `apps/worker` | A separate process that works on the AI jobs. Where only one process can run, the API does it (`AI_IN_API`) |
| `packages/ai` | The AI features: what they ask Gemini, how answers are checked and laid out, and the job runner |
| `packages/board` | The shared document (Yjs, pinned to 13.6.33), undo, and the live messages. Used by web and server |
| `packages/db` | Database schema, migrations and client (Prisma, PostgreSQL) |

How an edit travels: the canvas writes it to the browser's Yjs document → the browser sends it to the board's room on the
server → the server checks the role and the edit, and saves it, in one transaction → it goes to everyone else, and the
author gets `saved`. Cursors, selections and drags take a separate path and are never saved.

## Run it locally (Windows)

`mirro.cmd` runs a command with the project's own Node 24 from `.tools/`; the system Node is not used.

    .\mirro npm run db:start     # after each reboot
    .\mirro npm run dev          # web 5173, API 4000, worker 4100
    .\mirro npm run db:stop

The first `db:start` after a crash or a hard reboot can take about a minute while PostgreSQL recovers. Let it finish.

On another machine: Node 22.22+ and PostgreSQL. Create a development and a test database, copy `.env.example` to `.env`
and fill it in, then `npm install`, `npm run db:generate`, `npm run db:deploy`, `npm run dev`.
`db:start` and `db:stop` are only for this computer's own database in `.pgdata/`.

### Environment variables (`.env`, never committed)

| Name | Needed by | Meaning |
|---|---|---|
| `DATABASE_URL` | API, worker, migrations | The PostgreSQL database |
| `TEST_DATABASE_URL` | tests | A separate database. The tests write to it and don't clean up |
| `JWT_SECRET` | API | Signs sign-in tokens; at least 32 characters. Changing it signs everyone out |
| `WEB_ORIGIN` | API | Web addresses that may call the API, separated by commas. Default: the address Render gives the app, otherwise `http://localhost:5173` |
| `WEB_DIR` | API | Folder of the built website, from `apps/server`. Empty: the API serves no website |
| `PORT`, `WORKER_PORT` | API, worker | Default 4000 and 4100 |
| `ENABLE_EVAL_API` | API | `true` turns on the contest's test endpoints. Anything else leaves them off |
| `EVAL_RATE_LIMIT` | API | Test boards one address may create in 15 minutes. Default 300, also when empty |
| `TRUST_PROXY` | API | How many of the host's own proxies stand in front of the API (0 to 9). Default 0: `X-Forwarded-For` is ignored |
| `GEMINI_API_KEY` | API, worker | Secret. Google Gemini's key. Empty: the AI features are off and everything else works |
| `GEMINI_MODEL` | API, worker | Default `gemini-3.5-flash-lite`. There is no other model to fall back to |
| `AI_IN_API` | API | `true` lets the API work on the AI jobs itself, for hosting without the worker. Leave it off where the worker runs |
| `AI_USER_HOURLY_LIMIT`, `AI_DAILY_LIMIT` | API | AI requests per person and hour (15), and for everyone in 24 hours (300) |
| `AI_REQUESTS_PER_MINUTE`, `AI_TIMEOUT_SECONDS`, `AI_MAX_OUTPUT_TOKENS` | API, worker | Default 10, 60 and 6000. Further jobs wait their turn |
| `AI_MAX_INPUT_CHARS` | API | The most text one AI request may contain. Default 30000 |
| `VITE_API_URL` | web build | The API's address. Empty in development, where Vite passes requests on |
| `PG_BIN` | `db:start`, `db:stop` | PostgreSQL's program folder, if it isn't `C:/Program Files/PostgreSQL/18/bin` |

### Hosting (live since 25 Dec at https://mirro-studio.onrender.com)

- **Render** (`render.yaml`): one free app in Singapore serves the website, the API and the live connection from one address.
  Each deployment also runs new migrations, while the old version still runs, so they must suit both. A push doesn't
  deploy: start each deployment on Render. The worker isn't deployed, because the free plan has room for
  one app. For the AI features the live app has `AI_IN_API=true` and `GEMINI_API_KEY`.
- **Neon**: PostgreSQL in Singapore; the migrations are applied. On Render, `DATABASE_URL` is Neon's direct address (without
  `-pooler`), because migrations need it.
- **Live data is kept away from development.** `.env` has the local database, and Neon's settings are only in `.env.neon`,
  which nothing reads by itself. Neither is committed. If `.env` ever points elsewhere, for example after `neon env pull`,
  then `dev`, `db:migrate`, the server tests and `bench` refuse to start (`scripts/local-db.mjs`). `db:deploy` and
  `npm start` don't check, because they are also meant for the live database. They use whatever `DATABASE_URL` says.
- Render's health check asks for a file, not `/api/health`, so that Neon can sleep.
- **`TRUST_PROXY` is 3**, measured on the live app. With 1 and 2, one visitor was counted under changing addresses. With 4, an
  invented `X-Forwarded-For` got around the limit. With 3 the count was steady and couldn't be fooled. Measure again if
  Render or a domain of our own changes the way to the app.
- **The free app sleeps** after 15 minutes without a visitor or live connection. The next visitor may wait up to a minute or see a 502 once.
  Since `90510ca` the server visits its own public address (`RENDER_EXTERNAL_URL`) every 5 minutes, so that it stays awake.

### Database migrations

| Migration | Adds |
|---|---|
| `20261222000000_init` | All tables, including those that later phases will use |
| `20261222010000_token_version` | Lets a password change end other sign-ins |
| `20261223000000_board_sessions` | `BoardSession`: which user each editing session belongs to |
| `20261225000000_ai_usage` | `AiUsage`: accepted AI requests, for the limits |
| `20261226000000_version_history` | Columns for `BoardVersion`, which was empty until now. It only adds. Applied to the local test database and, on 25 Dec, to the live one. Also applied to the local development database on 26 Dec |

`npm run db:deploy` applies them to `DATABASE_URL`. The test database needs them too:

    $env:DATABASE_URL = "<the value of TEST_DATABASE_URL>"; .\mirro npm run db:deploy; Remove-Item Env:DATABASE_URL

The tables for comments, mentions and notifications have existed since the first migration, so that feature needs no new one.

### Tests and checks

    .\mirro npm test                                   # everything; needs the test database
    .\mirro npm test -w @mirro/board                   # shared document and undo; no database
    .\mirro npm test -w @mirro/server                  # API and live server
    .\mirro npm test -w @mirro/ai                      # AI answers, layout and the Gemini client; no database, no quota
    .\mirro npm test -w @mirro/web                     # canvas; its live tests start a real server
    .\mirro npm test -w @mirro/web -- six-users        # six people on one board
    .\mirro npm run bench -w @mirro/server             # speed with 100, 2,000 and 10,000 objects; about a minute
    .\mirro npm run typecheck                          # all six packages
    .\mirro npm run build                              # the web app, into apps/web/dist

## Phases

- [x] 1. Foundation: monorepo, database schema and first migration, API/worker/web shells, health checks
- [x] 2. Auth, workspaces, boards, roles, share links
- [x] 3. Canvas
- [x] 4. Realtime collaboration: live editing, cursors, selections and drags of others, roles enforced on the server, shared undo and delete rules, import of old browser copies
- [ ] 5. Snapshots (done, see below), version history (done, live since 25 Dec, `8c2bbb1`), offline storage, permanent removal of deleted objects
- [x] 6. Comments, mentions, notifications: live since 26 Dec (`414f7f6`)
- [x] 7. AI facilitator: live since 25 Dec (`57ba3a5`)
- [x] Bonus: voice notes and AI critique: live since 26 Dec (`90510ca`)
- [ ] 8. Wider tests, 2,000-object performance (opening live: median 1.71 s, not guaranteed; panning is still slow; the evaluation API is done, see below)
- [ ] 9. Docs, final regression, walkthrough practice
- [x] 10. Deployment: live on Render Free and Neon Free since 25 Dec. Later phases still have to be deployed

### Phase 4 and phase 5: what works and what doesn't yet

| Works now | Planned (rest of phase 5) |
|---|---|
| Every edit is saved in PostgreSQL before it counts as saved. Snapshots keep the saved edits from piling up | |
| Editing goes on during a lost connection. Unsent edits survive closing the tab | Opening a board without a connection |
| Deleted objects disappear for everyone and stay away | Removing their content from the database for good |
| Undo and redo of your own edits until you reload | |
| Version history: seeing and restoring earlier states of a board | |
| A refused edit is explained and its text can be copied | Dropping only the refused edit and keeping the others |

## Verified on 22 Dec

- Migration applied to the dev and test databases
- Type checks pass in all four packages; web production build succeeds
- 5 API tests pass (health, database down, CORS, JSON errors, config errors)
- Web, API and worker run together; the page shows the live database status

## Verified on 22 Dec, phase 2

- 45 server tests pass (auth, tokens, profile, workspaces, boards, board roles, share links)
- Browser checks in Edge pass with two users: 24 steps across auth, workspaces and boards.
  These scripts were run from a temporary folder and are not part of the project yet.

## Verified on 23 Dec, phase 3 (after the review fixes)

- 45 server tests and 48 web tests pass. The web tests cover changes and undo, gestures, geometry,
  read-only use, saving, two tabs and damaged data.
- Type checks pass in all four packages; web production build succeeds
- 36 browser checks in Edge pass: 20 for the canvas (desktop, phone size, viewer) and 16 for the review fixes,
  roles, sign-in and board navigation. They were run from a temporary folder and are not part of the project yet.
- 2,000 objects, development build, headless Edge: on screen in about 2.5 s; panning runs at about 59 fps
  at 100% zoom, but only about 11 fps when zoomed out so that all of them show. Phase 8 must improve both.
- 200 undo steps on a 2,000-object board use about 0.1 MB (20 MB before the fixes).

## Verified on 24 Dec, phase 4

- 186 server tests, 123 web tests and 76 board tests pass. The live tests use the real server and database.
- **Six people on one board** (`apps/web/test/six-users.test.ts`): random edits, undo, redo, drags, deletions and lost connections
  at the same time; a deletion against five delayed edits; attempts to act for someone else; cursors, selections and drags;
  roles changed in the middle of the work; a server restart; six imports at once. After each, everyone, a newcomer and the
  database have the same board. The random test was also run with 12 more starting numbers.
- **Imports:** repeated, simultaneous, interrupted, invalid and with the database failing. Shared objects stay untouched.
- Type checks pass in all five packages; web production build succeeds.
- 45 browser checks in headless Edge pass, run one after another: 20 canvas, 11 live editing, 6 presence, 8 import. Two of them use
  six windows. The scripts are not in the repo.
- Measured earlier in phase 4, not repeated at the end: 2,000 objects appear in 1.1 to 2.1 s in the production build (2.7 to
  4.6 s in development). Panning runs at about 61 fps at 100% zoom, but only about 7 fps with all of them on screen.
  Phase 8 must improve this. Another person's drag on such a board leaves the speed at 100% zoom unchanged (57 to 58 fps).
  A drag message took about 30 ms from browser to browser on one computer, and at most 0.2 s.
- Not tested: real phones (including the on-screen keyboard), Firefox and Safari, and six people on six computers.

Found and fixed by this final round:

- **Undo could leave an object without its colour or position** when two people had changed the same field at the same moment.
  The server then refused the edit, and that person's unsaved work was dropped. Undo now keeps the value if the older one
  can't be put back.
- **Signing up could fail with an error on a very busy server,** because it waited only 2 seconds for a free database
  connection. It now waits up to 10.

## Verified on 24 Dec, evaluation API and frames

- 288 server tests, 140 web tests and 77 board tests pass; type checks pass in all five packages; the web build succeeds.
- Twelve different people editing one board while 360 requests come in: nothing is lost, and everyone, a newcomer, the
  API and the database have the same board.
- 51 browser checks in headless Edge pass: the 45 from phase 4 and 6 for frames and the API, one of them with six windows
  and 120 requests at once.
- Speed: see "Speed" below.

## Verified on 25 Dec, snapshots and creation speed

- 312 server tests (24 of them for snapshots), 140 web tests and 78 board tests pass; type checks pass in all five
  packages; the web build succeeds.
- The same 51 browser checks in headless Edge pass.
- A real server was killed 6 times under 50 parallel requests: none of 2,315 confirmed creations was lost.

## Verified on 25 Dec, preparation for Render

- 337 server tests, 140 web tests and 78 board tests pass; type checks pass in all five packages; the web build succeeds.
  `render.yaml` is valid by Render's own schema.
- The 51 browser checks in headless Edge pass against the app as Render starts it, with everything on one address.
- With two real server processes on one database, as during a deployment, nothing was refused or lost. Stopping a server
  under constant requests took about 0.2 seconds, three times, and lost nothing it had confirmed.
- One creation takes about 5 ms longer than before, because each save first looks for edits of another server. Many at once
  take as long as before.

## Verified on 25 Dec, live on Render and Neon

Commit `c10c3d0` on Render Free (0.1 CPU, 512 MB) with Neon Free, both in Singapore, tested over the internet from one
computer in India.

- The first deployment failed because `DATABASE_URL` wasn't set. After that, all six succeeded, each in about a minute.
  The migrations were already applied.
- Website, health check with database, sign-up, signing in again, creating a board, drawing a frame and reloading work in Edge
  without errors. The board was still there after five redeployments.
- Six connections editing one board (360 edits, twice): nothing refused, and all six and the server had the same objects.
  An edit reached someone else in about 0.2 seconds, at worst 0.4.
- Three connections edited during a redeployment, with the old and new server overlapping: none of 441 edits was lost or
  refused, and everyone was connected again within 5.2 seconds.
- Evaluation API: a session gives all five values; viewers and commenters can only read (`403`), another board answers `404`,
  a missing or wrong token `401`. 100 creations at once all succeeded, in 4.8 and 5.0 seconds.
- Memory: at most 234 MB of 512 MB during these tests. The CPU came to 0.083 of 0.1, so that is the tighter limit.
- **Not tested live:** visitors from different networks being counted separately, more than six people, boards with thousands
  of objects, and what happens after the app has slept. That a stopping server finishes its work follows only from no
  edits being lost; the logs don't show it.

## Verified on 25 Dec, AI features (locally, with scripted answers instead of Gemini)

- Automated tests: server 351, web 145, shared document 82, AI 30. Type checks in all six packages and the production build pass.
- In Edge: 51 earlier checks and 5 for the AI features: grouping, two diagrams, the summary, and what viewers, commenters and phones see.
- The real Gemini SDK, against a pretend Google on this computer: one request per job, also after errors 429, 403 and 500 and after a
  too long answer, and the key only in the request's header.
- Arrow labels, fixed after the real test below: "No" was drawn on the arrow in the other direction. A label now goes on the outer
  side of its own arrow, clear of other arrows and shapes where there is room. Gemini's recorded answer is drawn correctly.
- Not deployed.

## Verified on 25 Dec, AI features with the real Gemini (locally)

One run on a new local board with 12 made-up notes about an online plant shop. Model `gemini-3.5-flash-lite`. Exactly 3 requests, one per
feature; no errors and no retries.

| Feature | Result | Gemini's answer | Until shown on screen | Tokens in / out |
|---|---|---|---|---|
| Group notes | 3 sensible groups, 11 notes moved, 1 unrelated note left out | 6.2 s | 7.7 s | 302 / 66 |
| Text to diagram | 7 shapes, 7 arrows, 2 labels: a correct order process in seven steps, with the loop after a failed payment | 4.6 s | 5.3 s | 259 / 459 |
| Board summary | The one decision and all 3 action items, without invented owners or deadlines | 1.2 s | 1.6 s | 338 / 210 |

For each feature, in Edge: the board didn't change before the proposal was applied; a second person then saw the change live; one added
object could be typed in and dragged like any other; Ctrl+Z and "Undo this AI change" each restored the board exactly. The key was not in
the browser's traffic, page or storage that were checked, nor in the server's log.

**What this doesn't show:** each feature ran once, on a small and tidy board. Large or messy boards, other languages, many people asking
at once, and how much the answers vary from run to run are untested with the real Gemini.

## Live on 25 Dec, AI features

- `57ba3a5` is live on Render, with all migrations up to `ai_usage` applied on Neon. Existing boards were the same before and after.
- One request per feature with the real Gemini: grouping 2.8 s, diagram 3.2 s, summary 1.4 s. Applying, editing and undoing worked.
  The summary **missed one of the action items**, one that had no owner ("Someone should test the reset email").

## Live on 25 Dec, version history

`8c2bbb18e94a0a65cff9f94b1538bc47e30e1844` went live on Render with version history, and `20261226000000_version_history` was applied on Neon. The newer commit below includes it.

- Existing data: every earlier row of every table was unchanged after the deployment, and all 8 boards had identical objects.
- Checked on the live site in headless Edge, on new test boards: saving, preview, restore with three people, going back, offline edits during a
  restore, "Put back", "Copy text", undo and redo after a restore, all roles, deleting, a lost answer, phone size, and an automatic version when
  the last person leaves. A tab that was open during the deployment went on working.
- Not checked live: the message for boards above the 3,000-object limit, the 10-minute automatic versions, Firefox, Safari and real phones.

| Measured on Render | 500 objects | 2,000 objects |
|---|---|---|
| List of versions (median) | 0.13 s | 0.16 s |
| Preview | 0.13 to 0.15 s | 0.26 to 0.38 s |
| Save a version | 1.3 s | 2.0 s |
| Restore that changes every object: answer | 1.2 to 1.5 s | 2.2 to 2.8 s |
| The same, until four people have it | 1.6 to 1.7 s | 3.0 to 3.8 s |
| Open the board in a new browser, before the faster opening below | 2.2 to 3.3 s | 3.1 to 5.3 s (median 3.7 s, return visit 3.2 s) |

Highest memory seen: 171 of 512 MB. No errors in the log.

## Live on 25 Dec, opening boards faster

`5dc318d4497c665cd270515e9517400af22c5f3b` went live on Render (`dep-dcnb6o6c6qcc73crfuj0`). It needed no migration.

**Cause:** profile, board details, live connection, loading and sending ran one after another. Now they overlap, and a large board is sent
compressed (584 → 138 KB for 2,000 notes). How it works: ARCHITECTURE.md, "Opening a board".

**Measured on Render:** median of 7 visits until the board is painted and usable, with the same boards before and after the deployment, in
headless Edge on one computer in India, with the server awake.

| Objects | First visit, before → after | Return visit, before → after |
|---|---|---|
| 1 | 1.73 → 1.36 s | 1.15 → 0.85 s |
| 500 | 2.60 → 1.44 s | 1.52 → 0.93 s |
| 2,000 | 2.77 → **1.71 s** | 2.23 → **1.44 s** |

**This is not a guarantee of less than 2 s.** With 2,000 objects, one of the seven first visits took 3.05 s; the others took 1.6 to 1.9 s.

Also checked live after the deployment:

- Website, health check, sign-up, signing in again, creating a board, drawing and reloading. The header doesn't move when the profile arrives.
- Two browsers: cursors, selections, drag previews, typing, undo, redo and deleting.
- Six live connections, signed in as two test accounts, made 360 edits to one board: all were saved, none was refused, and all six ended
  with the same objects. An edit reached someone else in 0.2 s (median), at worst 0.3 s.
- Version history and restore: all 9 checks passed, among them restoring with three people, offline edits, roles, phone size and automatic versions.
- Existing data: no earlier row of any table was changed or removed, and all 23 earlier boards had identical objects. No errors in the log.
- Not checked live: Firefox, Safari, real phones, and opening a board right after the server has slept.

**Local simulation before the deployment:** median of 7 runs until the board is painted and usable. Delays as measured on the live site, server limited to
about half a core.

| Objects | First visit, before → after | Return visit, before → after |
|---|---|---|
| 1 | 1.98 → 1.27 s | 1.37 → 0.95 s |
| 500 | 2.75 → 1.78 s | 2.04 → 1.39 s |
| 2,000 | 3.90 → **2.62 s** | 3.49 → **2.25 s** |

The live site turned out faster than this simulation.

Local checks before the deployment:

- Tests: server 392, web 167, shared document 94, AI 30, all passed. 14 of them are new (`opening.test.ts`). Type checks and build pass.
- In headless Edge, on the final version: all 63 earlier checks, 7 new ones for opening a board, and one that the page doesn't move when the
  user's name appears in the header. The last one was added because the header first grew by 6 pixels at that moment.
- In an earlier full server run, two tests exceeded their 20 s limit ("keeps what it confirmed when the server process is killed", "repeated many
  times, keeps two snapshots"). They passed in two later full runs, but took 17 to 19 s in one of them, against 3 to 6 s in a run of just
  their two files. In a comparison the code of `8c2bbb1` also hit this limit once, in another test. So this comes from a busy computer, and it can happen again.

## Live on 26 Dec, comments, mentions and notifications

`414f7f6a87e4e4aecd44669c7a00587fb8036288` went live on Render on 26 Dec (`dep-dcnbqh4s728c73drdfig`). It needed no migration.

- On the live site, with new test accounts and boards, 18 checks passed: 12 of the API (all roles, outsiders, signed out, objects of other boards,
  mentions of outsiders, the same comment three times at once, reading one and all, lost access, a lowered role) and the 6 browser checks
  below, among them two people live and phone size.
- 13 checks of earlier features passed too: live editing, undo, header, saving and restoring a version, older test boards.
- Existing data: no earlier row of any table was changed or removed, and all 41 earlier boards had identical objects. No errors in the log.
- **Found there and fixed afterwards:** letters typed right after choosing a name from the `@` list could land in the wrong place ("odayt" for
  "today"). The cursor was put back only at the next screen refresh. Now it is put back before the next key can arrive. In a browser check that
  types as fast as possible, the old version failed 14 of 20 times and the fixed one never. That check is not part of this repository,
  because the tests here run without a browser.

## Live on 26 Dec, new look, voice notes and critique

`90510cae2a9af9874cfabf8f7d55b33db188253d` went live on Render on 26 Dec (`dep-dcnnu53tqb8s73dlmcsg`). It needed no migration.

- **New:** sign-in page, dashboard with sidebar, settings page, showing a password, a link from a board to the dashboard. A sign-in ends after
  24 hours (evaluation tokens: 7 days). The page asks the server before it signs out, so a wrong clock does no harm.
- **Fixed:** while a password was being changed, a request with the old token could sign the same tab out.
- **Before the deployment:** all 747 automated tests (server 419, web 194, shared document 94, AI 40) and 99 browser checks passed.
- **Live, with new test accounts:** 9 checks of the new parts and 13 of 14 of sign-up, roles and sharing passed. The other is the known
  delay: the page of a removed person closes late, although the server refuses them at once.
- **A test corrected:** "never joins with someone else's sign-in" took the token away only after cutting the network. A new attempt could begin just
  before, rightly with the person's own token. The order is now the other way round; it passed 300 times in a row.
- **Staying awake:** after more than 20 minutes without visitors the site answered in 1.1 s and had not restarted.
- **Afterwards on the same day:** `c5dfaf8` lets someone without a workspace create a board. `e9297a5` adds the demo without an account,
  a dashboard that refreshes itself, a better "not found" page and a button that selects all notes.
- **The critique worked live with the real Gemini** (3.2 s), after a first request had failed because Google was overloaded.

## Final review on 26 Dec (locally)

- **Contest endpoints**, called on the live site from a plain program: all fields, types, roles and wrong requests as described in the brief.
  300 objects created with 30 requests at once, none lost.
- **Live:** six browsers (one offline for a while) and 40 API requests wrote at once, and all 70 objects arrived once in every browser. Offline edits
  during a restore and restoring a version worked too.
- **Added:** replies in threads, with notifications. No migration.
- **Fixed:** the AI button was hidden while the comments were open. Shadows of notes made panning slow when zoomed out: 18 → 45 to 60 frames per
  second with 2,000 visible objects in Chrome.
- All 759 automated tests passed (server 430, web 195, shared document 94, AI 40), and 139 browser checks.

## Remaining features, built on 26 Dec (locally, no migration)

- **Templates** (`templates.ts`) for a retrospective and a user journey, and **export** as PNG, SVG and PDF (`exportBoard.ts`), without new packages.
- **Arrows** follow the shapes they touch (`arrows.ts`). Nothing is stored about it, so arrows from the AI and the API do so too.
- **Edits of a closed tab** (`unsent.ts`): each tab stores what isn't confirmed under a key of its own in `localStorage`. The next tab of the same
  user on that board sends it. Yjs makes sending twice harmless. If a restore came in between, or the person may no longer edit, they are told what is affected.
- **Comments** can be edited, deleted and resolved.
- **A removed member's page ends at once:** the server now says `closing` before it closes the connection, because the host's proxy can hold back the end.
- The contest's endpoints can be called from web pages on other addresses. All others still can't.
- `effect` and `mysql2`, which only Prisma's command-line tools use, are raised to versions without known problems. `npm audit --omit=dev` finds nothing.
- A GitHub workflow runs all checks after a push. It hasn't run yet.
- **Found by the browser check and fixed:** the website's security policy blocked the picture that the export is made from.
- All 785 automated tests (server 435, web 216, shared document 94, AI 40) and 148 browser checks passed.

### Gap register

| Priority | Gap | Decision |
|---|---|---|
| P2 | A board with 2,000 objects opens in about 2 s, not always less. Live on 26 Dec: median 1.88 s, but 2.45 s right after heavy use, with two visits above 7 s. The code's own steps take as long as on 25 Dec; the free server's 0.1 CPU is the limit | Documented with the numbers |
| P2 | One live process; Redis bonus not built | Not planned on the free plan |
| P3 | Firefox, Safari and real phones untested | Documented |

## Voice notes (`apps/web/src/canvas/voice.ts`, `VoicePanel.tsx`): live since 26 Dec

- One of the contest's optional bonus features ("voice stickies"). Browser only: no server, database or package change.
- **On the device only:** `processLocally` is always set. Where the browser can't do that, there is no recording, because browsers would
  otherwise send it to their maker. Chrome 159 offers English, Hindi, Spanish, French and German this way; Edge 159 offers none.
- `createVoice` turns speech into text and doesn't know the board. Each event replaces the text of the recording, so repeats add nothing.
  Closing the panel switches the microphone off, removes the listeners and keeps the text until the board is left.
- `addNotes` puts the checked text on the board with the store's `edit`, like any other edit: shared through Yjs, one undo step.
- **Tests:** 14 new (`voice.test.ts`) with a stand-in for the browser's recognition; one of them with two people and a real server.
- **In real browsers, locally:** Edge with the stand-in (record, correct, create, live for others, undo and redo, keys, blocked microphone,
  phone size) and Edge as it is (explained as unsupported, typing works). In Chrome the English download took about 70 seconds, and
  recording started and stopped with the real engine.
- **Real speech:** tried by hand in Chrome with a real microphone, and the words arrived on the sticky note. The accuracy was not measured.

## AI critique (`packages/ai/src/tasks.ts`, `apps/web/src/canvas/AiPanel.tsx`): live since 26 Dec

- The second optional bonus feature. The job type existed in the database since the first migration, so there is **no new migration**.
- Runs through the same jobs, limits, model and key as the other AI features: one request, no retries. It reads the text on the board in
  reading order up to `AI_MAX_INPUT_CHARS`, without names of people.
- The result has no plan, so there is nothing that could be applied to the board. Links to notes that don't exist are dropped, and so are
  contradictions and overlaps that name fewer than two notes.
- Nothing is ticked at first. Approved points go through `POST /boards/:id/comments` one by one, so the server checks the role each time.
  The ID of such a comment is made from job and point, and the database holds each ID once. So a point is stored once, even if two
  people approve it at the same moment: the second gets a 409, and the panel shows the point as added.
- Closing the panel doesn't stop a request that has been sent.
- **Tests:** 10 in `packages/ai`, 3 in the server, 2 in the web app, and 6 checks in Edge with a scripted AI: approve, two people at once, untick, reload,
  close early, empty board, malformed answer, failing AI, viewer, half-failed posting, phone size.
- **Regression with both bonus features:** 746 automated tests passed (server 418, web 194, shared document 94, AI 40), types and build OK,
  and 99 browser checks in Edge on a local server: sign-up and roles, comments, history, live editing, frames, AI, import and more.
- **A rare test failure, fixed:** `six-users.test.ts` (round 1) failed once. Its script could try to delete a note that its maker had just
  taken away with undo. That does nothing, and the maker's redo then rightly brings the note back. It was a mistake in the test, not in
  the app: in 24 rounds all 88 real deletions held. The script now counts only real deletions, and a new test checks this very sequence.
- **Three server tests that depended on timing, corrected on 26 Dec** (no change in the app). Two in `snapshots.test.ts`: one looked for exactly two
  snapshots although there are three until the oldest is removed; the other let "the second transaction" fail, but the server may also be
  saving snapshots of earlier tests' boards, so these tests now have their own server. One in `live-saving.test.ts` waited 20 s for a second
  server on a random port; it now takes a free port and waits up to 45 s. Why it didn't start that time isn't known. Afterwards the
  complete server suite passed twice (418 each).
- **AI browser checks:** one of five timed out once. The cause was Mirro's own limit of 10 AI requests per minute, which the checks together reached.
- **Real Gemini:** one request from a script with made-up notes, good answer after 3.6 s. Not tried on larger boards.
  The one live request on 26 Dec failed with Google's 503 (overloaded). The panel explained it and the board stayed as it was.

## Verified on 26 Dec, comments, mentions and notifications (locally, before the deployment)

- Automated tests: server 415, web 177, shared document 94, AI 30, all passed. 33 of them are new (`comments.test.ts` in server and web). Type
  checks and build pass. No earlier test was changed; the test helper for live connections learned the new message.
- Server: all four roles, outsiders, a lost role and lost access, also while the comment is being saved; unknown and deleted objects and those
  of another board; mentions of people without access; the same comment one after the other and six times at once; whose notifications are
  whose, reading them, and hiding them after access is lost; live messages, and an older tab that must not get them.
- To test "all or nothing", PostgreSQL itself refused to save one mention, and one notification. Nothing was left behind.
- In headless Edge, 6 new checks: a commenter and an editor on one board (select, `@`, live arrival, bell, opening, read); a viewer; a deleted
  object and undo; notifications from the dashboard; a lost answer and a lowered role; comments and history taking turns; two people at
  phone size (375 × 700, simulated touch). 52 earlier checks for live editing, presence, opening, history, frames, AI and import passed again.
- Not tested: Firefox, Safari, real phones, and boards with thousands of comments.

## Verified on 25 Dec, version history (locally, before the deployment)

On a temporary PostgreSQL. Neither the live database nor `.pgdata` was used.

- Automated tests: server 384, web 160, shared document 94, AI 30. Type checks in all six packages and the production build pass.
- In headless Edge: the 56 earlier checks and 7 new ones: save, preview, restore and going back with three people; offline edits during a
  restore; a lost answer and trying again; what each role sees; phone size; replaced changes
  (two restores, reload, putting back, undo, dismissing); a board that is too large.
- Failures are caused in PostgreSQL itself, once for each table that a restore writes to. The board and all versions stayed exactly as they
  were, and the same request worked afterwards.
- Five safety rules were each switched off on purpose. The tests failed every time.
- The migration ran on a copy of the old schema with rows in it. They were identical afterwards.

| Objects | Save a version | Preview (server) | Restore, until others have it | Longest pause of the server | Size of a version |
|---|---|---|---|---|---|
| 2,000 | 0.05 to 0.4 s | 0.02 to 0.04 s | 0.22 to 0.32 s | 0.15 s | 63 KB |
| 10,000 | 0.17 to 0.7 s | 0.06 to 0.08 s | 0.9 to 1.3 s | 0.5 s | 315 KB |

Measured before the fixes below, without a CPU limit. Half of the objects were changed and half deleted before each restore.

**With a tenth of a CPU core, like Render Free,** after the fixes, simulated on this computer with a local database. The live numbers are
above:

| Objects | Restore | Slowest other request meanwhile | Highest memory (Render Free has 512 MB) |
|---|---|---|---|
| 500 | 1.7 to 1.8 s | 1.1 s | 156 MB |
| 2,000 | 3.0 to 8.5 s | 2.9 s | 251 MB |
| 2,990 | 6.6 to 11.4 s | 3.4 s | 274 MB (331 MB with long texts) |
| 4,000 | refused now. 8.5 to 10.9 s before the limit was set | 2.3 s | 336 MB |
| 6,000 | refused in 0.1 s | | 338 MB |
| 10,000 | refused in 0.1 s | | 367 MB |

Nobody was disconnected in any of these. An ordinary edit of 5,000 objects at once took longer than the 10 s a transaction may last on such a
CPU, and everyone had to reconnect. That was so before version history and is not fixed.

### Fixed after the independent review

- **Reports of replaced changes were lost** by a second restore or by leaving the page. Now each restore adds one, stored in the browser.
- **Large restores** ran into the time limit, were tried twice, and disconnected everyone. See "A restore is prepared first" below.
- **Replaced moves and colours** could not be recovered. Now every field can be put back.
- **Tabs from before this version** could write restored text twice with undo. Now they are stopped and have to load the board again. Checked with
  the real browser code of `57ba3a5`.

Known and not fixed: 40 automatic versions may cover only about 80 minutes when people come and go often. An object whose creation was undone can
come back through a late edit. Someone's own offline undo of a deletion counts after a restore, without a notice. Two servers may both save an
automatic version during a deployment.

## Version history (`apps/server/src/live/versions.ts`, `packages/board/src/restore.ts`)

- **A version** is the visible objects at one moment, compressed and behind a checksum. It is separate from `BoardSnapshot`, which the server
  needs to load a board. A damaged version is refused and harms nothing else.
- **When:** every 10 minutes while a board changes, when the last person leaves (if the latest is older than 2 minutes), by hand, and before
  each restore. Never if nothing changed. There is no schedule: if the server stops too early, the version is made when the board is next opened.
- **How many** per board: 40 automatic, 10 from before restores (the oldest go first), 20 by hand (never deleted by themselves).
- **A restore is one new edit** in turn with all others. In one transaction the server checks the role again, saves the board as it was as a
  version, and saves the edit. Then everyone gets it. To take a restore back, restore the version from before it.
- **A restore is prepared first,** in small steps before the transaction, so that the server can answer others in between. It is tried once. If it
  fails, the server loads the board again from the database, and nobody is disconnected. During a deployment it is refused (409) if the
  other server saved something at the same moment.
- **At most 3,000 objects** (`RESTORE_LIMIT`), counting the board and the version together. More is refused before anything happens, and the preview
  says so. With more, a small server could take over 15 s, after which browsers give up waiting for their edits to be saved and reconnect.
- **Only the server's restore may take away deletion marks of others.** A browser that tries is still refused (4410). IDs stay the same, so there are
  no copies.
- **Repeating is safe:** the browser chooses the ID of a version or restore, and the same ID a second time does nothing.
- **Undo starts afresh** in every tab after a restore. Otherwise undoing an old text deletion would write the restored words twice.
- **Edits that didn't know of the restore** (offline, or on their way) are merged with it:
  - New objects stay. A late deletion wins. Edits of an object that the restore removed don't bring it back.
  - If both changed the same field, Yjs picks one of the two values by chance, the same for everybody.
  - Restored text goes in as a whole, so words typed meanwhile come before or after it, never inside it.
  - If something of theirs was replaced, that person gets a report (`apps/web/src/canvas/recovery.ts`) with the text, position, size, colour and
    order they had. They can copy the text or put an object back, as one undo step. Nothing comes back by itself. An object that is gone
    comes back as a new one.
- **Reports stay in the browser** (`localStorage`, per user and board) until they are dismissed or the user deletes the board. If the browser can't
  store one, it stays in the tab, and the user is told and warned before closing it.
- **Tabs from before this version** can't be told of a restore. The server takes away their right to edit at once, saves what they had already made,
  and makes them load the board again. They then show the notice for refused changes, although nothing was refused.

## Comments, mentions and notifications (`apps/server/src/boards/comments.ts`, `apps/server/src/notifications.ts`)

- **Not in the shared document:** undo and restores don't touch comments, and commenters can write them. How it works: ARCHITECTURE.md, section 5.
- A comment belongs to the object selected at that moment; with none or several selected, to the board. With one selected, the panel shows only
  its comments.
- People are mentioned by an `@` and their full name, chosen from the list or typed. The panel says who will be notified. Among people with the
  same name, only one chosen from the list is.
- **On phones** the panel covers the lower part of the board. To select something under it, drag the board up first.
- **Threads** have one level. Everyone who has written in one is told about a reply.
- **Changing:** the author edits; any commenter resolves and reopens; authors delete unless others have replied, the owner always. A reply reopens a thread.
- Left out on purpose: marks on the canvas, email. There is no rate limit for comments.
- During a deployment two servers overlap for a moment. People on the one don't hear at once of comments made on the other, but see them when
  they reconnect or open the panel again.

## Snapshots (`apps/server/src/live/storage.ts`)

- **Two tables.** `BoardUpdate` has every saved edit in order. `BoardSnapshot` has the whole Yjs document as it was after
  the edit `lastUpdateId`, behind a SHA-256 checksum over the board, that number and the content.
- **Loading:** the newest intact snapshot, then the edits after it.
- **When:** after 500 saved edits, also when an old board with more than that is opened.
- **How:** between two edits the document is encoded. The next edits don't wait for the rest: a separate thread loads the
  bytes like a restarted server would, and the result has to equal the original. Then one transaction locks the board's
  row for a moment, checks that the database has exactly the edits that this server knows, and stores the snapshot.
- **Edits are removed only when two intact snapshots contain them,** both committed and read back. So there are always two
  snapshots, and at least the edits since the older one.
- **If the newest snapshot is damaged,** the one before and the edits since give the same board, and a new snapshot takes its
  place. If none is intact and edits have been removed, the board doesn't open. It never shows only a part.
- **If making one fails,** it is tried again after 30 seconds at the earliest. All edits are still there.
- A snapshot changes nothing in the document: deletion marks, edit counts and owners (`BoardSession`) stay, so Delete and
  undo work as before, and someone who was offline can still send their edits.

### Speed

`npm run bench -w @mirro/server`, one computer with a local database, before (`59cebe0`) and after. Every object was also
moved once. A hosted database will be slower, and repeated runs differ by about a fifth.

| Objects | 1,500 creations at once, before | after | One creation, before | after |
|---|---|---|---|---|
| 100 | 7.2 to 8.4 s | 3.9 to 5.0 s | 12 to 18 ms | 11 to 16 ms |
| 2,000 | 14.7 to 15.3 s | 4.3 to 5.6 s | 16 to 28 ms | 12 to 14 ms |
| 10,000 | 55.8 s | 5.6 to 6.5 s | 53 ms | 10 to 17 ms |

- The cause was `topZ`, which read every object for each creation. It now follows the highest `z` as objects change, and
  looks through the numbers again only after the highest object went away or moved down.
- For a snapshot, the server stands still for about 0.05 s with 2,000 objects and 0.1 s with 10,000.

## Evaluation API (`apps/server/src/boards/evaluation.ts`)

The contest's tests use these. The paths and field names are fixed. They exist only with `ENABLE_EVAL_API=true`.

| Endpoint | Who | Answer |
|---|---|---|
| POST `/api/eval/session` | anyone, rate limited | `201` with `board_id`, `owner_token`, `editor_token`, `commenter_token`, `viewer_token` |
| GET `/api/boards/:id/objects` | viewer | `200 {"objects": [{id, type, x, y, w, h, text, color, z}]}`, back to front |
| POST `/api/boards/:id/objects` | editor | `201 {"id"}` |
| PATCH `/api/boards/:id/objects/:objectId` | editor | `200` with the whole object |

- **One path for all edits.** A request joins the queue of the board's room, next to updates from browsers. It is made in
  the same Yjs document, passes the same checks, is saved in the same transaction and is sent to every browser. The
  answer comes after the commit.
- **At the same time:** the queue does one batch after another. A PATCH writes only the fields it names, so changes to
  different fields all survive. For the same field, the last one in the queue wins, for everyone.
- **Whose edit it is:** the user of the token, in a session of the server's own. No browser's undo touches it, and a
  deleted object can be neither changed nor brought back (`404`).
- **If the database fails,** the edit is tried once more in a fresh room. The object's ID stays the same, so nothing is
  doubled. After that the answer is `503`. A client that sends a POST again itself creates a second object.
- Errors: `400` bad data, `401` no valid token, `403` role too low, `404` unknown or deleted, `429` too many test boards.
- A missing position is 0, and a missing size, colour or text gets a default. Unknown fields are ignored.
- **Stacking:** `z` may be from -1,000,000 to 1,000,000. Without it, an object goes one above the highest on the board,
  which may be more than that. Nothing new, from the API or the canvas, goes above 1,000,000,000, the most the server
  stores. Objects at that limit share it and are ordered by ID. Only a changed client or an old copy can get there.
- **Text** is stored as sent, but half an emoji becomes `�`, in imported old copies too. Otherwise the server's memory
  would differ from the database and the browsers.
- **Rights are checked twice:** when a request arrives and when it is its turn on the board. This includes GET.
- After a request, the board stays in the server's memory for 30 seconds, so the next request doesn't load it again.
- Test users can't sign in with a password. Test boards are never cleaned up.

## Frames

- A frame is an ordinary object whose `text` is its title. All frames lie behind all other objects.
- It is held by its title or border. Its inside lets clicks through, so notes in it can be box-selected.
- **Moving it on the canvas moves what is completely inside,** as one undo step. What sticks out stays. This is worked out
  from the positions when the move starts; nothing about it is stored. So a frame that is dropped around a note takes
  the note along the next time.
- Resizing or deleting it changes nothing else. Duplicating copies only the frame. The API moves only the frame.
- Others see a drag of more than 100 objects only when it ends, and that includes a frame with its contents.

## Canvas (`apps/web/src/canvas`)

| File | Job |
|---|---|
| `types.ts`, `palette.ts` | What a canvas object and a change are; the seven colours |
| `changes.ts` | Applies, merges and reverses changes to single fields; stacking order |
| `geometry.ts`, `measure.ts` | Zoom, resize and overlap maths; the height that text needs |
| `store.ts` | Objects, selection, tool, view and undo/redo; the only place objects change |
| `storage.ts` | Reads, checks, saves and repairs the browser's copy of a board |
| `live.ts` | The live connection to one board: joining, reconnecting, what is unsaved, refused edits |
| `openBoards.ts` | Keeps a board connected after leaving its page until everything is saved |
| `connectCanvas.ts` | Connects the store to a live board |
| `oldCopy.ts`, `OldCopyNotice.tsx` | Old browser copies: reading, importing, deleting; the notice and confirmation |
| `presence.ts`, `OthersLayer.tsx` | Cursors, selections and drags of others: sending, receiving; drawing them |
| `sync.ts` | The browser-only saving of phase 3. The app no longer uses it; only its tests do |
| `gestures.ts`, `useGestures.ts` | What pointer input does; the DOM events that feed it |
| `useShortcuts.ts` | Keyboard |
| `ObjectView.tsx`, `SelectionLayer.tsx` | Draws objects; outlines and handles |
| `Toolbar.tsx`, `SelectionBar.tsx`, `ZoomControls.tsx` | Controls |
| `caret.ts` | Keeps the text cursor in place while others type |
| `BoardCanvas.tsx`, `BoardNotices.tsx` | Puts it together; connection status, refused edits, old copies |

## Live boards in the browser

- A drag is written to the shared document when it ends. Typing is written as it happens and sent every 40 ms.
- **Losing the connection** doesn't stop editing. Unconfirmed edits stay in this tab's memory and are sent after
  reconnecting. This is not offline support: closing or reloading the tab before that loses them, and the browser
  warns first. Phase 5 adds storage that survives.
- **Refused edits** can't be taken out of a Yjs document. The browser drops its whole document and loads the server's,
  so nothing is left to send again. It tells the user, offers the lost text to copy, and undo starts afresh.
  Other unconfirmed edits by the same tab are dropped too (see "Known issues to fix").
- **Old copies** from phase 3 stay in the browser until the user deletes them. The board page offers to import or
  download them (see "Importing old browser copies").

## Cursors, selections and drags of others ("presence")

- **Never saved and never part of the Yjs document.** Presence travels as JSON text messages, edits as binary ones.
  It lives in the server's memory (`apps/server/src/live/presence.ts`) while a connection lasts. Undo knows nothing of it.
- **Drag previews:** while someone drags, resizes or draws, others see it move, but the object itself changes once,
  when the drag ends. The preview stays until the server has confirmed the result, so the object doesn't jump back.
- **Limits on traffic:** a browser sends at most one message every 50 ms, with only what changed, and nothing while
  nothing changes. The server combines everyone's news into at most one message per person every 50 ms. A browser that
  can't keep up gets no presence until it has caught up, and then the current state.
- **Permissions:** only people let into the board send or receive presence. Viewers and commenters show a cursor and
  selection, but the server ignores drags from them. Someone who loses access disappears at once.
  Others get a name, a colour and a random ID per connection, not an email address or user ID.
- Presence that makes no sense is ignored without disconnecting, because that could cost the user unsaved edits.
- A drag of more than 100 objects is shown when it ends. At most 200 selected objects are shown.
- Someone with two tabs open appears twice, also to themselves. A new name or colour shows after reconnecting.

## Importing old browser copies

- **Never automatic.** The board page says that this browser has an older copy. Importing takes a click and a
  confirmation that lists what will be added and who will see it.
- The browser sends the whole copy to `POST /api/boards/:id/import`. It needs the editor or owner role on that board,
  which is checked before the copy is read and again, with locks, in the transaction that saves it.
- **All or nothing.** One transaction stores the whole copy as a single update. If one object isn't valid, nothing is
  imported. Only the five types and nine fields of phase 3 are accepted, so a copy can't carry forged deletion marks.
  Limits: 6 MB, 10,000 objects, 50,000 characters of text per object.
- **Repeating is harmless.** Objects are recognised by ID. Those the board already knows are skipped, even if they were
  changed or deleted since, so nothing is doubled, overwritten or brought back. A failed or unanswered import can
  therefore always be tried again.
- **Two imports at once** take turns: the board's room does one thing at a time, and a database lock covers two servers
  running side by side during a restart.
- Imported objects belong to the importer's user in `BoardSession`. An import isn't an undo step.
- The copy in the browser is not touched by an import. The user can delete it afterwards with a button. Deleting the
  board deletes it too, and the confirmation says so.
- A damaged copy can only be downloaded, because part of it would be lost.

## Shared board document (`packages/board`, phase 4)

- **Delete always wins.** Edits that arrive after a deletion never bring the object back. Only an undo by the
  person who deleted it does. If two people delete it, both have to undo.
- **Undoing a creation gives way.** If anyone else has edited the object, it stays, or comes back when their
  edit arrives. So undo never destroys work that its author hadn't received.
- **Deletion is logical, not permanent.** A deleted object is only marked. Its content, including text, stays in
  the shared document and is sent to everyone who can open the board, though the app won't show it.
  The document therefore never shrinks. Phase 5 must fix this (see below).
- **Undo history is lost on refresh.** It is kept in memory, per tab. After a refresh, a deletion can no longer
  be undone. Saving the history is not planned.

### Phase 5: remove deleted objects for good

- The server does the cleanup, never a browser, and only for objects deleted longer ago than a set period.
- Objects hidden by undoing their creation need the same waiting period, because someone who is offline may
  still hold an edit that should bring them back.
- Save a snapshot first, so that a mistake can be reversed.
- Keep the owners of sessions (`BoardSession`), or people could no longer undo or reconnect safely.
- Keep the IDs of removed objects, so that a late edit or a repeated import can't create them again.
- Give the document a new generation number after each cleanup. A browser that was offline since before it must
  not merge its old copy: it loads the new document and re-applies its unsent edits to objects that still exist.
  Edits that no longer fit are shown to the user, not dropped silently.
- Test with a collaborator who was offline before, during and after a cleanup.

## Live connection (`/api/live`, `apps/server/src/live`)

The messages and close codes are defined in `packages/board/src/protocol.ts`. Text messages are JSON; every binary message
is one Yjs update.

| Message | From | Meaning |
|---|---|---|
| `join` | browser | Token, board ID and a summary of what the browser already has. Must come first, within 10 seconds |
| `joined` | server | Your role and what the server has. What you are missing follows |
| binary | both | An edit |
| `restored` | server | Someone restored the board; the edit that shows it comes next. Only sent to browsers that say `hearsRestores` in `join`. `joined` names the latest restore, for those who were away |
| `saved` | server | The first `count` edits sent on this connection are in the database |
| `role` | server | Your role has changed |
| `presence` | browser | Your cursor, selection and drag; only what changed |
| `people` | server | The same of the others |

| Close code | Why | What the browser does |
|---|---|---|
| 1012, 1013 | Restart, or a problem such as a database error | Reconnects and sends unconfirmed edits again |
| 4400, 1009 | The message made no sense, or was too large | Drops its unsaved edits, explains, loads the saved board |
| 4403 | An edit by someone who may only read | The same |
| 4409 | It would erase shared content, or builds on something the server doesn't have | The same |
| 4410 | It acts in another person's name | The same |
| 4422 | It would leave an object that makes no sense | The same |
| 4401 | Not signed in any more, or `join` came too late | Tries once more, then stops and asks to sign in |
| 4404 | No access to the board, or it was deleted | Stops and says so |

- `gateway.ts` accepts WebSockets, checks the token and finds the board's room. `room.ts` holds one open board.
- **Save first, then share.** Each batch of edits is checked and committed in one transaction. Only then is it sent
  to others and confirmed as `saved`. If the database fails, everyone reconnects and sends unconfirmed edits again.
- **Roles come from the database for every batch**, inside that transaction and with locks, so an edit can't land
  after its author lost the right. Routes that change access call `accessChanged`, which updates or closes live
  connections before the request is answered. A check every 30 seconds covers changes made elsewhere.
- An update that was sent before is confirmed but not stored again.
- An update that would erase or replace an object, its text or its edit counts is refused. So an import can never
  overwrite a shared object.
- **Nobody can act in another person's name.** Deletion marks, edit counts and the "creation undone" mark each name
  a session (a Yjs client ID). The server records which user each session belongs to in `BoardSession`: the first
  one to write with it. After applying an update, and before saving it, the server lists every session in whose name
  it did something. If one isn't the sender's, nothing is saved or shared and the sender is disconnected (`4410`).
  So only the person who deleted an object can take that back, from any of their own tabs.
- Never remove a `BoardSession` row while the board holds anything by that session. Phase 5 must keep them too.
- **Objects are checked before saving** (`4422`): known types need sensible numbers, a known colour and text of at most
  50,000 characters. Types this version doesn't know are accepted up to 200,000 characters.
- Editors can still change or delete any object, or copy its text into a new one. That is what the role allows.
- **Two servers for a short time are fine.** Render keeps the old one for at least a minute after the new one has started.
  Servers take turns saving to a board (a database lock per board), and before checking an edit, each takes in what the
  other has saved. If snapshots have replaced some of that, it loads the whole board again. Someone who joins or asks
  through the API gets everything too, and people who only watch see it within 5 seconds.
- **Not meant for permanent use with several servers.** Cursors and selections aren't shared between them, and edits from
  the other server take up to 5 seconds to appear. That would need a message channel between them.
- **Stopping** (`server.ts`): no new requests or connections; requests that have begun are answered (5 seconds at most);
  edits that have arrived are saved and browsers are told to reconnect (14 seconds at most); then the database is
  disconnected. After 25 seconds the process ends in any case. Browsers send again what wasn't confirmed.

## AI features (`packages/ai`, `apps/server/src/boards/ai.ts`, `apps/web/src/canvas/AiPanel.tsx`)

Built on 25 Dec. The automated tests use scripted answers; each feature was also tried once with the real Gemini, on a small board (see
"Verified on 25 Dec"). **Not live yet.**

1. The panel sends a request. The API checks the role, collects the text from the shared board and queues an `AiJob`.
2. The runner (worker, or API with `AI_IN_API`) claims it, asks Gemini **once**, checks the answer and stores a proposal. It never
   touches a board. The panel shows the progress by asking every 1.5 seconds, only while a job runs.
3. A person reviews the proposal and applies it. That is one ordinary edit from their canvas, so it goes through the shared
   document, the server checks it like any edit, everyone sees it, and Ctrl+Z takes it back as one step.

| Feature | Who may ask | What it makes |
|---|---|---|
| Group notes | editors | One titled frame per theme, with the selected notes moved into it. Notes that fit nowhere stay |
| Text to diagram | editors | Shapes, arrows and labels in a frame. Gemini names shapes and links; our code decides where they go |
| Board summary | commenters too; adding it to the board: editors | Summary, themes, decisions and action items. Can be put on the board |
| Critique | commenters too | Overview and up to 12 points. Ticked points become comments |

- **Undo for everyone.** Ctrl+Z works for whoever applied it. Any other editor can use "Undo this AI change", also after a reload or
  on another device. The IDs of the added objects name the job (`ai-<job>-…`), and the plan holds where notes came from. It leaves
  alone what somebody has edited or moved since. Notes go back to where they were when the AI was asked.
- **Made-up facts.** An owner or deadline is shown only if exactly that text is on the board; anything else is dropped by our code.
- **Quota.** The SDK repeats failed requests up to four times and continues long answers by itself; both are turned off. Accepted
  requests count, also failed ones and those of deleted boards (`AiUsage`). A second click gets the same job, and each person can have
  one job at a time per board. After a crash a job fails instead of starting again.
- **Safety.** The key is only read by the server and never logged; of Google's errors only the status is. Board text is sent as data,
  apart from the instructions, and an answer can only become a checked proposal. Requests ask Google not to store them (`store: false`).
  Google may still use text sent to the free service to improve its products, and the panel says so.

Known limits: arrows are straight, so very tangled diagrams can still cross shapes, and a label there may touch another arrow (about 2 to 6% of labels in random, tangled
diagrams). Arrows follow the shapes they touch (`arrows.ts`), but don't find a way around others. A decision
is an orange ellipse, as there is no diamond. A very full board is summarized in part, and the result says how much was read.
Two people who apply the same result at the same moment both add it. The limit per minute counts per process, so run only one runner.

## Roles

| | Viewer | Commenter | Editor | Owner |
|---|---|---|---|---|
| Open the board, follow live, show a cursor and selection | yes | yes | yes | yes |
| Add, change, move and delete objects; undo; import an old copy; rename the board | | | yes | yes |
| Read comments, be mentioned | yes | yes | yes | yes |
| Write comments and mention others | | yes | yes | yes |
| See earlier versions of the board | | yes | yes | yes |
| Save and restore versions | | | yes | yes |
| Manage members and share links, delete saved versions, delete the board | | | | yes |

- Commenters add comments, versions and AI summaries to what a viewer can do. They can't change the board itself.
- Viewers can't see versions, because those may show what was removed on purpose.
- The role on a board is: workspace owner first, then the role on the board, then the role in the workspace.
- The app hides what a role can't do, but the server decides, for every request and every edit.
- Lowering a role or removing someone takes effect on open boards before the request is answered.

## API (all under `/api`; all but register, login and health need `Authorization: Bearer <token>`)

| Endpoint | Who |
|---|---|
| GET `/health` | anyone |
| POST `/auth/register`, `/auth/login` | anyone, rate limited |
| POST `/auth/demo` | anyone, rate limited; makes a guest with a sample board |
| GET, PATCH `/me`; POST `/me/password` | yourself |
| GET, POST `/workspaces` | any user |
| GET `/workspaces/:id` | member |
| PATCH, DELETE `/workspaces/:id` | owner |
| POST `/workspaces/:id/members`; PATCH, DELETE `.../members/:userId` | owner (anyone may remove themselves) |
| POST `/workspaces/:id/boards` | editor |
| GET `/boards?q=&workspaceId=` | lists only boards you can open |
| GET `/boards/:id`, `/boards/:id/members` | viewer |
| POST `/boards/:id/import` | editor |
| GET `/boards/:id/ai/jobs`, `.../ai/jobs/:jobId` | viewer |
| POST `/boards/:id/ai/jobs` (`{type: "CLUSTER", noteIds}`, `{type: "DIAGRAM", prompt}` `{type: "SUMMARY"}` or `{type: "CRITIQUE"}`) | editor; for a summary or critique commenter |
| GET `/boards/:id/versions`, `.../versions/:versionId` | commenter |
| POST `/boards/:id/versions` (`{id, name?}`), `.../versions/:versionId/restore` (`{restoreId}`) | editor |
| DELETE `/boards/:id/versions/:versionId` (only those saved by hand) | owner |
| GET `/boards/:id/comments` | viewer |
| POST `/boards/:id/comments` (`{id, body, objectId?, parentId?, mentions?}`) | commenter |
| PATCH `/boards/:id/comments/:commentId` (`{body?}` or `{resolved?}`); DELETE the same | commenter (text: author; delete: author or owner) |
| GET `/notifications`; POST `/notifications/read` (`{ids?}`) | yourself |
| PATCH `/boards/:id` | editor |
| DELETE `/boards/:id` | owner |
| POST `/boards/:id/members`; PATCH, DELETE `.../members/:userId` | owner |
| GET, POST `/boards/:id/share-links`; DELETE `.../share-links/:linkId` | owner |
| GET `/share/:token`; POST `/share/:token/join` | any user with the link |

## Known issues to fix

- **A refused edit drops every unsaved edit of that tab**, not only the bad one, and clears its undo history. An edit
  can't be taken out of a Yjs document, so `discard` in `live.ts` replaces the whole document. The user is told and can
  copy the lost text, but moves, colours and new shapes are gone. In normal use this happens when someone loses the
  right to edit while edits are unsaved, where nothing could be saved anyway. It costs acceptable work only if the
  app itself produces an edit the server refuses.
  Possible fix: keep unsaved edits as separate steps, re-apply them one by one to the fresh document, and leave out
  only the refused one. Best done together with phase 5's offline storage, which needs the same re-applying.

## Not built yet

- Opening a board without a connection.
- Saved objects of a type this version doesn't know are kept but not shown.
- Recent activity on the dashboard.

## Decisions

- Prisma is pinned to 7.10.1 because npm's `latest` tag is an 8.0 release candidate.
- AI jobs live in Postgres. The worker looks for them every second. Inside the API nothing polls: a new job wakes the runner, so
  that Neon can sleep.
- Applied AI objects carry the job in their ID, so anyone can take the change back without a stored inverse. `AiOperation`, meant
  for that before, is unused.
- Roles are read from the database on every request and never stored in the token.
- Roles are worked out in `apps/server/src/access.ts`.
- Outsiders get 404, members without enough rights get 403.
- The token is kept in `localStorage` and sent as a Bearer header, because the contest API needs Bearer tokens.
  The trade-off is that a script injected into the page could read it.

- Canvas objects are plain data with the contest API's type names (`sticky`, `rect`, `ellipse`, `text`, `connector`).
- A change names only the fields it sets, so edits to different fields of one object combine.
  If two people change the same field at once, Yjs picks one of the two values, the same for everybody.
- Undo is `Y.UndoManager` with our own rules around it (`packages/board/src/history.ts`).
- An undo never leaves a field empty. If someone else changed the field at the same moment and the older value can't
  be put back, the current value stays.
- Old local boards (phase 3) are stored per user and board. Signing out keeps them, because they are the only copy.
  The app never shows them to another user, but someone with access to the same browser profile could read them.
- A damaged old copy is never changed; the user can download it.

## Before sharing the link

- Check with a second network, such as a phone on mobile data, that visitors are counted separately for the rate limits.
- Keep the free app awake during the judging, or its first visitor waits up to a minute.
- `ENABLE_EVAL_API` is on for the contest, so anyone can create test boards, up to the rate limit. Turn it off after the judging.
- Ask the organisers how their browsers will sign in with the tokens.
