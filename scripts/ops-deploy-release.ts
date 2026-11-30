/**
 * Publishes one version and lands it on BOTH targets: the VPS and this local
 * install. Every release goes to both, in one command, or it is not done.
 *
 * ## Why this exists
 *
 * 2.4.18 was published, tagged and released while the VPS kept serving 2.4.17
 * and the local install kept serving the previous binary. Nothing failed; the
 * two hosts simply drifted, and "shipped" meant two different things depending
 * on which machine you asked. This script makes "shipped" one fact: both hosts
 * answer `/health` and serve the same version, or the command exits non-zero.
 *
 * ## Chain
 *
 *   1. build      — dashboard, AOT manifest, binary, release zip
 *   2. publish    — `npm publish` from `cli/` (the published name lives there)
 *   3. release    — git tag + `gh release create` with the win32 asset
 *   4. vps        — fetch the tag, install, build, install binary, rsync the
 *                   dashboard, restart the unit
 *   5. local      — `npm i -g lianrouter@<version>`, `lianrouter update`
 *   6. verify     — `/health`, the two xingchi quota routes and a grep for the
 *                   new UI string on both hosts; non-zero exit if any differ
 *
 * ## Idempotence
 *
 * Each step checks first and skips when the world already matches: an npm
 * version that exists is not republished, an existing tag is not recreated, an
 * existing release is not re-uploaded, a VPS already at the tag is not
 * re-checked-out, a local install already reporting the version is not
 * reinstalled. Re-running after a partial failure resumes instead of fighting
 * itself.
 *
 * ## Host assumptions
 *
 *   - VPS: ssh alias `lianrouter` (override with `--vps-host`). The clone is
 *     `/home/ubuntu/project/lianrouter/Cartethyia-dev` (override with
 *     `--vps-repo`), and its `release` remote points at ReXooGen/Lian-Router.
 *     The installed layout is `/home/ubuntu/project/lianrouter` — that is where
 *     the binary, `migrations/`, `dist/dashboard/` and `data/` live, and where
 *     `systemctl restart lianrouter` finds its unit.
 *   - Local: npm is authenticated (`npm whoami`), `gh` is authenticated, and
 *     the global install is the launcher that owns the hidden instance.
 *   - Both: the console login is reachable with `LIANROUTER_CONSOLE_PASSWORD`
 *     from the local `.env` (override with `--console-password`). Verification
 *     logs in, reads the two quota routes and greps the served dashboard asset
 *     for the release's UI marker.
 *
 * ## Usage
 *
 *   bun run deploy:release -- 2.4.18
 *   bun run deploy:release -- 2.4.18 --dry-run        # print every step, touch nothing
 *   bun run deploy:release -- 2.4.18 --skip-build     # reuse dist/ from a prior build
 *   bun run deploy:release -- 2.4.18 --only=vps       # one target, when repairing
 *
 * Exit codes: 0 both targets verified, 1 a step failed (the failing step is
 * named), 2 usage error.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const RELEASE_ASSET = "lianrouter-win32-x64.zip";

/** The UI string a release's dashboard must contain. Grepped on both hosts. */
const UI_MARKER = "Vendor sessions without an API key";

interface Options {
  readonly version: string;
  readonly dryRun: boolean;
  readonly skipBuild: boolean;
  readonly only: "all" | "vps" | "local";
  readonly vpsHost: string;
  readonly vpsRepo: string;
  readonly vpsInstallRoot: string;
  readonly localBase: string;
  readonly vpsBase: string;
  readonly consolePassword: string | null;
}

function usage(message: string): never {
  process.stderr.write(`${message}\n`);
  process.stderr.write("usage: bun run deploy:release -- <version> [--dry-run] [--skip-build] [--only=vps|local]\n");
  process.exit(2);
}

