/**
 * Server-side xingchi login through a locally installed browser.
 *
 * The vendor's `POST /api/v1/auth/login` is gated by Cloudflare Turnstile: an
 * HTTP client that sends no token gets `400 TURNSTILE_VERIFICATION_FAILED`
 * (measured 2026-12-01), and the token can only be minted by the widget running
 * on the dashboard's own origin. So this drives the installed Chrome/Edge over
 * the DevTools Protocol — no Playwright download, nothing a gateway has to
 * carry — fills the form with native setters (Vue's `v-model` ignores a bare
 * `input.value`), waits for the Turnstile callback, submits, then reads
 * `localStorage` (`auth_token`, `refresh_token`) the way the vendor app writes
 * it.
 *
 * Every path is timeboxed, and every browser is killed in `finally`: a failed
 * attempt must not leave an orphan process behind. `killBrowser` escalates from
 * `taskkill /T` to `/T /F` and waits for the exit, and `loginWithBrowser` is
 * re-entrancy-guarded so two dialog clicks cannot race the same profile.
 *
 * The password never leaves this function's arguments: it is spliced into a
 * `Runtime.evaluate` expression as a JSON literal, never logged, never stored.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOGIN_URL = "https://xingchiapi.com/login";
const TOTAL_TIMEOUT_MS = 90_000;
const TARGET_TIMEOUT_MS = 20_000;
/** A cold profile's Turnstile usually clears in seconds; this is the give-up. */
const TURNSTILE_TIMEOUT_MS = 35_000;
const POLL_INTERVAL_MS = 1_000;

const BROWSER_CANDIDATES: readonly string[] = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  // Ubuntu's packaging names the launcher `chromium-browser`; a snap install
  // lands under /snap/bin. Both were missing, which is why a headless server
  // reported "no browser" while Chromium was installed and driveable.
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
  "/usr/bin/microsoft-edge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export type XingchiBrowserErrorCode =
  | "browser_unavailable"
  | "turnstile_failed"
  | "bad_credentials"
  | "timeout";

export interface XingchiBrowserLoginSuccess {
  readonly ok: true;
  readonly email: string;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAt: string;
  readonly bnd: string | null;
}

export interface XingchiBrowserLoginFailure {
  readonly ok: false;
  readonly code: XingchiBrowserErrorCode;
  readonly error: string;
}

export type XingchiBrowserLoginResult =
  | XingchiBrowserLoginSuccess
  | XingchiBrowserLoginFailure;

/** The first installed browser this host can drive, or null. */
export function findLocalBrowser(): string | null {
  return BROWSER_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null;
}

export interface BrowserLoginOptions {
  /** Test seam: `null` simulates a host with no browser. */
  readonly browserPath?: string | null;
  readonly timeoutMs?: number;
}

async function freePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const server = createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resolve(port));
  });
  return promise;
}

interface CdpMessage {
  readonly id?: number;
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
}

/** Minimal CDP client: one socket, one outstanding-id map, no event handling. */
class Cdp {
  private readonly pending = new Map<
    number,
    { readonly resolve: (value: unknown) => void; readonly reject: (error: Error) => void }
  >();
  private nextId = 1;

  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      let parsed: CdpMessage & { readonly method?: string; readonly params?: unknown };
      try {
        parsed = JSON.parse(String(event.data)) as typeof parsed;
      } catch {
        return;
      }
      if (typeof parsed.id !== "number") {
        if (typeof parsed.method === "string") {
          const handlers = this.listeners.get(parsed.method);
          if (handlers !== undefined) {
            const params = (parsed.params ?? {}) as Record<string, unknown>;
            for (const handler of handlers) handler(params);
          }
        }
        return;
      }
      const waiter = this.pending.get(parsed.id);
      if (waiter === undefined) return;
      this.pending.delete(parsed.id);
      if (parsed.error !== undefined) waiter.reject(new Error(parsed.error.message ?? "CDP error"));
      else waiter.resolve(parsed.result);
    });
    socket.addEventListener("close", () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  static async connect(url: string, timeoutMs = 10_000): Promise<Cdp> {
    const socket = new WebSocket(url);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => reject(new Error("CDP connect timeout")), timeoutMs);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("CDP connect failed"));
    });
    await promise;
    return new Cdp(socket);
  }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<unknown> {
    const id = this.nextId++;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new Error(`CDP ${method} timeout`));
    }, timeoutMs);
    this.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    this.socket.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  async evaluate(expression: string): Promise<unknown> {
    const result = (await this.call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as { result?: { value?: unknown } } | undefined;
    return result?.result?.value;
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(handler);
    this.listeners.set(method, set);
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // Already gone.
    }
  }
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

