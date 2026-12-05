import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from '../dashboard/node_modules/playwright-core/index.mjs';

if (process.platform !== 'win32') throw new Error('This smoke exercises the real Windows executable.');
const root = resolve(import.meta.dirname, '..');
const executable = join(root, 'dist/console-windows-x64/LianRouterConsole.exe');
const output = await mkdtemp(join(tmpdir(), 'lianrouter-desktop-proof-'));
const profile = join(output, 'WindowsProfile');
await mkdir(profile);
let signedInRequests = 0;
let blockedRequests = 0;
const blocked = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { blockedRequests++; return new Response('Off-origin fixture'); } });
const fixture = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === '/fixture-login' && request.method === 'POST') {
    return new Response(null, { status: 303, headers: { location: '/console/', 'set-cookie': 'fixture_session=local-only; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600' } });
  }
  const signedIn = request.headers.get('cookie')?.includes('fixture_session=local-only');
  if (signedIn) signedInRequests++;
  return new Response(`<!doctype html><meta charset="utf-8"><title>Local console fixture</title><h1>${signedIn ? 'Fixture signed in' : 'Fixture signed out'}</h1><form method="post" action="/fixture-login"><button>Simulate local login</button></form><a href="http://127.0.0.1:${blocked.port}/escape">Other origin</a><button id="popup" onclick="window.open('http://127.0.0.1:${blocked.port}/popup')">Open popup</button>`, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } });
} });
// Only the smoke child receives a debug port and a disposable Windows app profile.
// The packaged executable does not enable debugging or ship these flags.
const debuggerServer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
const debugPort = debuggerServer.port;
debuggerServer.stop(true);
const children = [];
let browser;
const launch = async () => {
  const child = spawn(executable, [], { cwd: root, env: { ...process.env, LOCALAPPDATA: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort} --remote-debugging-address=127.0.0.1` }, stdio: 'ignore' });
  children.push(child);
  const deadline = Date.now() + 25000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`App exited before WebView startup (${child.exitCode}).`);
    try {
      const version = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then(response => response.json());
      browser = await chromium.connectOverCDP(version.webSocketDebuggerUrl);
      const context = browser.contexts()[0];
      let page = context.pages()[0];
      if (!page) page = await context.waitForEvent('page', { timeout: 5000 });
      await page.getByLabel('Console address').waitFor({ timeout: 3000 });
      return { child, page, context };
    } catch (error) {
      lastError = error;
      if (browser) {
        for (const page of browser.contexts().flatMap(context => context.pages())) {
          console.error('Startup page:', page.url(), (await page.content()).slice(0, 4000));
          await page.screenshot({ path: join(output, 'startup-failure.png') });
        }
        throw new Error(`WebView loaded but connection form was absent; evidence: ${output}`, { cause: error });
      }
      await Bun.sleep(100);
    }
  }
  throw new Error('WebView startup failed', { cause: lastError });
};
const close = async child => {
  const exited = new Promise(resolveExit => child.once('exit', resolveExit));
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`]);
  await Promise.race([exited, Bun.sleep(10000).then(() => { throw new Error('App did not close cleanly'); })]);
  if (browser) await browser.close().catch(() => {});
  browser = undefined;
};
try {
  const first = await launch();
  await first.page.screenshot({ path: join(output, 'connection.png') });
  await first.page.getByLabel('Console address').fill('http://remote.example');
  await first.page.getByRole('button', { name: 'Connect to console' }).click();
  await first.page.getByRole('alert').filter({ hasText: 'Remote consoles require HTTPS' }).waitFor();
  await first.page.getByLabel('Console address').fill(`http://127.0.0.1:${fixture.port}`);
  const remotePromise = first.context.waitForEvent('page');
  await first.page.getByRole('button', { name: 'Connect to console' }).click();
  const remote = await remotePromise;
  await remote.getByRole('heading', { name: 'Fixture signed out' }).waitFor();
  assert.equal(await remote.evaluate(() => typeof window.ipc), 'undefined');
  await remote.getByRole('button', { name: 'Simulate local login' }).click();
  await remote.getByRole('heading', { name: 'Fixture signed in' }).waitFor();
  const url = remote.url();
  await remote.getByRole('link', { name: 'Other origin' }).click();
  await remote.getByRole('button', { name: 'Open popup' }).click();
  assert.equal(remote.url(), url);
  assert.equal(first.context.pages().length, 1);
  // Navigation cancellation is not a network firewall: WebView2 can issue the request
  // before cancelling the destination. Assert the visible document stays trusted.
  await remote.getByRole('heading', { name: 'Fixture signed in' }).waitFor();
  await remote.screenshot({ path: join(output, 'console.png') });
  const resources = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', `$all=Get-CimInstance Win32_Process; $ids=@(${first.child.pid}); do {$new=@($all|Where-Object {$ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId}|ForEach-Object {$_.ProcessId}); $ids+=$new} while($new.Count); $before=@{}; Get-Process -Id $ids -ErrorAction SilentlyContinue|ForEach-Object {$before[$_.Id]=$_.TotalProcessorTime.TotalSeconds}; Start-Sleep -Seconds 2; $processes=@(Get-Process -Id $ids -ErrorAction SilentlyContinue); $cpu=0; $processes|ForEach-Object {if($before.ContainsKey($_.Id)){$cpu+=$_.TotalProcessorTime.TotalSeconds-$before[$_.Id]}}; @{processCount=$processes.Count; workingSetBytes=($processes|Measure-Object WorkingSet64 -Sum).Sum; privateBytes=($processes|Measure-Object PrivateMemorySize64 -Sum).Sum; cpuSecondsDuring2s=$cpu; processNames=@($processes.ProcessName)}|ConvertTo-Json -Compress`], { encoding: 'utf8' }));
  assert(!resources.processNames.some(name => /postgres|redis|lianrouter-cli|electron|bun/i.test(name)));
  const config = JSON.parse(await readFile(join(profile, 'LianRouterConsole/connection.json'), 'utf8'));
  assert.deepEqual(config, { console_url: `http://127.0.0.1:${fixture.port}/console/` });
  await close(first.child);
  const second = await launch();
  assert.equal(await second.page.getByLabel('Console address').inputValue(), config.console_url);
  const restoredPage = second.context.waitForEvent('page');
  await second.page.getByRole('button', { name: 'Connect to console' }).click();
  const restored = await restoredPage;
  await restored.getByRole('heading', { name: 'Fixture signed in' }).waitFor();
  assert(signedInRequests > 0);
  await close(second.child);
  const receipt = { executable, artifactBytes: Bun.file(executable).size, resources, blockedRequests, signedInRequests, checks: ['first-run form', 'remote HTTP rejected', 'local fixture loaded', 'no remote IPC', 'normal cookie login', 'off-origin navigation and popup blocked', 'URL-only config', 'clean close', 'saved address and session restored'], screenshots: ['connection.png', 'console.png'] };
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ output, ...receipt }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => {});
  for (const child of children) if (child.exitCode === null) child.kill();
  fixture.stop(true); blocked.stop(true);
}
