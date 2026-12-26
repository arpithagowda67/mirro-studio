# Mirro

**A real-time collaborative whiteboard where teams think together, and AI helps turn the result into structure.**

Live demo: **https://mirro-studio.onrender.com** (free hosting: if it has just restarted, the first visit can take up to a minute or show an error page once; then reload)

Built for the Accio India AI Open 2026, Round 2 (Full Stack Developer – Scale). For the technical design, see [ARCHITECTURE.md](ARCHITECTURE.md).

## Contents

- [Project status](#project-status)
- [Test logins and instructions for evaluators](#test-logins-and-instructions-for-evaluators)
- [The problem](#the-problem)
- [Features](#features)
- [Known limitations](#known-limitations)
- [Screenshots](#screenshots)
- [Technology stack](#technology-stack)
- [Architecture overview](#architecture-overview)
- [Local setup](#local-setup)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [AI usage log](#ai-usage-log)
- [AI development contribution](#ai-development-contribution)
- [Deployment](#deployment)
- [Security and permissions](#security-and-permissions)
- [Future improvements](#future-improvements)

## Project status

As of 26 December 2026:

| Status | What | Where |
|---|---|---|
| **Implemented and deployed** | Whiteboard, real-time collaboration, workspaces and sharing, AI assistance, evaluation API, version history and restore, [faster opening of boards](#opening-a-board), [comments, mentions and notifications](#comments-mentions-and-notifications), [voice notes](#voice-notes), [AI critique](#ai-assistance-google-gemini) | Branch `main`, and the live demo |
| **Not built** | Everything under [Future improvements](#future-improvements) | – |

**Read and clone `main`**, the default branch. It holds the complete project. Render deploys from `feat/realtime-collaboration`, which is kept at the same commit.

## Test logins and instructions for evaluators

For the live demo at https://mirro-studio.onrender.com/login. All four accounts have the password `MirroDemo2026!` and share the board **Shared demo board**, which is on their dashboard:

| Role | Email | Password |
|---|---|---|
| Owner | `owner@mirro-demo.example.com` | `MirroDemo2026!` |
| Editor | `editor@mirro-demo.example.com` | `MirroDemo2026!` |
| Commenter | `commenter@mirro-demo.example.com` | `MirroDemo2026!` |
| Viewer | `viewer@mirro-demo.example.com` | `MirroDemo2026!` |

These logins are public and only for testing, so please don't change the passwords or put anything private on the board. If someone has changed the board, **History** → **Original demo board** → **Restore this version** brings it back. If a login doesn't work any more, use one of these ways, which need no password:

| You want | Do this |
|---|---|
| **A look around, in one click** | On the sign-in page choose **Try the demo**. You become a new guest who owns a sample board with notes, a diagram and a comment |
| **All four roles on one board** | [Run the short script below](#faster-all-four-roles-in-one-step). It makes an owner, an editor, a commenter and a viewer |
| **The way a real team starts** | Create your own accounts, as described next. It takes a few minutes |

These three give you a board of your own, so nobody else can disturb your test.

One browser profile holds one sign-in at a time. Use a separate browser, profile or private window for each person.

### 1. Create the accounts

1. Open the live site and choose **Create an account**.
2. Enter a name, an email and a password of at least 8 characters, then choose **Create account**. No confirmation email is sent, so a made-up address such as `editor1@example.com` works.
3. Repeat this for each role you want to try: owner, editor, commenter and viewer. One more account can act as an outsider.

### 2. Create a workspace and a board (owner)

1. In the sidebar of the dashboard choose the **+** beside **Workspaces**, enter a **Workspace name**, then **Create workspace**. You can also use the workspace you already have.
2. Choose **New board**, enter a **Board title**, then **Create board**.

### 3. Invite the others (owner)

1. On the board choose **Share**.
2. Under **Email to add**, enter the email of an account that already exists, pick Editor, Commenter or Viewer, and choose **Add**.
3. Or pick a **Role for the link**, choose **Create link** and send the link. The other person opens it, registers or signs in, and chooses **Open board**.
4. Invited people also find the board under **Recent boards** on their dashboard.

### 4. Check the roles

| Role | Change the board | Comment | Read comments | See versions | Save a version, rename | Share, delete the board |
|---|---|---|---|---|---|---|
| Owner | Yes | Yes | Yes | Yes | Yes | Yes |
| Editor | Yes | Yes | Yes | Yes | Yes | No |
| Commenter | No | Yes | Yes | Yes | No | No |
| Viewer | No | No | Yes | No | No | No |
| Not invited | "Board not found" | No | No | No | No | No |

With two windows side by side, an editor's changes appear in the other window as they are made. If a commenter mentions the owner with `@`, the owner's bell shows it.

These steps were run on the live site on 26 December 2026 with throwaway accounts, and all of them worked.

### 5. Check the features

Sign in as an editor or owner, open a board, and keep a second browser window open with another account on the same board.

| Feature | Do this | You should see |
|---|---|---|
| Templates | **New board** → choose **Retro** or **User journey** → **Create board** | A board that is ready to fill in. An empty board offers the same templates |
| Whiteboard | Press `N`, click the board and type. Try `T`, `R`, `O`, `A` and `F` | A sticky note, text, rectangle, circle, arrow and frame |
| Move and style | Drag objects, resize one, choose a colour, drag a frame | The frame takes along what is inside it. An arrow follows a shape that its end touches |
| Undo | `Ctrl+Z`, then `Ctrl+Shift+Z` | Only your own last change goes and comes back |
| Live editing | Edit in both windows at once | Both changes stay. You see the other person's cursor and selection |
| Lost connection | In F12 → Network choose "Offline", edit, then go online again. Or close the tab, go online and open the board again | Your edits are sent, and the other window shows them |
| Comments | Select a note, choose **Comments**, write `@` and pick a person | The comment appears in both windows, and that person's bell shows 1 |
| Export | **Export** → PNG, SVG or PDF | A file with the whole board |
| Threads | In the other window choose **Reply** under that comment | The reply appears under it in both windows, and the first person's bell shows 1. **Resolve** puts the thread away, and **Reopen** brings it back |
| Version history | **History** → **Save the current board**. Change something, click the saved version, **Restore this version** | First a preview, then the old board for everyone |
| Group notes | Select 3 or more notes, **AI** → **Group selected notes** | Proposed groups. The board changes only after **Apply to board** |
| Diagram | **AI** → describe a process → **Draw diagram** | A preview, then shapes and arrows after **Add to board** |
| Summary | **AI** → **Summarize** | Summary, decisions and action items |
| Critique | **AI** → **Critique this board**, tick a point, **Add 1 comment** | The point becomes a comment |
| Voice notes | Chrome on a computer: microphone button → **Start recording**, speak, **Stop**, **Create one note** | Your words on a sticky note |
| Settings | Change your name or colour, then your password | Your cursor and avatar change. Other devices are signed out |

AI uses Google's free service. If it is overloaded or its quota is used up, the panel says so; try again after a few minutes.

### Faster: all four roles in one step

The [evaluation API](#evaluation-api) makes a new board with one user per role. These users have no password and sign in with a token that is valid for 7 days.

Open the live site's sign-in page and run this in the browser's console (F12):

```js
const s = await (await fetch("/api/eval/session", { method: "POST" })).json();
for (const role of ["owner", "editor", "commenter", "viewer"]) console.log(role + ":\n" + `localStorage.setItem("mirro.token", "${s[role + "_token"]}"); location.href = "/boards/${s.board_id}"`);
```

It prints one line of code per role. Run a line in the console of the sign-in page to open the board in that role. Use a different browser or profile for each role, because one browser profile holds one sign-in at a time. These boards are for testing only: anyone with a token can use it until it expires.

## The problem

Brainstorms produce dozens of scattered notes. Someone then has to group them, draw the diagram and write down who does what, usually in another tool and after the discussion has moved on.

Mirro keeps this in one place. People edit the same board at the same time, and AI proposes groups, diagrams and summaries. A person reviews each proposal before it touches the board.

| Who it is for | What they use it for |
|---|---|
| Product and design teams | Brainstorming, grouping feedback, planning sessions |
| Engineering teams | Architecture sketches and process flows |
| Remote and hybrid teams | Workshops where everyone sees each other's cursor and changes |
| Teachers and facilitators | Shared exercises, with view-only access where needed |

## Features

Everything in this section is implemented. All of it, including [version history and restore](#version-history), is live on https://mirro-studio.onrender.com.

### Whiteboard

- A pannable, zoomable canvas (10% to 400%) with no fixed edges
- Sticky notes, text, rectangles, ellipses, arrows (connectors) and titled frames
- Moving a frame takes along everything completely inside it
- An arrow whose end touches a shape follows it when the shape is moved or resized
- Templates for a retrospective and a user journey, for a new or an empty board
- Export of the whole board as PNG, SVG or PDF, made in the browser. Everyone who can open the board can export it
- Multi-select, resize, duplicate, seven colours and keyboard shortcuts

### Real-time collaboration

- Live editing, based on the Yjs shared document
- Other people's cursors, selections and drags, shown live
- Changes to different fields of one object combine: one person can move a note while another recolours it
- Undo and redo of your own edits, without taking away other people's work
- Editing goes on during a lost connection. Unsaved edits are kept in the browser and sent after reconnecting, even if the tab was closed in between and the board is opened again on that browser

### Workspaces and sharing

- Accounts, workspaces and boards
- Four roles: owner, editor, commenter and viewer, per workspace or per board
- Share links that give a chosen role (never owner) and can be revoked
- A sign-in ends after 24 hours. An open page then goes to the sign-in page and says why

### Comments, mentions and notifications

> **Live** in the demo since 26 December 2026, and checked there with new test accounts and boards.

- Comments on the selected object, or on the whole board if nothing is selected. Everyone with the board open sees them at once
- Authors can edit their comments. Threads can be resolved and reopened. Authors can delete their own comments unless others have replied, and the board's owner can delete any
- Replies in threads. Everyone who has written in a thread is told about a new reply
- `@` mentions of people who can open the board, with a list to choose from
- A bell on every page shows who mentioned you or replied to you, with the number of unread notifications. Clicking one opens the board at that comment and marks it as read
- Viewers can read comments but not write them. Commenters and viewers can select an object with a click, without being able to change it
- When an object is deleted, its comments stay, marked "Object deleted"

### Version history

> **Live** in the demo since 25 December 2026, and checked there with test boards.

- Automatic versions: about every 10 minutes while a board changes, and when the last person leaves if the latest version is at least 2 minutes old
- Named versions saved by hand
- Preview of any version without changing the board
- Restore for everyone at once. The board as it was before is saved first, so a restore can itself be reversed
- If a restore replaces changes you had not saved yet, they are kept in your browser until you dismiss them. You can copy their text or put them back. An object that the restore removed comes back as a new object on top of the others

### AI assistance (Google Gemini)

| Feature | What it does | Who may ask |
|---|---|---|
| Group notes | Sorts 2 to 100 selected sticky notes into titled frames by theme | Editors and owners |
| Text to diagram | Turns a description into shapes, arrows and labels | Editors and owners |
| Board summary | Summary, themes, decisions and action items, which can be added to the board | Commenters too; adding it to the board needs an editor |
| Critique | Points out unclear ideas, gaps, contradictions, risks, overlaps, suggestions and open questions | Commenters too |

A critique never changes the board. You tick the points you agree with, and only those become ordinary comments, in your name and on the note they are about. A point is added only once, even if two people approve it. These comments notify nobody, because they mention nobody.

Every other result is a proposal. Nothing on the board changes until someone applies it. Applying it is one undo step, and any editor can take it back later.

### Voice notes

- The microphone button in the toolbar opens a panel for people who can edit the board
- Speak, stop, correct the text, then create one note, or one note per line. Nothing reaches the board before that
- The notes are an ordinary edit: everyone sees them live, and one undo takes them back
- Speech is recognised **on your own device**. Neither Mirro nor Gemini receives a recording
- **Browsers:** needs current Google Chrome on a computer, which downloads each language once. Edge only offers online recognition, which Mirro does not use. There, and in browsers without on-device recognition, the panel says so, and you can type or paste the notes instead

### Evaluation API

Optional endpoints for automated tests create a test board with one user per role, and read, create and change its objects. They are off unless `ENABLE_EVAL_API=true`. See [Evaluation API](ARCHITECTURE.md#12-evaluation-api).

### Opening a board

Time until a board is on screen and usable, measured on the live demo on 25 December 2026, before and after the faster opening was deployed (`8c2bbb1` → `5dc318d`). Each value is the median of seven visits.

| Objects | First visit | Return visit |
|---|---|---|
| 1 | 1.73 → 1.36 s | 1.15 → 0.85 s |
| 500 | 2.60 → 1.44 s | 1.52 → 0.93 s |
| 2,000 | 2.77 → **1.71 s** | 2.23 → **1.44 s** |

**These are measurements, not a guarantee.** They come from one computer in India, in headless Edge, while the free server was awake. With 2,000 objects, six of the seven first visits took 1.6 to 1.9 s and one took **3.05 s**. Measured again on 26 December with 2,000 objects, the medians were **1.88 s** for a first visit (1.6 to 2.6 s) and **1.43 s** for a return visit. Right after heavy use of the small free server, the first-visit median was 2.45 s, and two visits took more than 7 s. A slower connection or device takes longer, and so does the first visit after the server has slept.

The page now connects, loads its details and prepares the board at the same time instead of one after another, and large boards are sent compressed. Details: [ARCHITECTURE.md](ARCHITECTURE.md#opening-a-board).

## Known limitations

| Area | Limitation |
|---|---|
| Version restore | At most **3,000 objects**, counting the different objects of the board and the version together. Larger restores are refused before anything changes |
| Offline edits | An open board stays usable without a connection, but a closed one can't be opened until the connection is back. Edits left by a closed tab are sent when the board is opened again **in the same browser**. If the browser's storage is full or blocked, the page says so and the tab has to stay open |
| Comments | Editing one notifies nobody again. The latest 500 of a board are shown. There are no marks on the canvas, and no emails |
| Notifications | For mentions and replies. They arrive at once on the board they are about, elsewhere within about 30 seconds while the tab is visible. The latest 50 are shown |
| Arrows | They follow a shape while an end is within 16 pixels of it. They are straight and don't find a way around shapes. Changes through the evaluation API don't move them |
| Export | PNG and PDF hold a picture of at most 8,000 pixels a side, so small text on very large boards gets hard to read. SVG stays sharp, but uses the fonts of the computer that shows it |
| Deleted objects | They are hidden, but their content stays in the shared document that board members receive. A board's stored data does not shrink |
| Simultaneous changes | If two people change the same field, such as the colour, at the same moment, one of the two values stays, the same for everyone. Text is merged instead, so words from both can end up side by side |
| Refused edits | If the server refuses an edit, that tab's other unsaved edits are dropped too. The user is told and can copy the text |
| Opening large boards | A board with 2,000 objects usually opens in less than the 2 seconds we aim for, but **this is not guaranteed**: single first visits took 2 to 3 s, and up to 8.5 s right after heavy use of the server. See [Opening a board](#opening-a-board) |
| Voice notes | Only where the browser recognises speech on the device (Chrome on a computer). Tried with a real microphone in Chrome, where it worked, but the accuracy was not measured. Phones: the panel fits, but recognition is not expected to work |
| Large boards | Tested with up to 10,000 objects on one computer. With 2,000 objects all visible at once, panning ran at 45 to 60 frames per second in Chrome on that computer. Slower computers and larger boards were not measured |
| Very large edits | In a simulation of the free server's CPU, changing about 5,000 objects in one edit took too long, and everyone on the board had to reconnect |
| Scale | One server process holds the live connections. Running several permanently is not supported |
| AI | Free quota, usage limits, and answers that can be incomplete or wrong. One live summary missed an action item |
| Free hosting | Render's free plan puts an app to sleep after 15 minutes without traffic. The demo visits itself every 5 minutes to prevent this. After a restart, the first visit can still be slow or show an error once |
| Not tested | Firefox, Safari and real phones |

## Screenshots

Taken on the [live site](https://mirro-studio.onrender.com) on 26 December 2026, with test users and made-up content.

**Sign-in page and dashboard**

![Sign-in form on a whiteboard with loose sticky notes](docs/screenshots/06-sign-in.png)

The notes can be dragged, and "Sort the notes" groups them.

![Dashboard with sidebar, recent boards and what a board can do](docs/screenshots/07-dashboard.png)

**Whiteboard**

![Plant shop board with sticky notes and an order flow of shapes and arrows, in three frames](docs/screenshots/01-whiteboard.png)

Sticky notes, shapes and arrows, arranged in frames.

**Real-time collaboration**

![The same board with the labelled cursors of three other people](docs/screenshots/02-live-collaboration.png)

The editor's view while three others are on the board: the owner drags a note, the commenter has one selected, and the viewer's cursor is visible.

**AI assistance**

![AI panel with three proposed groups for twelve sticky notes](docs/screenshots/03-ai-grouping.png)

Groups proposed by Gemini, under review. Nothing changes on the board until someone chooses "Apply to board".

**Comments, mentions and notifications**

![Comments panel for a selected note and an open list with one unread notification](docs/screenshots/04-comments-notifications.png)

Comments on the selected note. The owner was mentioned with `@` and sees it under the bell.

**Version history and restore**

![Preview of an older version beside the list of saved versions](docs/screenshots/05-version-history.png)

Preview of an earlier version. The current board stays unchanged until someone chooses "Restore this version".

### Templates

![New board dialog with a blank board, a retro and a user journey to choose from](docs/screenshots/08-templates.png)

A new board can start blank, as a retrospective or as a user journey.

### Export

![Export dialog with a preview of the board and buttons for PNG, SVG and PDF](docs/screenshots/09-export.png)

The whole board as PNG, SVG or PDF.

## Technology stack

Versions are those installed from `package-lock.json`.

| Area | Technology |
|---|---|
| Language | TypeScript 7.1.2 on Node.js (22.22 or newer; developed and deployed with 24.24.0) |
| Frontend | React 19.3.1, React Router 8.5.5, Vite 8.4.5, Tailwind CSS 4.3.5, Zustand 5.1.1, Lucide icons |
| Collaboration | Yjs 13.6.33 (pinned), `ws` 8.23.4 |
| Backend | Express 5.3.0, Zod 4.6.7, Pino 10.4.0, Helmet 9.0.0, express-rate-limit 8.7.6 |
| Sign-in | `jose` 6.3.1 (JWT), scrypt from Node.js |
| Database | PostgreSQL (developed with 18), Prisma 7.10.1 |
| AI | Google Gemini (`gemini-3.5-flash-lite` by default) through `@google/genai` 3.12.0 |
| Tests | Vitest 5.1.2 |
| Hosting | Render (app) and Neon (PostgreSQL) |

## Architecture overview

Mirro is an npm-workspaces monorepo with three apps and three packages.

| Part | Role |
|---|---|
| `apps/web` | The browser app. The canvas shows a local copy of the shared document |
| `apps/server` | HTTP API and WebSocket server in one process. It can also serve the built website |
| `apps/worker` | Optional separate process for AI jobs. The API can do this work instead |
| `packages/board` | The shared document, undo rules and live messages, used by browser and server |
| `packages/ai` | Gemini client, prompts, answer checks, layout and the job runner |
| `packages/db` | Prisma schema, migrations and database client |

- **Live editing:** an edit goes into the browser's Yjs document at once and is sent to the server over a WebSocket. The server checks the role and the edit, saves it in PostgreSQL, and only then passes it on and confirms it.
- **Cursors, selections and drags** travel separately and are never saved.
- **AI:** requests become jobs in PostgreSQL. A runner asks Gemini, checks the answer and stores a proposal, which a person then applies like any other edit.

Diagrams and details are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Local setup

Run the commands in the project's root folder. For **macOS and Linux**, use the [short version](#macos-and-linux) below. The numbered steps are for **Windows PowerShell**.

### macOS and Linux

You need Node.js 24, Git and Docker, which runs PostgreSQL here. With a PostgreSQL of your own, create the databases `mirro_dev` and `mirro_test` there and change the addresses.

```bash
git clone https://github.com/arpithagowda67/mirro-studio.git
cd mirro-studio
npm ci
npm run db:generate

docker run -d --name mirro-db -p 5433:5432 -e POSTGRES_USER=mirro -e POSTGRES_PASSWORD=mirro -e POSTGRES_DB=mirro_dev postgres:18
until docker exec mirro-db pg_isready -h localhost -U mirro -d mirro_dev; do sleep 1; done
docker exec mirro-db createdb -U mirro mirro_test

# .env: the example with this database and a new secret
node -e '
const fs = require("fs");
const secret = require("crypto").randomBytes(48).toString("base64url");
fs.writeFileSync(".env", fs.readFileSync(".env.example", "utf8")
  .replaceAll("user:password@", "mirro:mirro@")
  .replace(/^JWT_SECRET=.*$/m, "JWT_SECRET=" + secret));'

npm run db:deploy
DATABASE_URL=postgresql://mirro:mirro@localhost:5433/mirro_test npm run db:deploy
npm run dev
```

Then open http://localhost:5173. `db:start` and `db:stop` are not needed. For the AI features, add `GEMINI_API_KEY` to `.env`. The project was developed on Windows; its CI runs the build and all tests on Linux.

### 1. Prerequisites

- [Node.js](https://nodejs.org/) 24 (includes npm). The project is developed with 24.24.0. The minimum is 22.22, which React Router requires. The web tests need Node 24 (see [Testing](#testing))
- [PostgreSQL](https://www.postgresql.org/download/); the project is developed with version 18
- Git

If PowerShell refuses to run `npm`, use `npm.cmd` instead.

### 2. Get the code and install

```powershell
git clone https://github.com/arpithagowda67/mirro-studio.git
cd mirro-studio
npm ci
npm run db:generate
```

`db:generate` creates the Prisma client. It needs no database.

### 3. Set up the database

You need two databases: one for development and one for the tests, which leave their data behind.

**Option A: a separate PostgreSQL just for this project.** This is what `db:start` and `db:stop` control. It lives in `.pgdata/`, which Git ignores, and listens on port 5433. Do this once:

```powershell
$pg = "C:\Program Files\PostgreSQL\18\bin"
& "$pg\initdb.exe" -D .pgdata -U mirro -A scram-sha-256 -W -E UTF8   # asks you to choose a password
Add-Content .pgdata\postgresql.conf "port = 5433"
npm run db:start
& "$pg\createdb.exe" -h localhost -p 5433 -U mirro mirro_dev
& "$pg\createdb.exe" -h localhost -p 5433 -U mirro mirro_test
```

If PostgreSQL is installed elsewhere, change `$pg` and also run `$env:PG_BIN = $pg` before `db:start` and `db:stop`.

**Option B: a PostgreSQL server you already have.** Create the databases `mirro_dev` and `mirro_test` there. Leave out `db:start` and `db:stop`, and use your server's port in `.env`.

### 4. Create `.env`

```powershell
Copy-Item .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Open `.env` and set:

- `DATABASE_URL` and `TEST_DATABASE_URL`: replace `user` and `password` with yours, and check the port
- `JWT_SECRET`: the random text that the second command printed
- `GEMINI_API_KEY`: optional. Without it the AI features are off and everything else works. Keys come from [Google AI Studio](https://aistudio.google.com/apikey)

Never commit `.env`.

### 5. Create the tables

```powershell
# Development database, from DATABASE_URL in .env
npm run db:deploy

# Test database
$env:DATABASE_URL = "<the value of TEST_DATABASE_URL>"
npm run db:deploy
Remove-Item Env:DATABASE_URL
```

`db:deploy` changes whatever database `DATABASE_URL` points to. Check it first.

### 6. Start

```powershell
npm run dev
```

| Service | Address |
|---|---|
| Website | http://localhost:5173 |
| API and health check | http://localhost:4000/api/health |
| Worker health check | http://localhost:4100/health |

Open the website and register an account. To try live collaboration, open the same board in a second browser or a private window with another account.

### Useful commands

| Command | What it does |
|---|---|
| `npm run dev` | API, worker and website together, restarting on changes |
| `npm run dev:server`, `dev:worker`, `dev:web` | One of them |
| `npm run build` | Builds the website into `apps/web/dist` |
| `npm run typecheck` | Type checks all six workspaces |
| `npm test` | All automated tests |
| `npm run db:start`, `npm run db:stop` | Start and stop the project's own PostgreSQL (option A) |
| `npm run db:generate` | Generates the Prisma client |
| `npm run db:deploy` | Applies existing migrations |
| `npm run db:migrate` | Creates a new migration after a schema change |

`mirro.cmd` runs a command with a private copy of Node from `.tools/`, for example `.\mirro npm run dev`. That folder is not in the repository, so a fresh clone uses your installed Node.

To protect live data, `npm run dev`, `db:migrate`, the server tests and the benchmark refuse to run against a database on another computer. `db:deploy` does not have this check, because deployments need it.

## Environment variables

[`.env.example`](.env.example) is the reference. Only the first three have no usable default.

| Variable | Used by | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | API, worker, migrations | – | PostgreSQL address. **Secret** |
| `JWT_SECRET` | API | – | Signs sign-in tokens, at least 32 characters. **Secret**. Changing it signs everyone out |
| `TEST_DATABASE_URL` | Tests | – | A separate database. Only needed for tests |
| `PORT` | API | `4000` | API port |
| `WORKER_PORT` | Worker | `4100` | Port of the worker's health check |
| `WEB_ORIGIN` | API | Render's address of the app, otherwise `http://localhost:5173` | Web addresses that may call the API, separated by commas |
| `WEB_DIR` | API | empty | Folder of the built website, relative to `apps/server`, if the API should serve it |
| `ENABLE_EVAL_API` | API | off | `true` turns on the evaluation endpoints |
| `EVAL_RATE_LIMIT` | API | `300` | Test boards per address in 15 minutes |
| `TRUST_PROXY` | API | `0` | Number of proxies in front of the API (0 to 9), for correct rate limits |
| `GEMINI_API_KEY` | API, worker | empty | Google Gemini key. **Secret**. Empty: AI features are off |
| `GEMINI_MODEL` | API, worker | `gemini-3.5-flash-lite` | Gemini model |
| `AI_IN_API` | API | off | `true` lets the API work on AI jobs, for hosting without the worker |
| `AI_USER_HOURLY_LIMIT` | API | `15` | AI requests per person and hour |
| `AI_DAILY_LIMIT` | API | `300` | AI requests by everyone in 24 hours |
| `AI_REQUESTS_PER_MINUTE` | API, worker | `10` | Requests to Gemini per minute and process |
| `AI_MAX_INPUT_CHARS` | API | `30000` | Most text in one AI request |
| `AI_MAX_OUTPUT_TOKENS` | API, worker | `6000` | Longest answer |
| `AI_TIMEOUT_SECONDS` | API, worker | `60` | Time limit of one request |

Two optional variables are not in `.env.example`. `VITE_API_URL` is only needed when the website is built for an API on another address. `PG_BIN` is PostgreSQL's program folder for `db:start` and `db:stop`; set it in the terminal, not in `.env`.

## Testing

The server and web tests need `TEST_DATABASE_URL`, with migrations applied. No test calls Gemini.

| Command | What it verifies | Database |
|---|---|---|
| `npm test -w @mirro/board` | Shared document, undo and delete rules, restore, AI proposals as edits | no |
| `npm test -w @mirro/ai` | Checks of AI answers, diagram layout, labels, and the Gemini client against a local stand-in | no |
| `npm test -w @mirro/server` | Sign-in, roles, sharing, live connections, forged edits, saving, snapshots, version history, comments and notifications, evaluation API, AI jobs, shutdown | yes |
| `npm test -w @mirro/web` | Canvas logic, and the browser's collaboration code against a real server | yes |
| `npm test -w @mirro/web -- six-users` | Six people on one board | yes |
| `npm run typecheck` | Types in all workspaces | no |
| `npm run bench -w @mirro/server` | Speed with 100, 2,000 and 10,000 objects. A measurement, not a test | yes |

In the last full run (26 December 2026, locally on Windows) all 785 tests passed with Node 24.24.0: 435 server, 216 web, 94 board and 40 AI. On a slow or busy computer some server tests can exceed their 20-second limit: in a run on 25 December, two did. Three server tests that depended on timing failed now and then on 26 December and were corrected; the complete server suite then passed twice in a row. Run the workspaces one after another, with little else open.

With Node 22.22.0, the server, board and AI tests, the type checks and the build of commit `8c2bbb1` passed too. **Run the web tests with Node 24:** 28 of the 160 it had then fail on Node 22.22, because its built-in WebSocket client doesn't report failed connection attempts as browsers do. The website itself runs in the browser and is not affected.

Browser checks in Microsoft Edge were run with separate scripts that are not part of this repository. On GitHub, [a workflow](.github/workflows/ci.yml) runs the type checks, the build and all test suites after every push.

## AI usage log

This log covers the AI inside Mirro: what it does, how it is controlled, and what was really tested.

### Model and features

All four features use **Google Gemini**, model `gemini-3.5-flash-lite`, through the `@google/genai` SDK. One job is one request. There are no automatic retries and no second model.

| Feature | Sent to Gemini | What comes back |
|---|---|---|
| Group sticky notes | The text of 2 to 100 selected notes | Groups with titles. Mirro builds the frames and places the notes |
| Text to diagram | A description of at most 2,000 characters | Steps and connections, at most 30 shapes. Mirro computes the layout |
| Board summary | The text on the board, up to the input limit | Summary, themes, decisions and action items |
| Critique | The text on the board, up to the input limit. No names of people | An overview and up to 12 points. Points about notes that don't exist lose that link |

### People stay in control

1. **Review:** an answer is checked and shown as a proposal. The board does not change.
2. **Apply:** only when an editor or owner applies it does it reach the board, as one ordinary edit that everyone sees.
3. **Undo:** `Ctrl+Z` takes it back in one step. Any editor can also use "Undo this AI change" later, even after a reload. Objects that someone has changed since are left alone.

### Key, limits and privacy

- **Key:** `GEMINI_API_KEY` is read only on the server. It is never sent to the browser, logged or committed.
- **Limits:** 15 requests per person and hour, 300 by everyone in 24 hours, 10 per minute and process, 30,000 characters per request, 6,000 tokens per answer, and 60 seconds.
- **Privacy:** the text used is sent to Google's free service, which may use it to improve its products. The AI panel says so before you ask. Requests ask Google not to store them. Do not use AI on confidential boards.

### Tests with the real Gemini

Six requests for the first three features, made by hand on 25 December 2026, with made-up content on small test boards. None failed or was repeated.

| Feature | Local run | Answer time | Tokens in / out | Live run on Render | Answer time |
|---|---|---|---|---|---|
| Group notes | 3 sensible groups from 12 notes; 1 unrelated note left out | 6.2 s | 302 / 66 | Worked | 2.8 s |
| Text to diagram | 7 shapes and 7 arrows, correct process. One "No" label was drawn at the wrong arrow; **fixed afterwards** | 4.6 s | 259 / 459 | Worked | 3.2 s |
| Board summary | The one decision and all 3 action items | 1.2 s | 338 / 210 | Worked, but **missed one action item** that had no owner | 1.4 s |

In both runs, applying, editing and undoing the results worked. The critique got one real request on 26 December 2026, from a local script with 8 made-up notes: after 3.6 s it named the contradicting launch dates, the duplicate, the unclear note and one risk that were in them. The first live request, on the same day, failed because Google answered that its service was overloaded (503); the panel said so and nothing changed. A later live request succeeded after 3.2 s.

**Not tested with the real Gemini:** large or messy boards, other languages, many people asking at once, and how much answers vary.

### Tests without Gemini

All automated tests use **scripted answers** or a stand-in for Google on the same computer. They never call Gemini and say nothing about the quality of its answers. They check roles, limits, wrong or broken answers, errors, diagram layout, applying, undoing, and that the key does not appear in error messages. Five browser checks of the AI features in Microsoft Edge used scripted answers too.

## AI development contribution

I planned and directed this project and used Claude Code as an assistant for coding, debugging, testing and documentation. I set the requirements for each step, decided how the features should behave, and reviewed the results.

### What I did not leave to AI, and why

**How the work was done**

| My decision | Why |
|---|---|
| **Work in phases.** I reviewed and approved each one before the next began | A mistake in the shared document would have spread into everything built on it |
| **Separate reviews before important commits**, without changing any code | Passing tests don't prove that the code is right |
| **Nothing went live before I had approved it** | People use the live site, so a person should be responsible for it |

**How the features behave**

| My decision | Why |
|---|---|
| **Undo must never destroy someone else's work.** I rejected the first version, in which undoing a new note could delete what another person had just typed in it | Losing a teammate's work is worse than an undo that does less |
| **A deliberate delete always wins**, even if a delayed edit arrives later | A deleted note that comes back by itself is confusing |
| **The server must not trust the browser.** I didn't accept that a changed client could remove another person's deletion | Hiding a button is not security |
| **Only the server's restore may bring back what others deleted** | Otherwise version history would be a way around the delete rule |
| **Old boards in a browser are never uploaded without asking** | They may be private, and it is the user's choice |
| **An edit counts as saved only once it is in the database** | "All changes saved" has to be true |
| **Cursors and drags stay out of the saved document** | They matter only for a moment and would make every board grow |
| **A frame takes along only what is completely inside it**, as one undo step | Things that merely touch the edge should not move by surprise |
| **Changes that a restore replaced are kept** until the user dismisses them | Going back to an old version must not silently cost someone their work |
| **Commenters and viewers can select an object, but not move it** | They need to point at what they are talking about |
| **AI results are shown first and applied by a person** | AI can be wrong, and the board belongs to the team |
| **A critique becomes a comment only if someone picks it**, and only once even if two people do | Otherwise the board fills up with remarks nobody asked for |
| **Voice recordings are not sent to Gemini or another service**, and the text can be corrected first | A voice is personal, and recognition makes mistakes |

**A problem I found by using the app:** a board shared by email appeared on the other person's dashboard only after a refresh. The dashboard now refreshes itself.

### Where AI helped, and what I had checked

- **Across the project:** Claude Code wrote much of the code from my requirements, including sign-in and roles, the canvas, comments, version history, voice notes and the deployment setup. I reviewed the results of each phase, and automated tests and checks on the live site covered the main features.
- **Collaboration code and its tests:** checked with six simulated people editing, undoing and disconnecting at random.
- **AI prompts and diagram layout:** tried with the real Gemini on made-up boards. That showed a "No" label at the wrong arrow, which was then fixed.
- **Still imperfect:** one real summary missed an action item, so a person reviews every AI result before it reaches the board.

### Where the app itself does not use AI

- **Permissions, merging, undo, saving and restoring** follow fixed rules, because they must give the same result every time.
- **Positions on the board:** Gemini names groups and steps, and ordinary code places them, so that shapes don't land on top of each other.
- **Changing the board:** the AI only proposes. A person decides.

## Deployment

The demo runs the branch `feat/realtime-collaboration` on two free services in Singapore.

| Service | Runs | Setup |
|---|---|---|
| [Render](https://render.com) Free | Website, API, live connection and AI jobs, as one web service | [`render.yaml`](render.yaml) |
| [Neon](https://neon.com) Free | PostgreSQL | Connection string stored as a secret on Render |

To deploy your own copy:

1. Create a Neon project and copy its **direct** connection string, the one without `-pooler`. Migrations need it.
2. On Render, create a Blueprint from the repository. It reads `render.yaml`. Change the `branch` there if yours is different.
3. Enter `DATABASE_URL` when Render asks for it. Render generates `JWT_SECRET` itself.
4. Enter `GEMINI_API_KEY` too, or leave it empty to go without the AI features. `render.yaml` sets `AI_IN_API=true`, so no worker is needed.
5. Start the deployment. The build installs packages, generates the Prisma client, builds the website and **applies new migrations** to `DATABASE_URL`.

Pushing does not deploy, because automatic deployment is off in `render.yaml`. Start later deployments by hand on Render.

`render.yaml` turns on the evaluation API and sets `TRUST_PROXY=3`, which was measured for the demo. For your own deployment, turn the evaluation API off unless you need it, and check that the proxy count fits.

**Limits of the free plans**

- Render's free app has 0.1 CPU and 512 MB of memory. It sleeps after 15 minutes without traffic, and waking up can take up to a minute. The server therefore visits its own public address every 5 minutes, which uses about 744 of the 750 free hours in a month.
- There is room for one app only, so the worker is not deployed. `AI_IN_API=true` replaces it.
- Neon's database sleeps when idle. Render's health check asks for a file instead of the database, so that it can.

## Security and permissions

The website hides what a role cannot do, but **the server decides**, for every request and every edit.

| | Viewer | Commenter | Editor | Owner |
|---|:-:|:-:|:-:|:-:|
| Open a board, follow live, show a cursor, read comments, be mentioned | ✓ | ✓ | ✓ | ✓ |
| Write comments, mention others | | ✓ | ✓ | ✓ |
| See versions, ask for an AI summary | | ✓ | ✓ | ✓ |
| Edit objects, undo, rename the board, ask for groups and diagrams | | | ✓ | ✓ |
| Save and restore versions | | | ✓ | ✓ |
| Manage members and share links, delete saved versions, delete the board | | | | ✓ |

- **Roles are read from the database** for every request and every saved batch of edits, never from the token. A lowered role takes effect on boards that are already open.
- **No edits in someone else's name:** the server records which user each editing session belongs to and refuses edits that act for another.
- **Comments and notifications:** only people who can open the board can be mentioned. Everyone sees only their own notifications, and none about boards they can no longer open.
- **Passwords** are stored as scrypt hashes. Changing a password ends all other sign-ins.
- **Rate limits** protect sign-in, registration, evaluation boards and AI requests.
- **The Gemini key stays on the server.** It is never sent to the browser or written to the logs. Board text is sent to Gemini as data, separate from the instructions, and every answer is checked before it can become a proposal.
- **Privacy of AI requests:** the text used is sent to Google Gemini's free service, which may use it to improve its products. The AI panel says so. Do not use AI on confidential boards.
- **Trade-off:** the sign-in token is kept in the browser's `localStorage`, so a script injected into the page could read it.

## Future improvements

None of this is built yet:

- Dropping only the refused edit instead of all unsaved ones
- Permanent removal of deleted objects
- Arrows that find their way around shapes
- Faster drawing of boards with far more than 2,000 objects
- Permanent use of several servers, with a message channel between them
- More templates, and recent activity on the dashboard
- Tests in Firefox, Safari and on phones