async function waitForTarget(port: number, deadline: number): Promise<string | null> {
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        const targets = (await response.json()) as Array<Record<string, unknown>>;
        const page = targets.find(
          (target) => target["type"] === "page" && typeof target["webSocketDebuggerUrl"] === "string",
        );
        if (page !== undefined) return page["webSocketDebuggerUrl"] as string;
      }
    } catch {
      // Browser still booting.
    }
    await delay(400);
  }
  return null;
}

/**
 * Reads the pair the vendor app wrote.
 *
 * `location.origin` rides along so a read taken before the SPA finished routing
 * cannot be mistaken for a login that happened on the right page.
 */
const READ_STORAGE_JS = `(function(){
  try {
    return JSON.stringify({
      a: localStorage.getItem('auth_token'),
      r: localStorage.getItem('refresh_token'),
      o: location.origin,
      p: location.pathname,
    });
  } catch (e) {
    return JSON.stringify({ e: String(e) });
  }
})()`;

/**
 * Fills the form, clears Turnstile, submits — and reports which step it reached.
 *
 * Ported from `xingchi_login.py`. Two vendor-specific details matter:
 *
 *  - The login view is Vue with `v-model`, so `input.value = x` does not reach
 *    the model. The native setter plus `input`/`change` events is what makes the
 *    component notice, exactly as a human typing would.
 *  - Turnstile renders into a wrapper div via `window.turnstile.render`, and the
 *    checkbox lives inside a `challenges.cloudflare.com` iframe. The submit
 *    button is `disabled` until the widget's callback fires, so clicking it
 *    early does nothing at all — the widget must be clicked first.
 */
function fillScript(email: string, password: string): string {
  return `(() => {
  const email = ${JSON.stringify(email)};
  const password = ${JSON.stringify(password)};
  const inputs = Array.from(document.querySelectorAll('input'));
  const emailInput = document.querySelector('input[type="email"]') || inputs.find(i =>
      /email|account|username/i.test(i.name || '') || /email/i.test(i.placeholder || ''));
  const passInput = document.querySelector('input[type="password"]');
  if (!emailInput || !passInput) return 'no-form';
  const setValue = (el, value) => {
    const proto = Object.getPrototypeOf(el);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', {bubbles: true}));
    el.dispatchEvent(new Event('change', {bubbles: true}));
  };
  setValue(emailInput, email);
  setValue(passInput, password);

  // The vendor renders Turnstile in invisible mode: the widget solves itself and
  // writes a token into the hidden cf-turnstile-response input. There is no
  // checkbox to click, so a missing token means "still solving", not "blocked".
  const turnstileDone = () => {
    const hidden = document.querySelector('input[name="cf-turnstile-response"]');
    if (hidden && hidden.value) return true;
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      if (!/challenges\\.cloudflare\\.com|turnstile/i.test(frame.src || '')) continue;
      try {
        const doc = frame.contentDocument;
        if (!doc) continue;
        const box = doc.querySelector('input[type="checkbox"]') || doc.querySelector('label');
        if (box) { box.click(); return false; }
        if (doc.body && /success|verified|berhasil/i.test(doc.body.innerText || '')) return true;
      } catch (e) { /* cross-origin */ }
    }
    return false;
  };
  const buttons = Array.from(document.querySelectorAll('button'));
  const submit = buttons.find(b => /log ?in|sign ?in|masuk|submit/i.test(b.textContent || ''));
  if (!turnstileDone()) return 'turnstile-wait';
  if (!submit) {
    const form = emailInput.closest('form');
    if (form) { form.requestSubmit ? form.requestSubmit() : form.submit(); return 'submitted'; }
    return 'waiting';
  }
  if (submit.disabled) return 'turnstile-wait';
  submit.click();
  return 'submitted';
})()`;
}