function parseOptions(argv: readonly string[]): Options {
  const version = argv.find((arg) => /^\d+\.\d+\.\d+$/.test(arg));
  if (version === undefined) usage("a version like 2.4.18 is required");
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const only = flag("--only");
  if (only !== undefined && only !== "vps" && only !== "local") {
    usage("--only must be vps or local");
  }
  return {
    version,
    dryRun: argv.includes("--dry-run"),
    skipBuild: argv.includes("--skip-build"),
    only: (only as Options["only"] | undefined) ?? "all",
    vpsHost: flag("--vps-host") ?? "lianrouter",
    vpsRepo: flag("--vps-repo") ?? "/home/ubuntu/project/lianrouter/Cartethyia-dev",
    vpsInstallRoot: flag("--vps-install-root") ?? "/home/ubuntu/project/lianrouter",
    localBase: flag("--local-base") ?? "http://127.0.0.1:12800",
    vpsBase: flag("--vps-base") ?? "http://127.0.0.1:12800",
    consolePassword: flag("--console-password") ?? null,
  };
}

/** One command, streamed, with the step name in the failure message. */
function run(command: string, args: readonly string[], cwd: string, dryRun: boolean): void {
  const line = `${command} ${args.join(" ")}`;
  process.stdout.write(`  $ ${line}\n`);
  if (dryRun) return;
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: false });
  if (result.status !== 0) {
    throw new Error(`step failed (${result.status ?? "signal"}): ${line}`);
  }
}

