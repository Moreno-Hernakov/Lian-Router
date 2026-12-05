import { expect, test } from "bun:test";

test("a synchronous CDP send failure does not leave an orphan rejection", async () => {
  const script = `
    class FakeWebSocket extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send() {
        throw new Error("synthetic send failure");
      }
      close() {
        this.dispatchEvent(new Event("close"));
      }
    }
    globalThis.WebSocket = FakeWebSocket;
    // Dynamic import intentionally loads the module inside the isolated child
    // so the synthetic WebSocket is installed before CDP constructs it.
    const module = await import("./src/providers/integrations/xingchi/xingchi-browser-login.ts");
    const cdp = await module.Cdp.connect("ws://synthetic");
    try {
      await cdp.call("Page.enable");
      throw new Error("CDP call unexpectedly succeeded");
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "synthetic send failure") throw error;
    }
    cdp.close();
    await new Promise((resolve) => queueMicrotask(resolve));
    console.log("handled-send-failure");
  `;
  const child = Bun.spawn([process.execPath, "--eval", script], {
    cwd: process.cwd(),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  expect(exitCode, stderr).toBe(0);
  expect(stdout).toContain("handled-send-failure");
});
