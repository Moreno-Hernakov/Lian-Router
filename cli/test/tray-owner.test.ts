import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveHeadlessEntry } from "../src/shutdown";
import { waitForTrayOwner } from "../src/tray-owner";

const roots: string[] = [];
const servers: Server<undefined>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lianrouter-owner-"));
  roots.push(root);
  await mkdir(join(root, "run"));
  return root;
}

describe("tray ownership", () => {
  test("finds the npm launcher outside the gateway data directory", async () => {
    const root = await makeRoot();
    const bundleDir = join(root, "npm package", "dist");
    await mkdir(bundleDir, { recursive: true });
    const entry = join(bundleDir, "cli.js");
    await writeFile(entry, "export {};\n");
    expect(resolveHeadlessEntry(join(root, "gateway"), bundleDir)).toBe(entry);
  });

  test("waits for database-backed readiness even when the icon and control server are alive", async () => {
    const root = await makeRoot();
    let ready = false;
    const firstRead = Promise.withResolvers<void>();
    const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
      if (!ready) firstRead.resolve();
      return Response.json({ status: ready ? "ready" : "unavailable" }, { status: ready ? 200 : 503 });
    } });
    servers.push(gateway);
    const control = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
      return Response.json({ state: "running", pid: process.pid, port: gateway.port, url: `http://localhost:${gateway.port}` });
    } });
    servers.push(control);
    await writeFile(join(root, "run", "control.json"), JSON.stringify({ port: control.port, pid: process.pid, token: "test", startedAt: Date.now() }));
    await writeFile(join(root, "run", "tray.pid"), String(process.pid));
    let settled = false;
    const waiting = waitForTrayOwner(root, process.pid, gateway.port!, 2_000).then(result => { settled = true; return result; });
    await firstRead.promise;
    expect(settled).toBe(false);
    ready = true;
    expect(await waiting).toBe(true);
  });
});
