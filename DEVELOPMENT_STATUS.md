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
- [ ] 2. Auth, workspaces, boards, roles, share links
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

## Not built yet

- The worker only has a health check; it does not process jobs until phase 7.
- No login, canvas or collaboration yet.

## Decisions

- Prisma is pinned to 7.10.1 because npm's `latest` tag is an 8.0 release candidate.
- AI jobs live in Postgres; the API will wake the worker instead of the worker polling.
- AI edits store their inverse in `AiOperation`, because each browser's `Y.UndoManager` only tracks that browser's own edits.
