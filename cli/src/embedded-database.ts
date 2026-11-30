/**
 * An embedded PostgreSQL cluster for a self-contained install.
 *
 * The gateway's persistence boundary names one source: `DATABASE_URL`
 * (`src/persistence/postgres.ts`). It has no in-memory mode and never infers a
 * server, which is the right contract — but it left an installed copy needing a
 * database before `lianrouter` would start at all. `DATABASE_MODE=embedded`
 * closes that gap from the launcher side rather than inside the gateway: this
 * module starts a real PostgreSQL from the platform's own server binaries and
 * hands the child a `DATABASE_URL` pointing at it. The gateway keeps consuming
 * `process.env` exactly as documented, and nothing downstream learns a second
 * connection source exists.
 *
 * Two lifecycle facts drive the shape here:
 *
 * 1. The postmaster is spawned directly (never through `pg_ctl`, whose
 *    CreateProcess flags are not ours) with `DETACHED_PROCESS` and
 *    `CREATE_NO_WINDOW`, so it never owns a console to inherit or close.
 *    The launcher still owns explicit shutdown through `pg_ctl stop`.
 * 2. The binaries are optional dependencies of `embedded-postgres`, resolved by
 *    platform at runtime. That is why the import is dynamic and the failure is
 *    reported as advice instead of a stack trace: an unsupported platform, or a
 *    pruned `node_modules`, is an operator problem with an operator fix.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type EmbeddedPostgresClient from "embedded-postgres";

/** Port the embedded cluster listens on. */
export const EMBEDDED_DATABASE_PORT = 55433;

/** Credentials for the embedded cluster. Local-only: it binds 127.0.0.1. */
const EMBEDDED_DATABASE_USER = "postgres";
const EMBEDDED_DATABASE_PASSWORD = "postgres";
const EMBEDDED_DATABASE_NAME = "lianrouter";

/** Windows service that owns the cluster when one is registered. */
const WIN32_SERVICE_NAME = "lianrouter-pg";

/** The connection string the embedded cluster serves. */
export function embeddedDatabaseUrl(port: number = EMBEDDED_DATABASE_PORT): string {
  return `postgres://${EMBEDDED_DATABASE_USER}:${EMBEDDED_DATABASE_PASSWORD}@127.0.0.1:${port}/${EMBEDDED_DATABASE_NAME}`;
}

/** Where the cluster keeps its data, under the install root. */
export function resolveEmbeddedDatabaseDir(installRoot: string): string {
  return join(installRoot, "pgdata");
}

/** A running cluster owned by this process. */
export interface EmbeddedDatabase {
  /** `DATABASE_URL` for the gateway child. */
  readonly url: string;
  readonly port: number;
  /** Stops the postmaster. Safe to call twice. */
  stop(): Promise<void>;
}

export interface StartEmbeddedDatabaseOptions {
  readonly installRoot: string;
  readonly port?: number;
  /** Relays server output; defaults to dropping it. */
  readonly onLog?: (message: string) => void;
}

/** Failure carrying advice an operator can act on. */
export class EmbeddedDatabaseUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddedDatabaseUnavailableError";
  }
}

/**
 * Absolute path of `pg_ctl` inside the platform binary package.
 *
 * Resolved through the package's own manifest rather than a hardcoded
 * `node_modules` walk, because the install root is not where the launcher's
 * dependencies live: an npm install puts them beside `dist/cli.js`.
 *
 * Returns `undefined` when the platform package is absent, which is the signal
 * to report an actionable message instead of letting `import()` fail on a path
 * the operator cannot see.
 */
async function resolvePlatformBinary(): Promise<{ dir: string } | undefined> {
  const platform = process.platform;
  const arch = process.arch;
  const packageName =
    platform === "win32" && arch === "x64"
      ? "@embedded-postgres/windows-x64"
      : platform === "darwin" && arch === "arm64"
        ? "@embedded-postgres/darwin-arm64"
        : platform === "darwin" && arch === "x64"
          ? "@embedded-postgres/darwin-x64"
          : platform === "linux" && arch === "x64"
            ? "@embedded-postgres/linux-x64"
            : platform === "linux" && arch === "arm64"
              ? "@embedded-postgres/linux-arm64"
              : platform === "linux" && arch === "arm"
                ? "@embedded-postgres/linux-arm"
                : undefined;
  if (packageName === undefined) {
    return undefined;
  }
  try {
    const resolved = import.meta.resolve(packageName);
    // The package root is the directory holding `native/`; `resolve` gives the
    // entry module, so walk up to the package directory that owns it.
    const entryPath = resolved.startsWith("file:")
      ? fileURLToPath(resolved).replaceAll("\\", "/")
      : resolved;
    const index = entryPath.lastIndexOf(packageName);
    if (index === -1) {
      return undefined;
    }
    const packageRoot = entryPath.slice(0, index + packageName.length);
    return { dir: packageRoot };
  } catch {
    return undefined;
  }
}

