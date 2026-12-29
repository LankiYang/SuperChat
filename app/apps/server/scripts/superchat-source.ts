import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

// A working build can be served before the operator commits the fork. Work in a
// private index. Never copy an untracked directory, the developer's staging
// area, data, credentials or dependency caches into a source offer.
const { values } = parseArgs({ args: Bun.argv.slice(2), options: { out: { type: "string" } } });
const root = resolve(import.meta.dir, "../../..");
const output = resolve(values.out ?? join(homedir(), ".superchat", "SuperChat-source.zip"));
const rel = relative(root, output);
if (extname(output).toLowerCase() !== ".zip" || (!isAbsolute(rel) && !rel.startsWith(`..${sep}`)))
  throw new Error("请选择仓库外的 ZIP 文件路径");
const allowed = [
  /^packages\/live\/src\/spreadsheet\/(?:index|collaboration)\.ts$/,
  /^scripts\/geometry\/check\.ts$/,
  /^SUPERCHAT\.md$/,
  /^docs\/adr\/0348-superchat-enterprise-collaboration\.md$/,
  /^apps\/server\/(?:superchat-agent\.mjs|scripts\/superchat(?:-source|-verify|-storage|-release)?\.ts)$/,
  /^apps\/server\/(?:src\/superchat\/[a-z-]+|test\/superchat-[a-z-]+(?:\.test)?)\.ts$/,
  /^apps\/web\/superchat\/(?:[A-Za-z0-9-]+\.(?:jsx?|tsx?|mjs|html)|tsconfig\.json|assets\/[\w-]+\.svg|styles\/[\w-]+\.css|verification\/[\w-]+\.mjs)$/,
  /^packages\/db\/(?:migrations\/(?:0557_superchat_collaboration\.sql|0558_superchat_document_access\.sql|meta\/(?:055[78]_snapshot|_journal)\.json)|src\/schema\/(?:superchat|index)\.ts)$/,
];
const required = [
  "LICENSE",
  "NOTICE",
  "bun.lock",
  "SUPERCHAT.md",
  "apps/server/scripts/superchat.ts",
  "apps/server/scripts/superchat-release.ts",
  "apps/web/superchat/app.tsx",
  "packages/db/migrations/0557_superchat_collaboration.sql",
  "packages/db/migrations/0558_superchat_document_access.sql",
];
await mkdir(dirname(output), { recursive: true, mode: 0o700 });
const scratch = await mkdtemp(join(dirname(output), ".sc-source-"));
const archive = join(scratch, "source.zip");
function git(...args: string[]) {
  const proc = Bun.spawnSync(["git", "-C", root, ...args], {
    env: { ...process.env, GIT_INDEX_FILE: join(scratch, "index"), GIT_TERMINAL_PROMPT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) throw new Error(`Git ${args[0]} 失败，请使用包含 Git 历史的工作目录。`);
  return proc.stdout.toString("utf8");
}
try {
  git("read-tree", "HEAD");
  // Take edited source only from the known fork paths. Changes outside this list
  // must be reviewed and committed before offering a matching archive.
  const split = (s: string) => s.split("\0").filter(Boolean);
  const tracked = split(git("diff", "--name-only", "-z", "--no-renames", "HEAD", "--"));
  const extra = split(git("ls-files", "--others", "--exclude-standard", "-z"));
  const permitted = (f: string) => allowed.some((r) => r.test(f));
  if (tracked.some((f) => !permitted(f))) throw new Error("检测到清单外的上游源码改动，请先核对并提交");
  const files = [...new Set([...tracked, ...extra.filter(permitted)])];
  if (files.length) git("add", "--", ...files);
  const tree = git("write-tree").trim();
  const names = new Set(split(git("ls-tree", "--name-only", "-rz", tree)));
  if (required.some((f) => !names.has(f))) throw new Error("源码包缺少入口、许可或构建文件");
  for (const f of names) {
    if (
      /(?:^|\/)(?:node_modules|\.env(?:\.local)?|server\.secret|首次登录\.txt|\.work|SuperChat-source\.zip)(?:\/|$)/iu.test(
        f,
      )
    )
      throw new Error("检测到不宜进入源码包的文件");
  }
  git("archive", "--format=zip", "--prefix=SuperChat/", `--output=${archive}`, tree);
  await rename(archive, output);
  console.log("SuperChat source", tree, names.size, "files", Bun.file(output).size, "bytes");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
