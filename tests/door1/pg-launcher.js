// pg-launcher.js — run a real PostgreSQL via the `embedded-postgres` npm
// package (no system PostgreSQL / docker / sudo on this machine).
// CommonJS wrapper around the ESM package. Keeps running as a daemon:
// embedded-postgres stops the cluster when this process exits, so we
// stay alive on an interval and stop cleanly on SIGTERM/SIGINT.
//
// Config (fixed for the vault harness, see tests/vault/env.sh):
//   port 5433, user postgres, database dp2, data dir ./pgdata (persistent)
// Auth: `trust` on local connections — the README flow and e2e.js use
// password-less URLs (postgres://postgres@…, postgres://dp_ingest@…,
// psql -U postgres with no password), exactly like a local dev Postgres
// with trust in pg_hba.conf. Never use this launcher outside local tests.
process.umask(0o022); // the initdb pwfile must be readable by the postgres user
const path = require("path");
const fs = require("fs");
const { pathToFileURL } = require("url");

(async () => {
  // DEVIATION (forced by this VM, verified 2026-11-29): /home/hatch is a
  // root-only mount — no other uid can read anything under it, not even
  // world-readable files, and chown on it returns EPERM. Postgres refuses
  // to run as root, so the embedded-postgres child process (running as
  // the `postgres` user) can neither exec the binaries nor reach a data
  // dir under the workspace. start-local.sh therefore mirrors the
  // installed node_modules to /var/tmp/dim-door1-pg (tmpfs: chown and
  // cross-uid exec both work) and makes tests/door1/pgdata a symlink to
  // /var/tmp/dim-door1-pgdata. We import the package from the mirror and
  // hand Postgres the REAL path (realpath of the symlink), never a path
  // under /home/hatch.
  const mirror = "/var/tmp/dim-door1-pg/node_modules/embedded-postgres/dist/index.js";
  const { default: EmbeddedPostgres } = fs.existsSync(mirror)
    ? await import(pathToFileURL(mirror).href)
    : await import("embedded-postgres");
  const linkDir = path.join(__dirname, "pgdata");
  const dataDir = fs.existsSync(linkDir) ? fs.realpathSync(linkDir) : "/var/tmp/dim-door1-pgdata";
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: "postgres",
    password: "password", // unused under trust, required by the API
    port: 5433,
    persistent: true,
    authMethod: "trust",
    // This VM runs as root; Postgres refuses to run as root, so let the
    // package create/use a `postgres` system user for the binaries.
    createPostgresUser: true,
    autoRehydrateSymlinks: true,
    onLog: (m) => process.stdout.write(String(m)),
    onError: (m) => process.stderr.write(String(m) + "\n"),
  });

  if (!fs.existsSync(path.join(dataDir, "PG_VERSION"))) {
    console.log("[pg-launcher] initialising cluster in " + dataDir);
    await pg.initialise();
  }
  await pg.start();
  try {
    await pg.createDatabase("dp2");
    console.log("[pg-launcher] database dp2 created");
  } catch (e) {
    if (/already exists/i.test(e.message || "")) console.log("[pg-launcher] database dp2 already exists");
    else throw e;
  }
  console.log("[pg-launcher] PostgreSQL ready on :5433 (db dp2)");

  let stopping = false;
  const stop = async (sig) => {
    if (stopping) return; stopping = true;
    console.log("[pg-launcher] " + sig + " — stopping PostgreSQL");
    try { await pg.stop(); } catch (e) { console.error(e); }
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  setInterval(() => {}, 1 << 30); // stay alive; postgres is a child process
})().catch((e) => { console.error("[pg-launcher] FAILED", e); process.exit(1); });
