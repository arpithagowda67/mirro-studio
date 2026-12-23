# Development status

Deadline: Sun 27 Dec 2026, 11:59 PM IST. Target: submit on the night of 26 Dec.

## Run it locally (Windows)

`mirro.cmd` runs a command with the project's own Node 24 from `.tools/`; the system Node is not used.

    .\mirro npm run db:start     # after each reboot
    .\mirro npm run dev          # web 5173, API 4000, worker 4100
    .\mirro npm test
    .\mirro npm run typecheck

On another machine: Node 22.12+, PostgreSQL, copy `.env.example` to `.env`, then
`npm install`, `npm run db:generate`, `npm run db:deploy`, `npm run dev`.

## Phases

- [x] 1. Foundation: monorepo, database schema and first migration, API/worker/web shells, health checks
- [x] 2. Auth, workspaces, boards, roles, share links
- [x] 3. Canvas (saved in each browser only until phases 4 and 5)
- [ ] 4. Realtime collaboration
- [ ] 5. Persistence, offline, version history
- [ ] 6. Comments, mentions, notifications
- [ ] 7. AI facilitator
- [ ] 8. Evaluation API, wider tests, 2,000-object performance
- [ ] 9. Docs, final regression, walkthrough practice
- [ ] 10. Deployment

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
- Not tested: real phones (including the on-screen keyboard), Firefox and Safari.

## Canvas (`apps/web/src/canvas`)

| File | Job |
|---|---|
| `types.ts`, `palette.ts` | What a canvas object and a change are; the seven colours |
| `changes.ts` | Applies, merges and reverses changes to single fields; stacking order |
| `geometry.ts`, `measure.ts` | Zoom, resize and overlap maths; the height that text needs |
| `store.ts` | Objects, selection, tool, view and undo/redo; the only place objects change |
| `storage.ts` | Reads, checks, saves and repairs the browser's copy of a board |
| `sync.ts` | Connects the store to storage and to other tabs; a Yjs provider can take its place |
| `gestures.ts`, `useGestures.ts` | What pointer input does; the DOM events that feed it |
| `useShortcuts.ts` | Keyboard |
| `ObjectView.tsx`, `SelectionLayer.tsx` | Draws objects; outlines and handles |
| `Toolbar.tsx`, `SelectionBar.tsx`, `ZoomControls.tsx` | Controls |
| `BoardCanvas.tsx`, `RecoveryScreen.tsx` | Puts it together; what to do when the saved copy is damaged |

## API (all under `/api`; all but register, login and health need `Authorization: Bearer <token>`)

| Endpoint | Who |
|---|---|
| POST `/auth/register`, `/auth/login` | anyone, rate limited |
| GET, PATCH `/me`; POST `/me/password` | yourself |
| GET, POST `/workspaces` | any user |
| GET `/workspaces/:id` | member |
| PATCH, DELETE `/workspaces/:id` | owner |
| POST `/workspaces/:id/members`; PATCH, DELETE `.../members/:userId` | owner (anyone may remove themselves) |
| POST `/workspaces/:id/boards` | editor |
| GET `/boards?q=&workspaceId=` | lists only boards you can open |
| GET `/boards/:id`, `/boards/:id/members` | viewer |
| PATCH `/boards/:id` | editor |
| DELETE `/boards/:id` | owner |
| POST `/boards/:id/members`; PATCH, DELETE `.../members/:userId` | owner |
| GET, POST `/boards/:id/share-links`; DELETE `.../share-links/:linkId` | owner |
| GET `/share/:token`; POST `/share/:token/join` | any user with the link |

## Not built yet

- The worker only has a health check; it does not process jobs until phase 7.
- Canvas objects are not sent to the server, so other people and other browsers don't see them.
  The server must check the editor role on every canvas write when phase 4 adds them.
- Arrows don't stay attached to shapes.
- Frames, which the contest API also lists, can't be created or drawn. No phase covers them yet.
  Saved objects of an unknown type are kept but not shown.
- Dashboard templates and recent activity.

## Decisions

- Prisma is pinned to 7.10.1 because npm's `latest` tag is an 8.0 release candidate.
- AI jobs live in Postgres; the API will wake the worker instead of the worker polling.
- AI edits store their inverse in `AiOperation`, because each browser's `Y.UndoManager` only tracks that browser's own edits.
- Roles are read from the database on every request and never stored in the token.
- Board role: workspace owner first, then the role on the board, then the workspace role (`apps/server/src/access.ts`).
- Outsiders get 404, members without enough rights get 403.
- The token is kept in `localStorage` and sent as a Bearer header, because the contest API needs Bearer tokens.
  The trade-off is that a script injected into the page could read it.

- Canvas objects are plain data with the contest API's type names (`sticky`, `rect`, `ellipse`, `text`, `connector`).
- A change names only the fields it sets, so edits to different fields of one object combine.
  If two tabs change the same field, the later save wins. Undo reverses only this tab's own fields.
  Phase 4 replaces undo and cancel with `Y.UndoManager`.
- Each save records the revision it was built on. If two tabs save at the same moment, the one whose work
  was replaced notices and saves it again.
- Local boards are stored per user and board. Signing out keeps them, because they are the only copy.
  The app never shows them to another user, but someone with access to the same browser profile could read them.
- Damaged data is never overwritten without a choice by the user, and the original is kept beside the new copy.

## Before deployment

- Set Express `trust proxy` for the chosen host, or the login rate limit will treat all visitors as one.
- Set a new `JWT_SECRET`, `WEB_ORIGIN` and `VITE_API_URL`; make the web host serve `index.html` for every route.
