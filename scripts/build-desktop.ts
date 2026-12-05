import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Build the Windows x64 console on Windows x64 with Rust MSVC and C++ Build Tools installed.");
}
const root = resolve(import.meta.dir, "..");
const app = join(root, "cli", "desktop");
const build = Bun.spawn(["cargo", "build", "--manifest-path", join(app, "Cargo.toml"), "--release", "--locked", "--offline"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
if (await build.exited !== 0) throw new Error("Desktop build failed; no console package was emitted.");
const outdir = join(root, "dist", "console-windows-x64");
await mkdir(outdir, { recursive: true });
const executable = join(outdir, "LianRouterConsole.exe");
await copyFile(join(app, "target", "release", "lianrouter-console.exe"), executable);
const digest = new Bun.CryptoHasher("sha256").update(await Bun.file(executable).arrayBuffer()).digest("hex");
await Bun.write(join(outdir, "SHA256SUMS"), `${digest}  LianRouterConsole.exe\n`);
console.log(`Built ${executable} (${Bun.file(executable).size} bytes).`);
console.log("Portable app: copy this executable to your Windows account and open it. Requires Evergreen WebView2 Runtime; does not require Bun, Rust, or the gateway.");
