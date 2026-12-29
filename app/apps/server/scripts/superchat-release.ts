// Build a relocatable, dependency-free server tree for a matching Bun runtime.
// The release contains no database, environment, session or installation credentials.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { out: { type: "string" }, source: { type: "string" }, candidate: { type: "boolean" } },
});
if (!values.out || !values.source)
  throw Error(
    "Usage: bun --no-env-file apps/server/scripts/superchat-release.ts --out NEW_DIR --source ZIP [--candidate]",
  );
const repo = resolve(import.meta.dir, "../../..");
const out = resolve(values.out);
if (!relative(repo, out).startsWith("..")) throw Error("Choose a new directory outside the Git checkout");
const web = join(repo, "apps/web/dist", values.candidate ? "superchat-candidate" : "superchat");
const migrations = join(repo, "packages/db/migrations");
const journal = JSON.parse(await readFile(join(migrations, "meta/_journal.json"), "utf8")) as {
  entries: { tag: string }[];
};
const deployed = new Set<string>();
async function copy(from: string, to: string) {
  if (deployed.has(to)) throw Error(`Duplicate deployment input: ${to}`);
  await mkdir(dirname(join(out, to)), { recursive: true });
  await copyFile(from, join(out, to));
  deployed.add(to);
}
await mkdir(out);
// Relative locations matter: the migrations and personal agent connector are resolved from import.meta.dir.
const server = "app/dist/main.js";
// Emscripten resolves its WASM next to its CommonJS loader. Bundling the loader
// would bake the build machine's __dirname into an otherwise portable server.
const parserDirs = new Set<string>();
const built = await Bun.build({
  entrypoints: [join(repo, "apps/server/scripts/superchat.ts")],
  target: "bun",
  env: "disable",
  splitting: false,
  plugins: [
    {
      name: "superchat-postgres-parser",
      setup(build) {
        build.onResolve({ filter: /^\.\/libpg-query\.js$/ }, ({ importer }) => {
          parserDirs.add(dirname(importer));
          return { path: "./libpg-query.js", external: true };
        });
      },
    },
  ],
  minify: { syntax: true, whitespace: true, identifiers: false },
});
if (!built.success || built.outputs.length !== 1 || !built.outputs[0])
  throw Error("SuperChat server bundle failed or emitted unaccounted files");
const [parser] = parserDirs;
if (parserDirs.size !== 1 || !parser) throw Error("Expected one PostgreSQL parser loader. Check the WASM path.");
for (const file of ["libpg-query.js", "libpg-query.wasm"]) await copy(join(parser, file), `app/dist/${file}`);
await copy(join(parser, "..", "LICENSE"), "app/dist/libpg-query.LICENSE");
await mkdir(dirname(join(out, server)), { recursive: true });
await Bun.write(join(out, server), built.outputs[0]);
deployed.add(server);
await copy(join(repo, "apps/server/superchat-agent.mjs"), "superchat-agent.mjs");
await copy(join(repo, "LICENSE"), "LICENSE");
await copy(join(repo, "SUPERCHAT.md"), "SUPERCHAT.md");
await copy(resolve(values.source), "SuperChat-source.zip");
await copy(join(migrations, "meta/_journal.json"), "app/migrations/meta/_journal.json");
for (const { tag } of journal.entries) {
  if (!/^[\w-]+$/.test(tag)) throw Error("Invalid migration name");
  await copy(join(migrations, `${tag}.sql`), `app/migrations/${tag}.sql`);
}
for (const item of await readdir(web, { withFileTypes: true })) {
  if (!item.isFile() || !/^(?:index\.html|app\.(?:js|css)|[\w-]+\.svg)$/.test(item.name))
    throw Error("Unexpected web build file");
  await copy(join(web, item.name), `web/${item.name}`);
}
for (const entry of ["index.html", "app.js", "app.css", "superchat.svg", "leaf.svg"])
  if (!deployed.has(`web/${entry}`)) throw Error(`Missing web file: ${entry}`);
const hashes = [];
for (const name of [...deployed].sort()) {
  const digest = createHash("sha256")
    .update(await readFile(join(out, name)))
    .digest("hex");
  hashes.push(`${digest}  ${name}\n`);
}
await writeFile(join(out, "SHA256SUMS"), hashes.join(""), "utf8");
console.log("Release files:", hashes.length, "migrations:", journal.entries.length, "Bun:", Bun.version);
