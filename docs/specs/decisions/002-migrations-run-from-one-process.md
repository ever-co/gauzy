# ADR 002 — Database migrations can run from one dedicated process per release

**Status**: Accepted
**Date**: 2026-12-10
**Deciders**: platform maintainers

## Context

The API and the worker run the pending TypeORM migrations when they boot (`migrationsRun`).
That is the right default for a single process and for the desktop apps. It fails for a
deployment where several processes share one database:

- **Every replica migrates.** Replicas, the worker and any second deployment of the same
  image (Ever Gauzy and Ever Teams run the same API against one database) all start a
  migration run. The migration run lock makes them run one after the other, but a Postgres
  process waiting for that lock inside `SELECT pg_advisory_lock(...)` held a snapshot, and
  `CREATE INDEX CONCURRENTLY` in the lock holder waits for every older snapshot. Postgres
  reported a deadlock, failed the index build and left an invalid index; the run failed, the
  waiting process took the lock and met the same deadlock against the first one. On
  2026-12-09 two booting API processes repeated this for 90 minutes; the index builds they
  wrote to the WAL filled the database disks.
- **A migration runs inside a startup probe.** A long data migration runs in whichever pod
  holds the lock, and the orchestrator restarts that pod when its startup deadline passes
  (2026-09-22), in the middle of the migration.

## Decision

1. **`DB_MIGRATIONS_RUN`** (default `true`) decides whether a process runs the pending
   migrations when it boots. Unset or `true` keeps the behaviour every installation has
   today. `false` turns boot-time migrations off in the API and the worker. Any other value
   is refused at boot, so a typo never reads as "migrate". `DB_SYNCHRONIZE=true` still
   means "no migrations", whatever the flag says.
2. **A process started with `DB_MIGRATIONS_RUN=false` waits at boot** until the database
   holds every migration its build knows, then starts. It never serves from a schema older
   than its code, in whatever order the deployments and the migration run start. The wait
   is one short read every five seconds. Between two reads the process holds no
   transaction and no snapshot, so it does not hold up the index builds of the migration
   run. Its connection pool stays open and can keep an idle connection, which counts
   against the connection limit of the database or of a pooler in front of it: leave room
   for the migration run, or connect the run straight to the primary. A build that knows
   only migrations the database has already recorded does not wait; that is the usual
   rollback, but a rollback build with a plugin migration the database never got waits
   for it like any other build. `DB_MIGRATIONS_WAIT=false` skips the wait.
3. **The migration CLI is compiled into the API build** as `migration.js` beside
   `main.js`, so the production image can run it:

    ```bash
    node migration.js migration:run       # apply everything that is pending
    node migration.js migration:pending   # list what is pending, run nothing
    ```

    `migration:run` says what is pending, logs each migration when its `up()` starts and
    when it finishes (with its duration), lists what it applied and exits `0` once everything
    is applied, also when nothing was pending. It exits `1` on a failure, and so does an
    unknown or missing command.
    `migration:pending` exits `2` when migrations are pending.

4. **The Postgres run lock no longer waits inside a statement.** A process that finds the
   lock taken asks again with `pg_try_advisory_lock` every second. Between two tries its
   session is idle, in no transaction and with no snapshot, so it cannot block or deadlock
   the holder's concurrent index builds. MySQL (`GET_LOCK`) and SQLite (no lock) are
   unchanged. This also protects installations that keep migrating at boot.

## How to deploy with it

Run the migrations from exactly one place per release, before the new processes start:

| Where            | How                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kubernetes       | A `Job` on the API image with `command: ["node", "migration.js", "migration:run"]` that runs before the Deployments roll (an Argo CD `PreSync` hook, a Helm `pre-upgrade` hook, or a pipeline step). Set `DB_MIGRATIONS_RUN=false` on the API and worker Deployments. Give the Job no startup probe and a generous `activeDeadlineSeconds`; do not let it retry on its own (`backoffLimit: 0`). |
| Docker Compose   | `docker compose run --rm api node migration.js migration:run`, then `docker compose up -d` with `DB_MIGRATIONS_RUN=false`.                                                                                                                                                                                                                                                                      |
| From the sources | `yarn migration:run` (unchanged). After a build: `node dist/apps/api/migration.js migration:run`.                                                                                                                                                                                                                                                                                               |

Rules that keep it safe:

- **Give the migration run the API's whole environment, not only the database settings.**
  It loads the same configuration as the API. A production build checks its secrets while
  it loads (`JWT_SECRET`, `JWT_REFRESH_TOKEN_SECRET`, `JWT_VERIFICATION_TOKEN_SECRET`,
  `EXPRESS_SESSION_SECRET`) and refuses to start without them, the migration CLI included.
  On Kubernetes, give the Job the environment of the API Deployment: the same `env`
  entries and the same `envFrom` sources, with the secrets they refer to.
- **Give the migration run every plugin switch that any process sharing the database
  turns on.** A plugin's migrations are known only to a process that loads the plugin, and
  plugins load by environment variable (`GAUZY_INBOX_ENABLED`, `ZITADEL_ENABLED`, …). A
  process that knows a migration the run did not apply waits at boot and names it in its
  log.
- **A failed run keeps the migrations it applied.** Each migration commits on its own, so
  the migrations before the failing one stay in place. The new processes keep waiting and
  the old ones keep serving, now against a partly migrated schema: check that the running
  release works with it (it does when migrations are backward compatible). The failing
  migration can also leave part of its own work behind: a migration that runs outside a
  transaction (`transaction = false`: a concurrent index build, a fill committed in
  batches) keeps what it committed on every database, for example an invalid index after
  a failed `CREATE INDEX CONCURRENTLY`, and on MySQL every DDL statement commits by
  itself. Look at what it left before running it again. Fix the cause, then run
  `migration:run` again.
- **Rolling back the application** needs no migration step when the migrations are
  backward compatible: the older build has nothing pending and boots. `migration:revert`
  reverts the last migration only and is a manual, deliberate step.

## Consequences

- Nothing changes for an installation that sets neither variable.
- A deployment that sets `DB_MIGRATIONS_RUN=false` must run `migration:run` once per
  release; otherwise its new processes wait at boot, saying what they wait for.
- The API build has a second entry point (`apps/api/src/migration.ts`); the Docker image
  check `test -f migration.js` fails the build if it ever goes missing.
- `apps/mcp-auth` reads the same connection options and therefore the same flag; it
  registers no migrations, so it neither migrates nor waits.
