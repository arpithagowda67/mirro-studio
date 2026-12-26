# Mirro architecture

This document describes how Mirro works and why. For features and setup, see [README.md](README.md).

It describes the code on the branch `main` as of 26 December 2026:

| Status | Parts |
|---|---|
| **Implemented and deployed** | Everything except the parts below, including version history and restore, the faster [opening of a board](#opening-a-board), and [comments, mentions and notifications](#comments-mentions-and-notifications) |
| **Planned or limited** | [Section 16](#16-limitations-and-future-improvements) |

## Contents

1. [System overview](#1-system-overview)
2. [High-level architecture](#2-high-level-architecture)
3. [Monorepo structure](#3-monorepo-structure)
4. [Frontend and board rendering](#4-frontend-and-board-rendering)
5. [Backend API](#5-backend-api)
6. [Data model](#6-data-model)
7. [Shared document and collaboration](#7-shared-document-and-collaboration)
8. [Live connection and persistence](#8-live-connection-and-persistence)
9. [Version history and restore](#9-version-history-and-restore)
10. [Authentication and authorization](#10-authentication-and-authorization)
11. [AI](#11-ai)
12. [Evaluation API](#12-evaluation-api)
13. [Error handling and recovery](#13-error-handling-and-recovery)
14. [Testing strategy](#14-testing-strategy)
15. [Deployment](#15-deployment)
16. [Limitations and future improvements](#16-limitations-and-future-improvements)

## 1. System overview

Mirro is a shared whiteboard. Every open tab holds a copy of the board as a [Yjs](https://github.com/yjs/yjs) document, a data structure (CRDT) whose copies end up the same once they have received the same changes. The server is the authority: it checks and saves every change before anyone else sees it.

Four decisions shape the design:

| Decision | Reason |
|---|---|
| **Save first, then share** | Nobody sees an edit that may still be refused or lost. "All changes saved" means that the edits are in PostgreSQL |
| **One path for all edits** | Edits from browsers, API requests, imports, restores and applied AI proposals all go through the board's room on the server |
| **The server never trusts the browser** | Roles, authorship and content are checked for every saved batch |
| **AI only proposes** | The AI code cannot write to a board. A person applies a proposal as an ordinary edit |

## 2. High-level architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (apps/web)"]
    UI["React canvas"] <--> Store["Zustand store"]
    Store <--> Doc["Yjs document (packages/board)"]
  end

  subgraph Server["Server process (apps/server)"]
    API["Express API"]
    WS["WebSocket gateway /api/live"]
    Room["Room: one per open board"]
    Runner["AI runner, if AI_IN_API=true"]
    API --> Room
    WS <--> Room
    API -- "wakes" --> Runner
  end

  Worker["AI worker (apps/worker), optional"]
  DB[("PostgreSQL")]
  Gemini["Google Gemini"]

  Doc <-- "edits, presence" --> WS
  UI -- "HTTPS, JSON" --> API
  API --> DB
  Room --> DB
  Runner --> DB
  Runner --> Gemini
  Worker --> DB
  Worker --> Gemini
```

The runner lives either in the API or in the worker. Locally, `npm run dev` starts the worker. The hosted demo has no worker and uses `AI_IN_API=true`.

## 3. Monorepo structure

npm workspaces, all in TypeScript, for Node.js 22.22 or newer (developed and deployed with 24.24.0). The server, worker and packages run directly from source with `tsx`. Only the website is built.

```text
apps/
  web/        Browser app (Vite)
  server/     HTTP API and live connection; bench/ holds the benchmark
  worker/     Optional process for AI jobs
packages/
  board/      Shared document, undo, restore, AI plans, live messages
  ai/         Gemini client, tasks, layout, job runner, settings
  db/         Prisma schema, migrations, client
scripts/      Local database start and stop; guard against remote databases
render.yaml   Hosting configuration
```

| Package | Depends on | Used by |
|---|---|---|
| `@mirro/board` | Yjs | web, server, ai |
| `@mirro/db` | Prisma | server, worker, ai |
| `@mirro/ai` | board, db, `@google/genai` | server, worker |

Browser and server share the rules in `@mirro/board`, so both read and change a document in the same way.

## 4. Frontend and board rendering

The app uses React with React Router. Pages cover sign-in, the dashboard, workspaces, settings, share links and the board.

### State on a board

| Module in `apps/web/src/canvas` | Responsibility |
|---|---|
| `live.ts` | One live board: Yjs document, WebSocket, reconnecting, unsaved and refused edits |
| `openEarly.ts` | Starts connecting before the rest of the app |
| `openBoards.ts` | Keeps a board connected after its page is left, until everything is saved |
| `store.ts` | Zustand store: objects, selection, tool, viewport and the change in progress |
| `connectCanvas.ts` | Connects the store to a live board |
| `presence.ts` | Sends and receives cursors, selections and drags |
| `gestures.ts`, `useGestures.ts`, `useShortcuts.ts` | Pointer and keyboard input |
| `versions.ts`, `HistoryPanel.tsx` | Version list, preview and restore |
| `comments.ts`, `CommentsPanel.tsx` | Comments and the names after an @. The bell is `components/NotificationBell.tsx` |
| `recovery.ts` | Unsaved changes that a restore replaced |
| `ai.ts`, `AiPanel.tsx` | AI requests, review, applying and undoing |

### Drawing

- Objects are **DOM elements** inside one container that is moved and scaled with a CSS transform. There is no `<canvas>` element.
- Below 40% zoom, sticky notes are drawn without their shadow. Thousands of shadows were what made panning slow.
- Only objects on or near the screen are rendered. The list is worked out again after panning about one 200-pixel tile, not on every frame.
- Objects keep their identity when nothing about them changed, so React can skip them.
- Frames lie behind all other objects. Others are ordered by `z`, then by ID, so every browser draws the same order.
- The limit of this approach is a zoomed-out view with thousands of visible objects.

### Editing

A drag is shown locally while it lasts and written to the document once, when it ends. Typing is written as it happens. Edits made within 40 ms are sent together.

### Opening a board

> **Live** since 25 December 2026, with commit `5dc318d`.

Until commit `8c2bbb1`, each step waited for the one before: page → profile → board details → live connection → loading the board → sending it uncompressed. On Render, setting up the live connection alone takes about half a second. Now the steps overlap:

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as Server
  par
    B->>S: open the live connection
  and
    B->>S: GET /api/boards/:id
    S->>S: check the token and role, then start loading the board
  and
    B->>S: GET /api/me
  end
  B->>S: join (token, unzips)
  S->>S: check the token and role, take in newer edits
  S-->>B: joined (zipped), then the board
```

- **Connecting early:** `openEarly.ts` runs before React. The user's ID is read from the token only to find the right data in this browser. The server still checks the token and the role for every request and every connection.
- **Loading in advance:** after the role check, the details request makes the board's room load it. Joining checks access again and takes in edits saved since, so nobody sees an old state or a board they may not see. If loading in advance fails, joining loads the board as before.
- **Compression:** only the first message with the board is compressed with gzip, from 16 KB, and only if the browser says it can unpack it. 2,000 short notes shrink from 584 to about 138 KB. Live edits are sent as before. Messages that arrive while the browser unpacks wait their turn, and a damaged one leads to a new connection.
- **Less repeated work:** on the first delivery, the browser no longer encodes the board again for a listener that ignores it, and reads each object once instead of twice.

**Measured on the live service:** median time of seven visits until every object is painted and the page responds, before and after the deployment (`8c2bbb1` → `5dc318d`). Same boards of sticky notes, in headless Edge on one computer in India, with the server awake.

| Objects | First visit, before → after | Return visit, before → after |
|---|---|---|
| 1 | 1.73 → 1.36 s | 1.15 → 0.85 s |
| 500 | 2.60 → 1.44 s | 1.52 → 0.93 s |
| 2,000 | 2.77 → **1.71 s** | 2.23 → **1.44 s** |

From the open connection to the arrival of the board, 2,000 objects took 624 → 464 ms on first visits and 607 → 491 ms on return visits. The answer with the board's details did not get faster (128 → 148 ms, within the usual variation).

**The target of 2 seconds with 2,000 objects is met by the medians, not guaranteed.** One of the seven first visits took 3.05 s, the others 1.6 to 1.9 s. Network, device and a server that has to wake up can all add time.

## 5. Backend API

`apps/server` is one Node.js process with an HTTP server and a WebSocket server on the same port.

Requests pass through these steps in order: security headers (Helmet), CORS, the website's files if `WEB_DIR` is set, JSON parsing (1 MB; 6 MB for imports), public routes, authentication, the other routes, and the error handler. Zod validates request bodies.

Every endpoint of the API, and the live connection at `/api/live`, is under `/api`. With `WEB_DIR` set, the same server answers other paths with the website. The optional worker is a separate process with one address of its own: `GET /health` on port 4100.

The role is the lowest one that is allowed.

| Endpoint | Role |
|---|---|
| `GET /api/health` | public; `503` if the database can't be reached |
| `POST /api/auth/register`, `POST /api/auth/login` | public, rate limited |
| `POST /api/auth/demo` | public, rate limited; makes a guest without a password who owns a sample board |
| `GET /api/me`, `PATCH /api/me`, `POST /api/me/password` | signed in |
| `GET /api/workspaces`, `POST /api/workspaces` | signed in |
| `GET /api/workspaces/:id` | workspace member |
| `PATCH`, `DELETE /api/workspaces/:id` | workspace owner |
| `POST /api/workspaces/:id/members`, `PATCH`, `DELETE …/members/:userId` | workspace owner; members may remove themselves |
| `POST /api/workspaces/:id/boards` | workspace editor |
| `GET /api/boards` | signed in; lists only boards the user can open |
| `GET /api/boards/:id`, `GET /api/boards/:id/members` | viewer |
| `PATCH /api/boards/:id` | editor |
| `DELETE /api/boards/:id` | owner |
| `POST /api/boards/:id/members`, `PATCH`, `DELETE …/members/:userId` | owner |
| `GET`, `POST /api/boards/:id/share-links`, `DELETE …/share-links/:linkId` | owner |
| `GET /api/share/:token`, `POST /api/share/:token/join` | signed in, with the link |
| `POST /api/boards/:id/import` | editor |
| `GET /api/boards/:id/versions`, `GET …/versions/:versionId` | commenter |
| `POST /api/boards/:id/versions`, `POST …/versions/:versionId/restore` | editor |
| `DELETE /api/boards/:id/versions/:versionId` | owner; only versions saved by hand |
| `GET /api/boards/:id/comments` | viewer |
| `POST /api/boards/:id/comments` | commenter |
| `PATCH`, `DELETE /api/boards/:id/comments/:commentId` | commenter, for their own comments; every commenter may resolve, and the owner may delete any |
| `GET /api/notifications`, `POST /api/notifications/read` | signed in; only the user's own |
| `GET /api/boards/:id/ai/jobs`, `GET …/ai/jobs/:jobId` | viewer |
| `POST /api/boards/:id/ai/jobs` | commenter for a summary or critique, otherwise editor |

`import` takes over boards from an early version of the app that kept them only in the browser. It never happens without the user's confirmation. The endpoints of [section 12](#12-evaluation-api) are added only if they are turned on.

### Comments, mentions and notifications

> **Live** since 26 December 2026. It needed no migration, because its tables have existed since the first one.

Comments are rows in PostgreSQL, **not part of the shared document**. So undo and restoring a version don't touch them, and people who may not edit can still write them (`apps/server/src/boards/comments.ts`, `apps/server/src/notifications.ts`).

```mermaid
sequenceDiagram
  participant A as Author
  participant S as Server
  participant O as Others on the board
  A->>S: POST comments (id, objectId or parentId, body, mentions)
  S->>S: check the role, and that the object is on the board
  S->>S: one transaction: lock and check access, save comment, mentions and notifications
  S-->>A: 201 with the comment
  S-->>O: "comments" (nothing else in it)
  O->>S: GET comments, GET notifications
```

| Request | Body | Answer |
|---|---|---|
| `GET /api/boards/:id/comments` | – | The latest 500, oldest first |
| `POST /api/boards/:id/comments` | `id` (UUID chosen by the browser), `body` (up to 2,000 characters), `objectId`, `parentId` (the comment it answers) and `mentions` (up to 20 user IDs), all optional | `201`; `200` if this comment already exists |
| `PATCH /api/boards/:id/comments/:commentId` | `body` (author only) or `resolved` (first comment of a thread only) | `200` |
| `DELETE /api/boards/:id/comments/:commentId` | – | `204`; `409` if others have replied and the user isn't the owner |
| `GET /api/notifications` | – | The latest 50 and the number of unread ones |
| `POST /api/notifications/read` | `ids`, or nothing for all of them | `204` |

- **All or nothing:** the access of the author and of everyone mentioned is locked and checked in the transaction that saves. If one of them can't open the board, the answer is `422` and nothing is posted.
- **Repeating is safe:** the same `id` again returns the comment that exists. With someone else's `id` the answer is `409`.
- **Threads** have one level: a reply to a reply joins the same thread. A reply takes over the object of its thread, whatever the request says, and stays possible after that object was deleted. The comment it answers must be on the same board, otherwise the answer is `404`.
- **Resolving** hides a thread until someone reopens it or replies. It doesn't count as an edit, and editing notifies nobody again.
- **Objects:** an object that isn't on this board, or was deleted, gives `404`. Later deletion keeps the comment; the browser then shows "Object deleted".
- **Live:** the message says only that there is something new. What it is comes through the API, which checks access. Tabs opened before this existed don't announce `hearsComments` when they join and are not told, because they would mistake the message for another one.
- **Notifications** are made for mentions, and for a reply to everyone who has written in the thread. Someone who is also mentioned gets only the mention, someone who has lost access gets nothing, and the author is never told. Those of a board that the user can't open are neither listed, counted nor marked as read.
- **The bell** asks when the open board hears of a comment, when a tab becomes visible, and every 30 seconds while it is visible. A visible tab therefore keeps the free server and its database awake.
- **Selecting:** people who may not edit have only the hand tool. A click without a drag selects an object for them; everything that would change it is still refused in the browser's store and on the server.

## 6. Data model

PostgreSQL through Prisma (`packages/db/prisma/schema.prisma`).

```mermaid
erDiagram
  User ||--o{ WorkspaceMember : "has role in"
  Workspace ||--o{ WorkspaceMember : has
  Workspace ||--o{ Board : contains
  User ||--o{ BoardMember : "has role on"
  Board ||--o{ BoardMember : has
  Board ||--o{ ShareLink : has
  Board ||--o{ BoardUpdate : "edits"
  Board ||--o{ BoardSnapshot : "compacted state"
  Board ||--o{ BoardSession : "editing sessions"
  User ||--o{ BoardSession : owns
  Board ||--o{ BoardVersion : "history"
  Board ||--o{ AiJob : has
  User |o--o{ AiJob : requests
  Board ||--o{ Comment : has
  User ||--o{ Comment : writes
  Comment ||--o{ Mention : names
  User ||--o{ Mention : "is named in"
  Comment |o--o{ Notification : causes
  User ||--o{ Notification : receives
  User |o--o{ Board : created
  User |o--o{ BoardVersion : "saved or restored"
```

| Table | Content |
|---|---|
| `User` | Account, password hash and `tokenVersion`, which ends old sign-ins |
| `Workspace`, `WorkspaceMember` | Workspaces and the roles in them |
| `Board`, `BoardMember` | Boards and roles on single boards |
| `ShareLink` | Token, role and time of revocation |
| `BoardUpdate` | Saved Yjs updates, in order |
| `BoardSnapshot` | The whole Yjs document up to one update |
| `BoardSession` | Which user each Yjs session belongs to |
| `BoardVersion` | Versions that people see and restore |
| `Comment`, `Mention` | Comments on a board or one of its objects, and whom they mention |
| `Notification` | Who is told about which comment, and when they read it |
| `AiJob` | AI requests, progress and proposals |
| `AiUsage` | Accepted AI requests, for the limits. It has no relations, so deleting a board or account doesn't give requests back |

`AiOperation` exists in the schema, **but no code uses it**, so the diagram leaves it out.

| Migration | Adds |
|---|---|
| `20261222000000_init` | The first set of tables |
| `20261222010000_token_version` | `User.tokenVersion` |
| `20261223000000_board_sessions` | `BoardSession` |
| `20261225000000_ai_usage` | `AiUsage` |
| `20261226000000_version_history` | Version kinds and further columns of `BoardVersion` |

## 7. Shared document and collaboration

### Structure

```text
objects: Y.Map   object ID → Y.Map of fields (type, x, y, w, h, z, color, text as Y.Text, marks)
edits:   Y.Map   object ID → Y.Map of session → number of edits
```

Every field is an entry of its own, so changes to different fields of one object combine. Text is a `Y.Text`, so two people can type in one note. If two people change any other field at once, Yjs keeps one value, the same everywhere.

### Deleting and undoing

Objects are never erased from the document, only marked. Yjs would otherwise discard late changes to them without anyone noticing.

| Rule | How it works |
|---|---|
| **Delete wins** | Each session sets its own mark, `deletedBy:<session>`. No later edit brings the object back. Only the deleter's undo removes the mark, or a restore on the server |
| **Undoing a creation gives way** | The object is hidden, but stays if someone else has edited it. So undo can't destroy work its author hadn't received |
| **Undo covers only your own edits** | It uses `Y.UndoManager` with extra rules, and never overwrites a field that someone changed later |

The undo history is in memory only and is lost on reload. The cost of marking instead of erasing is that a document never shrinks.

### Lifecycle of an edit

```mermaid
sequenceDiagram
  participant A as Browser A
  participant R as Room on the server
  participant DB as PostgreSQL
  participant B as Browser B

  A->>R: join (token, board, state vector)
  R->>DB: check the role, load the board if needed
  R-->>A: joined (role, state vector) and the missing updates
  Note over A: the edit shows at once in A's own document
  A->>R: Yjs update (binary)
  R->>DB: begin, lock the board, read roles
  R->>R: apply and check content and authorship
  R->>DB: insert updates, commit
  R-->>B: Yjs update
  R-->>A: saved (count)
  Note over A: "All changes saved"
```

## 8. Live connection and persistence

### Messages

All message types and close codes are defined in `packages/board/src/protocol.ts`. Text messages are JSON. Every binary message is one Yjs update.

| Message | From | Meaning |
|---|---|---|
| `join` | browser | Token, board, state vector, and whether this tab understands `restored`. It must come first, within 10 seconds |
| `joined` | server | The role, the server's state vector and the latest restore |
| binary | both | An edit |
| `saved` | server | The first `count` updates of this connection are in the database |
| `role` | server | The user's role changed |
| `restored` | server | The board was restored; the update that shows it comes next |
| `presence` | browser | The user's own cursor, selection and drag |
| `people` | server | The same of the others |

### Rooms

A `Room` (`apps/server/src/live/room.ts`) holds one open board and works through one task at a time. Between two tasks, its document holds exactly what is in the database. Updates that arrive while a batch is being saved form the next batch.

For each batch, one transaction:

1. takes a PostgreSQL advisory lock for the board,
2. loads updates that another server process may have saved,
3. reads the current roles of the authors, with row locks,
4. applies and checks every update,
5. stores what is new.

Only after the commit do the others get the updates and the authors get `saved`.

### Checks on every update

- The author may edit and is still signed in.
- The update doesn't erase or replace shared objects, and nothing it builds on is missing.
- It acts only for sessions that belong to its author.
- Every changed object makes sense: valid numbers, a known colour, text of at most 50,000 characters.

### Presence

Cursors, selections and drags are kept in memory and never saved. A browser sends them at most every 50 ms, and only what changed. The server combines them in the same way. Drags of more than 100 objects are shown when they end. A browser that falls behind gets no presence until it has caught up.

### Snapshots

A board is loaded from its newest intact snapshot and the updates after it. After 500 saved updates, the room makes a new snapshot:

1. A separate thread loads the encoded document, and the result must equal the original.
2. The snapshot is stored with a SHA-256 checksum.
3. Updates are removed only when **two** intact snapshots contain them.

If the newest snapshot is damaged, the one before it and the remaining updates still give the whole board. If the board can't be put together completely, it doesn't open. It is never shown in part.

Snapshots are internal and separate from the versions of the next section.

## 9. Version history and restore

> **Live** since 25 December 2026, with commit `8c2bbb1`.

### Versions

A version holds the visible objects at one moment as compressed JSON behind a SHA-256 checksum. A damaged version is refused and doesn't affect the board.

| Kind | Made | Kept per board |
|---|---|---|
| `AUTO` | Only if the board has changed since the latest version: while people edit, once that version is 10 minutes old; when the last person leaves, once it is 2 minutes old | 40, the oldest go first |
| `MANUAL` | By an editor, with an optional name | 20, only an owner deletes them |
| `BEFORE_RESTORE` | By every restore that changes something, in the same transaction | 10, the oldest go first |

There is no schedule in the background. If the server stops early, the version is made when the board is next opened, once the latest one is 10 minutes old.

### A restore is a new edit

It doesn't rewind the document. It compares the board with the version and writes the differences as one new edit on top. Objects keep their IDs, objects that are not in the version are marked as deleted, and deleted ones return. This is the only code that may remove other people's deletion marks, and it runs only on the server.

```mermaid
sequenceDiagram
  participant E as Editor's browser
  participant API as API
  participant R as Room
  participant DB as PostgreSQL
  participant O as Everyone on the board

  E->>API: POST …/versions/:id/restore (restoreId)
  API->>DB: check the role, the ID and the version's size, load it
  API->>R: restore, in turn with all edits
  R->>DB: check the role again
  alt more than 3,000 different objects together
    R-->>E: 413, nothing changed
  else the board already looks like the version
    R-->>E: 200, no new version
  else within the limit
    R->>R: prepare in small steps, with pauses
    R->>R: check the result
    R->>DB: one transaction: lock, role, no newer edits, "before" version, update
    alt committed
      R-->>O: restored, then the update
      R-->>E: 200 (beforeId)
      Note over O: undo starts afresh in every tab
    else failed
      R->>DB: load the board again
      R-->>E: error, others stay connected
    end
  end
```

### Safety properties

| Property | How |
|---|---|
| **All or nothing** | The "before" version and the restored board are saved in one transaction |
| **Reversible** | Restoring the "before" version brings back the board as it was |
| **Safe to repeat** | The browser chooses the restore's ID. A second request with the same ID changes nothing |
| **Tried once** | The server doesn't repeat a failed restore, which would block the board again |
| **Bounded** | At most 3,000 different objects in the board and version together (`RESTORE_LIMIT`) |

**Why 3,000?** Everyone's edits wait while a restore runs, and a browser reconnects if an edit isn't confirmed for 15 seconds. With the CPU limited to a tenth of a core, like Render Free, restores of 2,990 objects took 6.6 to 11.4 seconds in four runs on one computer with a local database. On the live service, restores that changed every object took 1.2 to 1.5 seconds with 500 objects and 2.2 to 2.8 seconds with 2,000, measured twice each. Restores close to the limit were not measured there.

### Unsaved edits that meet a restore

- New objects made offline stay. Edits of an object that the restore removed don't bring it back.
- If both sides changed the same field, Yjs keeps one of the values. Text is the exception: words typed meanwhile can remain before or after the restored text.
- If what the user had was replaced, the browser stores a **recovery report** with text, position, size, colour and order in `localStorage`, per user and board. It stays until the user dismisses it or deletes the board.
- From the report, the user can copy the text or put a change back as one undo step. If the object is still there, its lost fields come back. If the restore removed it, it becomes a new object with the same content, but on top of all others instead of at its old place in the order. Nothing comes back by itself.
- If the browser can't store a report, it is kept in the tab and the user is warned.

### Tabs from before this feature

An old tab doesn't understand `restored`, and its undo history would no longer fit. After a restore, the server sends it a view-only role, saves what it had already made, and closes it with a code that makes it load the board again.

## 10. Authentication and authorization

### Signing in

- Passwords are hashed with scrypt (N=16384, r=8, p=5) and a random salt.
- Tokens are JWTs signed with HS256 and valid for 24 hours; those from the evaluation API for 7 days. When one ends, an open page signs out by itself and says why. They hold the user's ID and `tokenVersion`, **not a role**.
- Every request reads the user from the database. A password change raises `tokenVersion`, which ends all other sign-ins.
- An unknown email address takes as long as a wrong password, so the response time of a sign-in doesn't show whether an account exists. Registration does say when an address is already in use.
- Sign-in, registration and password changes together are limited to 30 attempts per IP address in 15 minutes.

### Roles

`OWNER > EDITOR > COMMENTER > VIEWER`. The role on a board is:

1. `OWNER` for owners of the workspace,
2. otherwise the role on the board, if there is one,
3. otherwise the role in the workspace,
4. otherwise no access.

The rules are in `apps/server/src/access.ts`. People without access get `404`, so they don't learn that a board exists. Members with too low a role get `403`.

### Enforcement on open boards

- Roles are read inside the transaction that saves an edit. Row locks make changes of existing roles wait for it.
- Routes that change access update or close the affected connections before they answer, in turn with the edits. So on one server, no edit is saved after a lowered role was confirmed. A check every 30 seconds covers anything else.
- WebSocket connections from web pages of other origins are refused.

### Authorship

Deletion marks and edit counts name a Yjs session, which a changed client could forge. The server therefore records the first user to write with each session in `BoardSession`, and refuses updates that act for someone else's session.

## 11. AI

### Job lifecycle

```mermaid
flowchart TD
  A["User asks in the AI panel"] --> B{"Signed in, role, input<br/>and limits fine?"}
  B -- "no" --> X["400, 401, 403, 404, 409, 429 or 503"]
  B -- "yes" --> C["PENDING: job and usage saved"]
  C -- "runner claims it" --> D["PROCESSING: one request to Gemini"]
  C -- "waited 5 minutes" --> F
  D -- "error, timeout or unusable answer" --> F["FAILED with a message"]
  D -- "answer checked" --> E["COMPLETED: proposal stored"]
  E --> G{"Person reviews it"}
  G -- "ignores it" --> H["Board unchanged"]
  G -- "applies it" --> I["One ordinary edit through the room"]
  I --> J["Undo with Ctrl+Z, or<br/>Undo this AI change by any editor"]
```

1. The API checks the request, reads the text from the board, and stores an `AiJob` and an `AiUsage` row in one transaction.
2. A runner claims the job. A conditional update makes sure that only one runner gets it. The worker looks for jobs every second. Inside the API, a new job wakes the runner.
3. The runner sends one request to Gemini, checks the answer and stores a proposal.
4. The panel asks for the status every 1.5 seconds while a job is active.

### Operations

| Type | Sent to Gemini | Checked and built by Mirro's own code |
|---|---|---|
| `CLUSTER` | The selected notes' text with short references | Unknown and repeated references are dropped. One titled frame per group, with the notes moved into it |
| `DIAGRAM` | The user's description, at most 2,000 characters | At most 30 shapes, arrows only between existing shapes. The layout of shapes, arrows and labels is computed, not generated |
| `SUMMARY` | The text on the board in reading order, up to the limit | An owner or deadline is kept only if that text is on the board. The result says how much of the board was read |

`CLUSTER` and `DIAGRAM` need an editor, `SUMMARY` and `CRITIQUE` a commenter.

### Review before applying

A proposal is a `BoardPlan` (`packages/board/src/plan.ts`): objects to add and objects to move. The panel shows it, and nothing happens until an editor applies it from their canvas. It is then checked and saved like any edit.

The IDs of added objects name the job. So any editor can take the change back later, also after a reload. Objects that someone has edited or moved since are left alone.

### Gemini integration

`packages/ai/src/gemini.ts` uses Google's `@google/genai` SDK and its Interactions API, with a JSON schema for the answer.

- **One job is one request.** The SDK's own retries and automatic continuation are turned off, because both use up quota.
- Requests ask Google not to store them (`store: false`).
- There is no second model or provider to fall back to.

### Limits and security

| Limit | Default |
|---|---|
| Requests per person and hour | 15 |
| Requests by everyone in 24 hours | 300 |
| Requests to Gemini per minute and process | 10 |
| Active jobs per person and board | 1; the same request again returns the same job |
| Input | 30,000 characters |
| Answer | 6,000 tokens, 60 seconds |

- The key is read only on the server. It is not logged, and of Google's errors only the status is.
- Board text is sent as data, apart from the instructions, and the instructions say not to follow commands in it. This lowers the risk of prompt injection but can't exclude it. The real protection is that an answer can only become a checked proposal.
- Google may use text sent to its free service to improve its products. The panel says so.

## 12. Evaluation API

These endpoints are for the contest's automated tests (`apps/server/src/boards/evaluation.ts`). They exist only with `ENABLE_EVAL_API=true`. Otherwise the server has no such routes.

| Endpoint | Role | Answer |
|---|---|---|
| `POST /api/eval/session` | public, rate limited | `201` with `board_id`, `owner_token`, `editor_token`, `commenter_token`, `viewer_token` |
| `GET /api/boards/:id/objects` | viewer | `200` with `{"objects": [{id, type, x, y, w, h, text, color, z}]}`, back to front |
| `POST /api/boards/:id/objects` | editor | `201` with `{"id"}` |
| `PATCH /api/boards/:id/objects/:objectId` | editor | `200` with the whole object |

- **Types:** `sticky`, `text`, `rect`, `ellipse`, `connector`, `frame`. **Colours:** `yellow`, `orange`, `pink`, `purple`, `blue`, `green`, `slate`.
- Only `type` is required for a new object. Position, size, colour and text have defaults.
- `z` may be from -1,000,000 to 1,000,000. Without it, a new object goes on top.
- Requests go through the board's room, so open browsers see the changes at once. The answer comes after the commit.
- `POST` is not idempotent: sending it again creates a second object.
- Test users can't sign in with a password. Test boards are not cleaned up.

Example in PowerShell, with the API running locally and `ENABLE_EVAL_API=true`:

```powershell
$api = "http://localhost:4000/api"
$s = Invoke-RestMethod -Method Post "$api/eval/session"
$auth = @{ Authorization = "Bearer $($s.editor_token)" }
$note = @{ type = "sticky"; x = 100; y = 80; text = "Hello" } | ConvertTo-Json
Invoke-RestMethod -Method Post "$api/boards/$($s.board_id)/objects" -Headers $auth -ContentType "application/json" -Body $note
(Invoke-RestMethod "$api/boards/$($s.board_id)/objects" -Headers $auth).objects
```

## 13. Error handling and recovery

### API errors

Errors are JSON: `{"error": "message"}`, with `details` for invalid input. Unexpected errors are logged and answered with a general `500` message. Database details are never sent.

| Status | Meaning |
|---|---|
| `400` | Invalid request |
| `401` | Not signed in |
| `403`, `404` | Role too low; not found or no access |
| `409` | Conflict, such as an active AI job, or edits saved by another server during a restore |
| `413`, `422` | Too large; can't be used, such as a damaged version |
| `429` | A usage limit was reached |
| `503` | A board couldn't be loaded or saved, the server is restarting, or AI isn't set up. Database failures in other routes give `500`, except in the health check |

### Live connection

| Situation | What happens |
|---|---|
| Connection lost | Editing goes on in the open tab. It reconnects with growing pauses and sends unconfirmed edits again. Yjs ignores what the server already has |
| Database error while saving | The room closes with `1013`. Everyone reconnects to a fresh room, which loads what was really saved |
| Edit refused (`4400`, `4403`, `4409`, `4410`, `4422`) | The browser drops its document, loads the server's, explains this and offers the lost text |
| Signed out (`4401`) or no access (`4404`) | The board closes with an explanation. Unsaved text can be copied |
| Restore failed | Only the person who asked gets an error, and the room reloads the board. If the database can't be reached for that either, everyone reconnects |
| Snapshot or automatic version failed | Logged and tried again later. The edits themselves are saved |

### AI jobs

A job that a stopped process left behind is marked as failed after the time limit plus one minute. It is not repeated automatically, because the first try may have used quota.

### Stopping the server

On `SIGTERM`, the server refuses new work, answers requests that have begun (at most 5 seconds) and saves edits that have arrived (at most 14 seconds). It then closes the connections with `1012`, so browsers reconnect. After 25 seconds the process ends in any case. Anything unconfirmed is still in the open tabs and is sent again.

During a deployment, the old and new process can overlap. The advisory lock and the reload of newer updates keep them consistent.

## 14. Testing strategy

Tests use Vitest. Server and web tests run against a real PostgreSQL and real WebSockets, because most risks lie in the interplay of transactions, connections and merging.

| Suite | Focus | Tests |
|---|---|---|
| `packages/board` | Document, undo and delete rules, restore, plans | 94 |
| `packages/ai` | Answer checks, layout, one request per job, errors | 40 |
| `apps/server` | Permissions, forged updates, saving, overlapping servers, snapshots, versions, evaluation API, AI jobs, opening a board, comments and notifications, demo guests, shutdown | 435 |
| `apps/web` | Canvas logic; browser code against a real server; six people; restores with offline edits; opening large boards; mentions, and selecting without the right to edit; edits left by closed tabs; arrows, export and templates | 216 |

All 785 passed in the last full local run on 26 December 2026, with Node 24.24.0. In a run on 25 December, two server tests exceeded their 20-second limit on the busy computer; they passed when repeated. The web tests need Node 24, see [README.md](README.md#testing).

Tests cover all three version limits: 40 automatic, 20 manual and 10 made before restores. The intervals are tested with shortened times.

- **Failures are caused on purpose:** database triggers that reject or delay writes, cut and silent connections, killed server processes, and damaged snapshots and versions.
- **Randomized collaboration:** simulated people edit, undo, delete and disconnect. Afterwards all copies and the database must be the same.
- **AI is scripted.** No automated test calls Gemini. A few requests with the real model were made by hand, on small boards.

A GitHub workflow (`.github/workflows/ci.yml`) runs the type checks, the build and all suites after every push.

**Not covered:** the browser checks in Edge used scripts outside this repository. Firefox, Safari, real phones and load from many separate networks are untested.

## 15. Deployment

```mermaid
flowchart LR
  U["Browsers"] -- "HTTPS and WebSocket" --> P["Render's proxies"]
  subgraph Render["Render Free, Singapore"]
    P --> S["One Node.js process:<br/>website, API, live connection, AI runner"]
  end
  S --> N[("Neon PostgreSQL Free, Singapore")]
  S --> G["Google Gemini"]
```

[`render.yaml`](render.yaml) describes the web service. It is deployed by hand from the branch `feat/realtime-collaboration`, which is kept at the same commit as `main`. All five migrations are applied to the live database.

| Aspect | Configuration |
|---|---|
| Build | `npm ci`, generate the Prisma client, build the website, apply migrations |
| Start | Node.js directly, without npm, so that it receives the stop signal. Heap limit 400 MB |
| Website | Served by the API from `WEB_DIR`, so one address is enough |
| Deployments | Started by hand; a push doesn't deploy |
| Health check | A static file, so that it doesn't keep the database awake |
| Secrets | `DATABASE_URL` and `GEMINI_API_KEY` are entered on Render, `JWT_SECRET` is generated there |
| AI | `AI_IN_API=true`, so the API works on the AI jobs |
| Proxies | `TRUST_PROXY=3`, measured on the live service |

**Consequences of this setup**

- **Migrations must be additive.** They run while the old version still serves people.
- **CPU is the tightest resource:** 0.1 CPU and 512 MB of memory. This shapes the restore limit and the use of small steps.
- **Sleep:** after 15 minutes without traffic the app stops. The next visitor waits up to a minute.
- **One process:** the live connection works across two overlapping processes during a deployment, but is not meant to run on several permanently. Presence isn't shared between them, and people who only watch see the other server's edits up to 5 seconds late.

## 16. Limitations and future improvements

| Limitation today | Possible improvement |
|---|---|
| Unsent edits of a closed tab wait until the board is opened again in the same browser | A service worker that sends them, and opens boards without a connection |
| A refused edit takes that tab's other unsaved edits with it | Keep edits as separate steps and leave out only the refused one |
| Deleted content stays in the document, which never shrinks | Server-side removal after a waiting period |
| Opening a board with 2,000 objects can take more than 2 seconds, although the measured medians are below | Draw objects in a cheaper way when zoomed far out |
| Restores of at most 3,000 objects | More CPU, or a cheaper comparison |
| Very large single edits can exceed the 10-second transaction limit on a small server | Split them, or prepare them outside the transaction as restores do |
| 40 automatic versions may cover only a short time if people come and go often | Thin out older versions instead of deleting the oldest |
| An object whose creation was undone can return through a late edit, even after a restore | A stricter rule for restored boards |
| One server process | A message channel between servers, and shared presence |
| Drawing many thousands of visible objects takes long. Below 40% zoom, notes have no shadow, which raised panning with 2,000 visible objects from about 18 to 45–60 frames per second | Simplified objects when zoomed out, or canvas rendering |
| Arrows follow the shapes they touch, but are straight | Route them around shapes |
| The bell looks every 30 seconds outside the open board | A live connection for each person, not only for each board |
| The sign-in token is in `localStorage` | Cookies that scripts can't read, next to Bearer tokens for the API |
