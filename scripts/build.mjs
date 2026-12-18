import { build } from "esbuild";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const out = "dist";

// Build stamp shown in the app's settings: the commit being built and today's date.
let commit = process.env.GITHUB_SHA?.slice(0, 7);
if (!commit) {
  try {
    commit = execSync("git rev-parse --short=7 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    commit = "dev";
  }
}
const build_info = { commit, date: new Date().toISOString().slice(0, 10) };
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: ["app/src/main.ts"],
  outfile: `${out}/app.js`,
  bundle: true,
  minify: true,
  sourcemap: true,
  format: "esm",
  target: "es2020",
  define: { __BUILD__: JSON.stringify(build_info) },
});

for (const f of ["index.html", "styles.css", "manifest.webmanifest"]) {
  await cp(`app/${f}`, `${out}/${f}`);
}
await cp("app/icons", `${out}/icons`, { recursive: true });

// Version the service worker by content so every change to the app invalidates the old cache.
const hash = createHash("sha256");
for (const f of ["app.js", "index.html", "styles.css", "manifest.webmanifest"]) {
  hash.update(await readFile(`${out}/${f}`));
}
const sw = (await readFile("app/sw.js", "utf8")).replace("__VERSION__", hash.digest("hex").slice(0, 10));
await writeFile(`${out}/sw.js`, sw);

console.log("Built to ./dist");
