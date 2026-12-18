import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const out = "dist";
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
