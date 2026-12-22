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
- [ ] 3. Canvas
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
- No canvas or collaboration yet; the board page shows a placeholder.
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

## Before deployment

- Set Express `trust proxy` for the chosen host, or the login rate limit will treat all visitors as one.
- Set a new `JWT_SECRET`, `WEB_ORIGIN` and `VITE_API_URL`; make the web host serve `index.html` for every route.