/** Vendor copy for a refused login, Chinese and English. */
const BAD_CREDENTIALS_PATTERN =
  /密码错误|账号或密码|邮箱或密码|密码不正确|incorrect password|invalid (email or )?password|wrong password|login failed|登录失败/i;

/** Turnstile's own refusal, so a challenge failure is not reported as a password error. */
const TURNSTILE_REJECT_PATTERN = /turnstile|人机验证|验证失败|verification failed/i;

function jwtClaims(token: string): { email: string | null; expMs: number | null; bnd: string | null } {
  const part = token.split(".")[1];
  if (part === undefined) return { email: null, expMs: null, bnd: null };
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as {
      email?: unknown;
      exp?: unknown;
      bnd?: unknown;
    };
    return {
      email: typeof claims.email === "string" ? claims.email : null,
      expMs: typeof claims.exp === "number" ? claims.exp * 1000 : null,
      bnd: typeof claims.bnd === "string" ? claims.bnd : null,
    };
  } catch {
    return { email: null, expMs: null, bnd: null };
  }
}

/**
 * Shuts the browser down and its children with it.
 *
 * Chrome's launcher can exit while renderers keep running, so "the child
 * already exited" is not evidence the tree is gone — measured 2026-12-01, a
 * run that returned `bad_credentials` in 8.7 s left nine `chrome.exe` processes
 * holding the throwaway profile. The order here is: ask the browser to close
 * over the protocol (it owns its own tree), then walk the tree with
 * `taskkill /T /F`, then reap by profile path as the last resort. The profile
 * directory is only removed once nothing holds it.
 */
async function closeBrowser(cdp: Cdp | null, child: ChildProcess | null, profile: string): Promise<void> {
  if (cdp !== null) {
    await cdp.call("Browser.close", {}, 3_000).catch(() => undefined);
  }
  const pid = child?.pid;
  if (process.platform === "win32") {
    if (pid !== undefined) {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    }
    // The launcher's pid is not always the browser's, and the profile path is
    // the one handle every process in the tree carries.
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profile.replace(/\\/g, "\\\\")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: "ignore", timeout: 15_000 },
    );
  } else if (pid !== undefined) {
    try {
      child?.kill("SIGTERM");
    } catch {
      // Already gone.
    }
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const removed = await rm(profile, { recursive: true, force: true }).then(
      () => true,
      () => false,
    );
    if (removed) return;
    await delay(300);
  }
}

/** One login at a time: two runs would race the same profile and port. */
let inFlight: Promise<XingchiBrowserLoginResult> | null = null;

/**
 * Logs in once and returns the captured pair.
 *
 * The password never leaves this function's arguments: it is spliced into a
 * `Runtime.evaluate` expression as a JSON literal and never written to a log or
 * the persisted session.
 */
export function loginWithBrowser(
  email: string,
  password: string,
  options: BrowserLoginOptions = {},
): Promise<XingchiBrowserLoginResult> {
  if (inFlight !== null) {
    return Promise.resolve({
      ok: false,
      code: "timeout",
      error: "another browser login is already running; wait for it to finish",
    });
  }
  const run = runLogin(email, password, options).finally(() => {
    inFlight = null;
  });
  inFlight = run;
  return run;
}

