import { copyFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

const src = import.meta.dir;
const out = join(src, Bun.argv.includes("--candidate") ? "../dist/superchat-candidate" : "../dist/superchat");
await mkdir(out, { recursive: true });
const built = await Bun.build({
  entrypoints: [join(src, "app.tsx")],
  minify: true,
  target: "browser",
  outdir: out,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  sourcemap: "none",
  splitting: false,
});
if (!built.success) {
  for (const entry of built.logs) console.error(entry.message, entry.position?.file, entry.position?.line);
  process.exit(1);
}
for (const f of await readdir(join(src, "assets")))
  if (f.endsWith(".svg")) await copyFile(join(src, "assets", f), join(out, f));
await copyFile(join(src, "index.html"), join(out, "index.html"));
console.log(
  "SuperChat Web",
  built.outputs.map((o) => `${o.path.split(/[\\/]/).at(-1)} ${Math.round(o.size / 1024)} KiB`).join(", "),
);