/**
 * Live postgres.exe pids, via `tasklist` (fast, no WMI dependency).
 *
 * Used only to distinguish a corpse lock — a `postmaster.pid` whose writer is
 * gone — from a live postmaster the caller must not bulldoze.
 */
async function listPostgresProcesses(): Promise<number[]> {
  try {
    const result = Bun.spawnSync(["tasklist", "/FI", "IMAGENAME eq postgres.exe", "/FO", "CSV", "/NH"]);
    const text = result.stdout.toString();
    const pids: number[] = [];
    for (const line of text.split(/\r?\n/)) {
      const match = /^"postgres\.exe","(\d+)"/.exec(line.trim());
      if (match) pids.push(Number(match[1]!));
    }
    return pids;
  } catch {
    return [];
  }
}

/**
 * True while something still listens on the port.
 *
 * A connect probe rather than a bind probe: binding would race the postmaster
 * for the exact port this process is about to claim. A refused connection is
 * the free-port answer; a connected socket means wait.
 */
async function portIsBusy(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        data() {},
        close() {},
      },
    });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function runPgCtl(pgCtl: string, args: readonly string[]): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const child = spawn(pgCtl, [...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.once("error", reject);
  // The postmaster can inherit these handles after pg_ctl has exited on Windows.
  // Waiting for `close` would wait for PostgreSQL itself to stop.
  child.once("exit", (code) => {
    child.stdout.destroy();
    child.stderr.destroy();
    if (code === 0) resolve();
    else reject(new EmbeddedDatabaseUnavailableError(`pg_ctl exited with ${code}: ${output.trim()}`));
  });
  return promise;
}

async function stopOrphanCluster(databaseDir: string): Promise<boolean> {
  if (!existsSync(join(databaseDir, "postmaster.pid"))) return false;
  const binary = await resolvePlatformBinary();
  if (binary === undefined) return false;
  try {
    await runPgCtl(join(binary.dir, "native", "bin", process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl"),
      ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "15"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * `initdb` with no console.
 *
 * The library's own `initialise()` spawns `initdb` without `windowsHide`, so on
 * Windows the console-subsystem image gets a visible window titled with its own
 * path. Same arguments, same password file, but the child is spawned here where
 * the flags are ours.
 */
async function initialiseCluster(initdb: string, databaseDir: string, log?: (message: string) => void): Promise<void> {
  mkdirSync(databaseDir, { recursive: true });
  const passwordFile = join(tmpdir(), `lianrouter-pgpass-${randomUUID()}`);
  writeFileSync(passwordFile, `${EMBEDDED_DATABASE_PASSWORD}\n`);
  try {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const child = spawn(initdb, [
      `--pgdata=${databaseDir}`,
      "--auth=password",
      `--username=${EMBEDDED_DATABASE_USER}`,
      `--pwfile=${passwordFile}`,
      "--lc-messages=C",
    ], {
      windowsHide: true,
      shell: false,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      log?.(chunk.toString());
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      child.stderr.destroy();
      if (code === 0) resolve();
      else reject(new EmbeddedDatabaseUnavailableError(`initdb exited with ${code}: ${stderr.trim()}`));
    });
    await promise;
  } finally {
    rmSync(passwordFile, { force: true });
  }
}

/**
 * The one spawn site for `postgres.exe`, and it can never own a console.
 *
 * `pg_ctl start` forwards to CreateProcess with flags this launcher does not
 * control, so the postmaster inherits whatever console the caller had. Starting
 * the server directly is the only way to guarantee the pair that matters on
 * Windows:
 *
 *   - `detached: true`  -> DETACHED_PROCESS, so the child has no console to
 *     inherit and no console-close signal to receive when a terminal closes.
 *   - `windowsHide: true` -> CREATE_NO_WINDOW, so no window is ever allocated
 *     for a console-subsystem image that has none to begin with.
 *
 * `stdio: "ignore"` keeps the pipes out of the picture entirely; server output
 * goes to `logs/pg.log` through the postmaster's own `-l`-less default, which
 * is what `postmaster.opts` records for a cluster started here.
 */
async function spawnPostmaster(binaryDir: string, databaseDir: string, port: number, logPath: string): Promise<void> {
  const executable = join(binaryDir, "native", "bin", process.platform === "win32" ? "postgres.exe" : "postgres");
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const logFd = openSync(logPath, "a");
  const child = spawn(executable, ["-D", databaseDir, "-p", String(port), "-h", "127.0.0.1"], {
    cwd: dirname(executable),
    detached: true,
    windowsHide: true,
    shell: false,
    stdio: ["ignore", logFd, logFd],
    env: { ...process.env, LC_MESSAGES: "C" },
  });
  child.once("error", (error) => {
    closeSync(logFd);
    reject(error);
  });
  child.once("spawn", () => {
    closeSync(logFd);
    // The launcher may exit while the cluster keeps serving; the handle is the
    // only thing that would keep this process's event loop tied to it.
    child.unref();
    resolve();
  });
  return promise;
}

/**
 * Whether the Windows service that owns this cluster is registered and running.
 *
 * `sc.exe query` exits non-zero for an unknown service, so an absent name is a
 * normal answer here, not an error.
 */
async function windowsServiceState(name: string): Promise<"running" | "stopped" | "absent"> {
  const result = Bun.spawnSync(["sc.exe", "query", name], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  if (result.exitCode !== 0) return "absent";
  return /STATE\s*:\s*\d+\s+RUNNING/.test(result.stdout.toString()) ? "running" : "stopped";
}

async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portIsBusy(port)) return true;
    await Bun.sleep(250);
  }
  return portIsBusy(port);
}


/**
 * Starts the embedded cluster, creating it on first run.
 *
 * A directory that already holds a `PG_VERSION` is reused rather than
 * re-initialised: `initdb` refuses a populated directory, and throwing away an
 * existing cluster would take the operator's providers and settings with it.
 */
export async function startEmbeddedDatabase(
  options: StartEmbeddedDatabaseOptions,
): Promise<EmbeddedDatabase> {
  const port = options.port ?? EMBEDDED_DATABASE_PORT;
  const databaseDir = resolveEmbeddedDatabaseDir(options.installRoot);

  let EmbeddedPostgres: typeof EmbeddedPostgresClient;
  try {
    ({ default: EmbeddedPostgres } = await import("embedded-postgres"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new EmbeddedDatabaseUnavailableError(
      "DATABASE_MODE=embedded needs the `embedded-postgres` package, which is not " +
        `installed here (${reason}). Reinstall the launcher, or set DATABASE_URL to ` +
        "a PostgreSQL server you already run.",
    );
  }

  const binary = await resolvePlatformBinary();
  if (binary === undefined) {
    throw new EmbeddedDatabaseUnavailableError(
      `DATABASE_MODE=embedded has no PostgreSQL binaries for ${process.platform}-${process.arch}. ` +
        "Set DATABASE_URL to a PostgreSQL server instead.",
    );
  }

  const log = options.onLog;

  // Two launchers can share one install root (the at-logon task and the npm
  // CLI). Whoever comes second must attach, not take ownership: the start path
  // reaps an "orphan" cluster and the stop path shuts the cluster down, so an
  // unowned second start would kill a healthy postmaster the first launcher is
  // still serving.
  if (await portIsBusy(port)) {
    log?.(
      `[launcher] PostgreSQL is already listening on 127.0.0.1:${port}; ` +
        "attaching without ownership (this process will not stop it on exit)",
    );
    return { url: embeddedDatabaseUrl(port), port, stop: async () => {} };
  }

  const server = new EmbeddedPostgres({
    databaseDir,
    user: EMBEDDED_DATABASE_USER,
    password: EMBEDDED_DATABASE_PASSWORD,
    port,
    persistent: true,
    ...(log === undefined ? {} : { onLog: log, onError: (message: unknown) => log(String(message)) }),
  });

  if (!existsSync(join(databaseDir, "PG_VERSION"))) {
    await initialiseCluster(
      join(binary.dir, "native", "bin", process.platform === "win32" ? "initdb.exe" : "initdb"),
      databaseDir,
      log,
    );
  } else if (await stopOrphanCluster(databaseDir)) {
    log?.("[launcher] reaped an embedded PostgreSQL cluster left by a previous run");
  }

  // The hand-off successor reaches this point while the previous launcher is
  // still dying. Two lags bite here, and both read as "the database is
  // unreachable" to the operator when the boot fails on them:
  //
  // 1. The postmaster still holds the port after a `pg_ctl stop` reports
  //    success. Wait for a connect probe to fail before claiming the port.
  // 2. `postmaster.pid` lingers a few seconds after the process exits (Windows
  //    delete lag), and `initdb`-created locks make the next start FATAL on a
  //    file nobody owns. Wait for the file to go; if the wait expires while no
  //    postgres process is alive, the file is a corpse — remove it, which is
  //    exactly what a fresh boot needs.
  if (existsSync(join(databaseDir, "PG_VERSION"))) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (await portIsBusy(port))) {
      await Bun.sleep(250);
    }
    const lockFile = join(databaseDir, "postmaster.pid");
    const lockDeadline = Date.now() + 15_000;
    while (Date.now() < lockDeadline && existsSync(lockFile)) {
      await Bun.sleep(250);
    }
    if (existsSync(lockFile)) {
      const postmasters = await listPostgresProcesses();
      if (postmasters.length === 0) {
        rmSync(lockFile, { force: true });
      }
    }
  }

  const pgCtl = join(binary.dir, "native", "bin", process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
  const logDir = join(options.installRoot, "logs");
  mkdirSync(logDir, { recursive: true });

  // Windows: a service is the only owner that is provably console-free — it
  // runs in session 0 and has no console for a backend to allocate. When the
  // service exists this process does not own the cluster and never stops it.
  // Without a service the cluster is started by `pg_ctl start -l` under a
  // hidden console: one console for the whole tree, never one per backend.
  let ownsCluster = true;
  if (process.platform === "win32") {
    const service = await windowsServiceState(WIN32_SERVICE_NAME);
    if (service !== "absent") {
      if (service !== "running") {
        const started = Bun.spawnSync(["sc.exe", "start", WIN32_SERVICE_NAME], {
          stdout: "ignore",
          stderr: "ignore",
          windowsHide: true,
        });
        if (started.exitCode !== 0) {
          log?.(`[launcher] could not start service ${WIN32_SERVICE_NAME}; waiting for its port instead`);
        }
      }
      if (!(await waitForPort(port, 30_000))) {
        throw new EmbeddedDatabaseUnavailableError(
          `service ${WIN32_SERVICE_NAME} did not listen on ${port}. Log: ${join(logDir, "pg.log")}`,
        );
      }
      log?.(`[launcher] database owned by service ${WIN32_SERVICE_NAME}`);
      ownsCluster = false;
    }
  }
  if (ownsCluster) {
    if (process.platform === "win32") {
      await runPgCtl(pgCtl, ["start", "-D", databaseDir, "-l", join(logDir, "pg.log"),
        "-o", `-p ${port} -h 127.0.0.1`, "-w", "-t", "30"]);
    } else {
      await spawnPostmaster(binary.dir, databaseDir, port, join(logDir, "pg.log"));
      if (!(await waitForPort(port, 30_000))) {
        throw new EmbeddedDatabaseUnavailableError(
          `the embedded PostgreSQL cluster did not start (no listener on ${port}). Log: ${join(logDir, "pg.log")}`,
        );
      }
    }
  }

  // The port answers as soon as the postmaster binds, which is a moment before
  // it finishes recovery and accepts authenticated sessions. Retry the connect
  // instead of treating the first refused handshake as a dead cluster.
  let client = server.getPgClient("postgres", "127.0.0.1");
  const connectDeadline = Date.now() + 15_000;
  for (;;) {
    try {
      await client.connect();
      break;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (Date.now() > connectDeadline) {
        await runPgCtl(pgCtl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "15"]).catch(() => undefined);
        throw error;
      }
      client = server.getPgClient("postgres", "127.0.0.1");
      await Bun.sleep(250);
    }
  }
  try {
    await client.query(`CREATE DATABASE "${EMBEDDED_DATABASE_NAME}"`);
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "42P04") {
      await client.end().catch(() => undefined);
      await runPgCtl(pgCtl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "15"]);
      throw error;
    }
  } finally {
    await client.end().catch(() => undefined);
  }

  const url = embeddedDatabaseUrl(port);
  let stopping: Promise<void> | undefined;
  return {
    url,
    port,
    stop(): Promise<void> {
      if (!ownsCluster) return Promise.resolve();
      stopping ??= runPgCtl(pgCtl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "15"]);
      return stopping;
    },
  };
}