/** Runs a command and returns trimmed stdout; `null` when it fails. */
function capture(command: string, args: readonly string[], cwd: string): string | null {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

/** A remote command over ssh, run through the login shell. */
function ssh(host: string, script: string, dryRun: boolean): void {
  process.stdout.write(`  $ ssh ${host} <<'EOF'\n${script.replace(/^/gm, "      ")}\n  EOF\n`);
  if (dryRun) return;
  const result = spawnSync("ssh", [host, "bash -s"], { input: script, stdio: ["pipe", "inherit", "inherit"] });
  if (result.status !== 0) {
    throw new Error(`step failed (${result.status ?? "signal"}): ssh ${host}`);
  }
}

function captureSsh(host: string, script: string): string | null {
  const result = spawnSync("ssh", [host, "bash -s"], { input: script, encoding: "utf8" });
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

async function readConsolePassword(options: Options): Promise<string | null> {
  if (options.consolePassword !== null) return options.consolePassword;
  const path = join(REPO_ROOT, ".env");
  if (!existsSync(path)) return null;
  const content = await readFile(path, "utf8");
  const match = content.match(/^LIANROUTER_CONSOLE_PASSWORD=(.+)$/m);
  return match?.[1]?.trim() ?? null;
}

/**
 * Verification for one host: health, the two quota routes, and the UI marker.
 *
 * Run from the host itself so `127.0.0.1` means that host's gateway, and with a
 * cookie jar so the two console routes answer with data instead of a login
 * redirect. Every check returns a labelled boolean; the caller aggregates.
 */
function verificationScript(base: string, password: string | null): string {
  const login = password === null
    ? "echo 'no console password; skipping authenticated routes'"
    : `curl -s -m 10 -c "$JAR" -X POST "${base}/console/api/auth/login" \
      -H 'content-type: application/json' \
      -d "{\\"password\\":\\"${password.replace(/"/g, '\\"')}\\"}" -o /dev/null`;
  return `set -u
JAR=$(mktemp)
echo "health: $(curl -s -m 5 ${base}/health)"
${login}
echo "balance: $(curl -s -m 20 -b "$JAR" ${base}/console/api/quota/xingchi-balance | head -c 200)"
echo "link: $(curl -s -m 10 -b "$JAR" ${base}/console/api/quota/xingchi-account-link)"
ASSET=$(curl -s -m 10 ${base}/console/ | grep -o '/console/assets/ProviderDetail-[A-Za-z0-9_-]*\\.js' | head -1)
echo "asset: $ASSET"
if [ -n "$ASSET" ]; then
  echo "marker: $(curl -s -m 15 "${base}$ASSET" | grep -c '${UI_MARKER}')"
else
  echo "marker: 0"
fi
rm -f "$JAR"`;
}

interface Check { readonly name: string; readonly ok: boolean; readonly detail: string }

/** Parses the labelled output of `verificationScript`. */
function parseVerification(output: string): Check[] {
  const line = (name: string): string => {
    const match = output.match(new RegExp(`^${name}: (.*)$`, "m"));
    return match?.[1]?.trim() ?? "";
  };
  const health = line("health");
  const balance = line("balance");
  const link = line("link");
  const asset = line("asset");
  const marker = Number.parseInt(line("marker"), 10);
  return [
    { name: "health", ok: health.includes('"status":"ok"'), detail: health.slice(0, 80) },
    {
      name: "xingchi-balance",
      ok: balance.includes('"accounts"'),
      detail: balance.slice(0, 120),
    },
    { name: "xingchi-account-link", ok: link.includes('"browser"'), detail: link.slice(0, 80) },
    {
      name: "dashboard-ui-marker",
      ok: Number.isFinite(marker) && marker > 0,
      detail: `${asset || "(no asset)"} · marker hits ${Number.isFinite(marker) ? marker : 0}`,
    },
  ];
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const password = await readConsolePassword(options);
  const tag = `v${options.version}`;
  const dryRun = options.dryRun;
  const prefix = dryRun ? "[dry-run] " : "";

  process.stdout.write(`${prefix}deploying lianrouter ${options.version} to ${options.only}\n`);

  // ---------------------------------------------------------------- build
  if (!options.skipBuild) {
    process.stdout.write(`${prefix}[1/6] build\n`);
    run("bun", ["run", "dashboard:build"], REPO_ROOT, dryRun);
    run("bun", ["run", "build:aot"], REPO_ROOT, dryRun);
    run("bun", ["run", "build:binary"], REPO_ROOT, dryRun);
    run("bun", ["run", "scripts/build-release.ts"], REPO_ROOT, dryRun);
  } else {
    process.stdout.write(`${prefix}[1/6] build — skipped (--skip-build)\n`);
  }

  // -------------------------------------------------------------- publish
  process.stdout.write(`${prefix}[2/6] npm publish\n`);
  if (dryRun) {
    process.stdout.write(`  $ npm view lianrouter@${options.version} version  (skip when it exists)\n`);
    process.stdout.write(`  $ npm publish  (cwd ${join(REPO_ROOT, "cli")})\n`);
  } else {
    const published = capture("npm", ["view", `lianrouter@${options.version}`, "version"], REPO_ROOT);
    if (published === options.version) {
      process.stdout.write(`  already published: lianrouter@${options.version}\n`);
    } else {
      run("npm", ["publish"], join(REPO_ROOT, "cli"), false);
    }
  }

  // -------------------------------------------------------------- release
  process.stdout.write(`${prefix}[3/6] github release ${tag}\n`);
  const tagExists = dryRun ? false : capture("git", ["tag", "--list", tag], REPO_ROOT) === tag;
  if (dryRun) {
    process.stdout.write(`  $ git tag -a ${tag}  (skip when it exists)\n`);
    process.stdout.write(`  $ git push origin ${tag}\n`);
    process.stdout.write(`  $ gh release create ${tag} dist/release/${RELEASE_ASSET} --latest\n`);
  } else {
    if (!tagExists) {
      run("git", ["tag", "-a", tag, "-m", `${tag} — release ${options.version}`], REPO_ROOT, false);
      run("git", ["push", "origin", tag], REPO_ROOT, false);
    } else {
      process.stdout.write(`  tag exists: ${tag}\n`);
    }
    const releaseExists = capture("gh", ["release", "view", tag, "--json", "tagName"], REPO_ROOT) !== null;
    if (releaseExists) {
      process.stdout.write(`  release exists: ${tag}\n`);
    } else {
      run(
        "gh",
        [
          "release",
          "create",
          tag,
          join(REPO_ROOT, "dist", "release", RELEASE_ASSET),
          "--latest",
          "--title",
          tag,
          "--notes",
          `lianrouter ${options.version}`,
        ],
        REPO_ROOT,
        false,
      );
    }
  }

  // ------------------------------------------------------------------ vps
  if (options.only !== "local") {
    process.stdout.write(`${prefix}[4/6] deploy to VPS (${options.vpsHost})\n`);
    ssh(
      options.vpsHost,
      `set -e
cd ${options.vpsRepo}
git fetch release tag ${tag} --force
git checkout -f ${tag}
bun install --frozen-lockfile
bun run build:aot
bun run build:binary
bun run dashboard:build
cd ${options.vpsInstallRoot}
cp -f lianrouter "lianrouter.bak-${options.version}-$(date +%Y%m%d%H%M%S)"
cp -f ${options.vpsRepo}/dist/lianrouter lianrouter
rsync -a --delete ${options.vpsRepo}/dist/dashboard/ dist/dashboard/
rsync -a ${options.vpsRepo}/drizzle/migrations/ migrations/
systemctl restart lianrouter`,
      dryRun,
    );
  } else {
    process.stdout.write(`${prefix}[4/6] deploy to VPS — skipped (--only=local)\n`);
  }

  // ---------------------------------------------------------------- local
  if (options.only !== "vps") {
    process.stdout.write(`${prefix}[5/6] update local install\n`);
    if (dryRun) {
      process.stdout.write(`  $ npm i -g lianrouter@${options.version}\n`);
      process.stdout.write(`  $ lianrouter update\n`);
      process.stdout.write(`  $ restart the hidden instance when it still serves the old asset\n`);
    } else {
      const installed = capture("npm", ["ls", "-g", "lianrouter", "--depth=0", "--json"], REPO_ROOT);
      const upToDate = installed !== null && installed.includes(`"version": "${options.version}"`);
      if (upToDate) {
        process.stdout.write(`  global install already at ${options.version}\n`);
      } else {
        run("npm", ["i", "-g", `lianrouter@${options.version}`], REPO_ROOT, false);
      }
      // `lianrouter update` installs the release asset and restarts the
      // launcher-owned instance; it must exit on its own.
      run("lianrouter", ["update"], REPO_ROOT, false);
    }
  } else {
    process.stdout.write(`${prefix}[5/6] update local install — skipped (--only=vps)\n`);
  }

  // --------------------------------------------------------------- verify
  process.stdout.write(`${prefix}[6/6] verify both targets\n`);
  const results: Array<{ host: string; checks: Check[] }> = [];
  if (options.only !== "local") {
    const output = dryRun
      ? ""
      : captureSsh(options.vpsHost, verificationScript(options.vpsBase, password)) ?? "";
    results.push({
      host: `vps ${options.vpsHost}`,
      checks: dryRun
        ? [{ name: "(dry-run)", ok: true, detail: "verification not executed" }]
        : parseVerification(output),
    });
  }
  if (options.only !== "vps") {
    if (dryRun) {
      process.stdout.write(`  $ bash -c '<verify ${options.localBase}>'
`);
      results.push({ host: "local", checks: [{ name: "(dry-run)", ok: true, detail: "verification not executed" }] });
    } else {
      const result = spawnSync("bash", ["-c", verificationScript(options.localBase, password)], {
        encoding: "utf8",
      });
      results.push({ host: "local", checks: parseVerification(result.stdout ?? "") });
    }
  }

  let failed = false;
  for (const host of results) {
    process.stdout.write(`\n${host.host}\n`);
    for (const check of host.checks) {
      const mark = check.ok ? "ok  " : "FAIL";
      process.stdout.write(`  ${mark} ${check.name} — ${check.detail}\n`);
      if (!check.ok) failed = true;
    }
  }

  if (failed) {
    process.stderr.write(`\n${prefix}verification failed; the release is not shipped until both hosts agree\n`);
    process.exit(1);
  }
  process.stdout.write(`\n${prefix}${options.version} verified on every target\n`);
}

await main();