async function runLogin(
  email: string,
  password: string,
  options: BrowserLoginOptions,
): Promise<XingchiBrowserLoginResult> {
  const executable = options.browserPath === undefined ? findLocalBrowser() : options.browserPath;
  if (executable === null) {
    return {
      ok: false,
      code: "browser_unavailable",
      error: "no local Chrome or Edge found; use the paste-token tab instead",
    };
  }
  const totalTimeoutMs = options.timeoutMs ?? TOTAL_TIMEOUT_MS;
  const profile = await mkdtemp(join(tmpdir(), "xingchi-login-"));
  const port = await freePort();
  let child: ChildProcess | null = null;
  let cdp: Cdp | null = null;
  try {
    // A headless host has no window to show, so the browser must run headless
    // or it exits immediately. `--no-sandbox` is required there too: the unit
    // runs under systemd with no user namespace available.
    const headless = process.platform === "linux" && !process.env["DISPLAY"];
    child = spawn(
      executable,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--disable-features=Translate",
        "--window-size=1000,760",
        ...(headless ? ["--headless=new", "--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: "ignore", windowsHide: true },
    );
    const target = await waitForTarget(port, Date.now() + TARGET_TIMEOUT_MS);
    if (target === null) {
      return { ok: false, code: "timeout", error: "browser never exposed a page target" };
    }
    cdp = await Cdp.connect(target);
    await cdp.call("Runtime.enable");
    await cdp.call("Page.enable");
    // The vendor's login posts through axios (XHR), so a `fetch` wrapper never
    // sees it. Network events at the protocol level catch either transport.
    await cdp.call("Network.enable");
    let loginStatus: number | null = null;
    let loginBody = "";
    cdp.on("Network.responseReceived", (params) => {
      const response = params["response"] as { url?: unknown; status?: unknown } | undefined;
      const url = typeof response?.url === "string" ? response.url : "";
      if (!url.includes("/api/v1/auth/login")) return;
      loginStatus = typeof response?.status === "number" ? response.status : null;
    });
    cdp.on("Network.loadingFinished", (params) => {
      const requestId = params["requestId"];
      if (loginStatus === null || typeof requestId !== "string") return;
      void cdp
        ?.call("Network.getResponseBody", { requestId })
        .then((result) => {
          const body = (result as { body?: unknown } | undefined)?.body;
          if (typeof body === "string") loginBody = body;
        })
        .catch(() => undefined);
    });
    await cdp.call("Page.navigate", { url: LOGIN_URL });

    const startedAt = Date.now();
    const deadline = startedAt + totalTimeoutMs;
    const turnstileDeadline = startedAt + TURNSTILE_TIMEOUT_MS;
    let submittedAt: number | null = null;
    let awaitingTurnstile = false;
    while (Date.now() < deadline) {
      await delay(POLL_INTERVAL_MS);
      const raw = await cdp.evaluate(READ_STORAGE_JS).catch(() => null);
      if (typeof raw === "string") {
        const storage = JSON.parse(raw) as { a?: string | null; r?: string | null };
        const access = typeof storage.a === "string" ? storage.a.trim() : "";
        if (access.length > 0) {
          const claims = jwtClaims(access);
          if (
            claims.email !== null &&
            claims.email.toLowerCase() === email.toLowerCase() &&
            (claims.expMs === null || claims.expMs > Date.now())
          ) {
            return {
              ok: true,
              email: claims.email,
              accessToken: access,
              refreshToken:
                typeof storage.r === "string" && storage.r.trim().length > 0
                  ? storage.r.trim()
                  : null,
              expiresAt: new Date(claims.expMs ?? Date.now() + 86_400_000).toISOString(),
              bnd: claims.bnd,
            };
          }
        }
      }
      if (submittedAt === null) {
        const state = await cdp.evaluate(fillScript(email, password)).catch(() => null);
        if (state === "submitted") {
          submittedAt = Date.now();
          awaitingTurnstile = false;
        } else if (state === "turnstile-wait") {
          awaitingTurnstile = true;
        }
      } else if (loginStatus !== null && loginStatus >= 400) {
        // The refusal body carries the reason: `INVALID_CREDENTIALS` versus
        // `TURNSTILE_VERIFICATION_FAILED`. Reading it beats guessing from a
        // toast that has already faded.
        if (loginStatus === 401 || BAD_CREDENTIALS_PATTERN.test(loginBody)) {
          return {
            ok: false,
            code: "bad_credentials",
            error: "the vendor rejected these credentials",
          };
        }
        if (TURNSTILE_REJECT_PATTERN.test(loginBody)) {
          return {
            ok: false,
            code: "turnstile_failed",
            error: "the vendor rejected the Turnstile token",
          };
        }
      }
      if (awaitingTurnstile && submittedAt === null && Date.now() > turnstileDeadline) {
        return {
          ok: false,
          code: "turnstile_failed",
          error: "the Turnstile checkbox never produced a token",
        };
      }
    }
    return { ok: false, code: "timeout", error: "no session token captured within the timebox" };
  } catch (error) {
    return { ok: false, code: "timeout", error: String(error).slice(0, 160) };
  } finally {
    await closeBrowser(cdp, child, profile);
    cdp?.close();
  }
}
