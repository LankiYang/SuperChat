import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Config, loadConfig } from "@agenteschat/config";
import { createDatabase, pgliteUrl, schema as t } from "@agenteschat/db";
import { provision } from "../src/superchat/bootstrap";
// Keep this import static. A dynamic import splits the engine initialization cycle in Bun's single-file build.
import { officialModel } from "../src/superchat/models";
import { serve } from "../src/superchat/serve";

const { values: args } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    data: { type: "string" },
    web: { type: "string" },
    source: { type: "string" },
    port: { type: "string" },
    stop: { type: "boolean" },
    init: { type: "boolean" },
    "init-only": { type: "boolean" },
    sample: { type: "boolean" },
    configured: { type: "boolean" },
    migrate: { type: "boolean" },
    login: { type: "string" },
    name: { type: "string" },
    company: { type: "string" },
    model: { type: "string" },
    help: { type: "boolean" },
  },
});
if (args.help) {
  console.log(
    "bun apps/server/scripts/superchat.ts [--data DIR] [--port 3206] [--init [--sample] | --init-only | --migrate | --stop] [--configured [--model ID]]",
  );
  process.exit(0);
}
const data = resolve(args.data ?? join(homedir(), ".superchat"));
const root = resolve(args.web ?? join(import.meta.dir, "../../web/dist/superchat"));
const source = resolve(args.source ?? join(data, "SuperChat-source.zip"));
const first = join(data, "首次登录.txt");
// Local supervision uses two files in the private data directory, so a hidden
// Windows process can flush PGlite without exposing an HTTP shutdown route.
const running = join(data, "server.run");
const stopFile = (id: string) => join(data, `stop-${id}`);
async function requestStop() {
  const run = await readFile(running, "utf8").catch(() => "");
  if (!/^[\da-f]{32}$/.test(run)) {
    console.log("该数据目录没有运行中的本机服务");
    return;
  }
  await writeFile(stopFile(run), "stop\n", { mode: 0o600, encoding: "utf8" });
  for (let i = 0; i < 300; i++) {
    await Bun.sleep(100);
    if ((await readFile(running, "utf8").catch(() => "")) !== run) {
      console.log("SuperChat stopped");
      return;
    }
  }
  throw new Error("服务未在 30 秒内退出，请检查日志和数据目录");
}
async function configuration(): Promise<Config> {
  await mkdir(data, { recursive: true, mode: 0o700 });
  if (args.sample && (!args.init || args.configured)) throw new Error("样例账号仅允许在本机首次初始化时生成");
  if (args.configured) {
    const config = loadConfig();
    if (!["127.0.0.1", "::1", "localhost"].includes(config.HOST))
      throw new Error("当前版本请绑定回环地址，并使用 HTTPS 反向代理对内提供服务");
    const url = new URL(config.PUBLIC_URL);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash)
      throw new Error("PUBLIC_URL 只能包含协议、域名和端口");
    if (config.NODE_ENV === "production") {
      if (url.protocol !== "https:" || config.ALLOW_SIGNUP || !/^postgres(ql)?:\/\//.test(config.DATABASE_URL))
        throw new Error("生产模式需要 HTTPS、独立 PostgreSQL，并关闭 ALLOW_SIGNUP");
    }
    if (!["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) && url.protocol !== "https:")
      throw new Error("非本机 PUBLIC_URL 必须使用 HTTPS");
    return config;
  }
  if (args.model) throw new Error("指定官方模型时请使用 --configured 和独立配置");
  const secretFile = join(data, "server.secret");
  if (!(await Bun.file(secretFile).exists())) {
    if (!args.init && !args.migrate) throw new Error("该数据目录尚未初始化，请先使用 --init");
    await writeFile(secretFile, randomBytes(48).toString("base64url"), { flag: "wx", encoding: "utf8", mode: 0o600 });
  }
  const port = args.port ?? "3206";
  return loadConfig({
    NODE_ENV: "development",
    HOST: "127.0.0.1",
    PORT: port,
    PUBLIC_URL: `http://127.0.0.1:${port}`,
    AGENTES_SECRET: (await readFile(secretFile, "utf8")).trim(),
    DATABASE_URL: pgliteUrl(join(data, "db")),
    ALLOW_SIGNUP: "false",
  });
}

async function main() {
  if (args["init-only"] && (!args.configured || args.init || args.sample || args.migrate || args.stop))
    throw new Error("--init-only 仅允许配合 --configured 初始化空企业");
  if (args.stop) return requestStop();
  if (!args.migrate) {
    for (const name of ["index.html", "app.css", "app.js"]) {
      if (!(await Bun.file(join(root, name)).exists()))
        throw new Error("请先执行 bun apps/web/superchat/build.ts 构建 Web 客户端");
    }
    if (!(await Bun.file(source).exists()))
      throw new Error("请先用 superchat-source.ts 生成对应源码包，或通过 --source 指定 ZIP 文件");
  }
  const config = await configuration();
  const handle = createDatabase({
    url: config.DATABASE_URL,
    poolMax: config.DATABASE_POOL_MAX,
    applicationName: "superchat",
    timeouts: {
      statementMs: config.DATABASE_STATEMENT_TIMEOUT_MS,
      lockMs: config.DATABASE_LOCK_TIMEOUT_MS,
      idleInTransactionMs: config.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    },
  });
  try {
    await handle.migrate();
    if (args.migrate) {
      console.log("SuperChat migration OK");
      await handle.close();
      return;
    }
    if (args.init || args["init-only"]) {
      const sample = !!args.sample;
      const company = args.company?.trim() || (sample ? "晴空科技 · 体验空间" : "我的企业");
      await provision(
        handle.db,
        { sample, company, login: args.login ?? "admin", name: args.name?.trim() ?? "管理员" },
        async (entries) => {
          const lines = [
            `${company}  ·  超信 SuperChat`,
            config.PUBLIC_URL,
            "",
            sample
              ? "以下全为本机样例账号，数据相互独立。建议先登录 chen 审批，在另一浏览器登录 li 回复。"
              : "初始管理员登录后请修改密码，并删除本文件。",
            "",
          ];
          for (const p of entries) lines.push(`${p.name}  ${p.title}  账号 ${p.login}  密码 ${p.password}`);
          lines.push("", "请妥善保管本文件，切勿将其放到源码、网站目录或共享文件夹。");
          await writeFile(first, `${lines.join("\r\n")}\r\n`, { flag: "wx", mode: 0o600, encoding: "utf8" });
        },
      );
      console.log(`SuperChat initialized. Credentials saved locally in ${first}`);
      if (args["init-only"]) {
        await handle.close();
        return;
      }
    }
    const [person] = await handle.db.select({ id: t.scPeople.userId }).from(t.scPeople).limit(1);
    if (!person) throw new Error("该数据库尚无超信组织，请先使用 --init");
    const model = args.model ? officialModel(handle.db, config, args.model) : undefined;
    const errors = (err: unknown) =>
      console.error(
        "SuperChat server:",
        err instanceof Error ? err.name : "unknown",
        err instanceof Error ? (err.stack?.split("\n").find((s) => s.trim().startsWith("at ")) ?? "") : "",
      );
    const server = await serve({ handle, config, root, source, model, modelName: args.model, onError: errors });
    const run = randomBytes(16).toString("hex");
    let stopping = false;
    let control: ReturnType<typeof setInterval> | undefined;
    async function shutdown() {
      if (stopping) return;
      stopping = true;
      clearInterval(control);
      await server.close();
      await handle.close();
      if (!args.configured) {
        if ((await readFile(running, "utf8").catch(() => "")) === run) await rm(running, { force: true });
        await rm(stopFile(run), { force: true });
      }
      process.exit(0);
    }
    if (!args.configured) {
      try {
        await writeFile(running, run, { mode: 0o600, encoding: "utf8" });
        control = setInterval(async () => {
          if (!stopping && (await Bun.file(stopFile(run)).exists())) await shutdown();
        }, 750);
      } catch (err) {
        await server.close();
        throw err;
      }
    }
    console.log(`SuperChat ready ${config.PUBLIC_URL}`);
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("SIGHUP", shutdown);
  } catch (err) {
    await handle.close();
    throw err;
  }
}
main().catch((e) => {
  const note =
    e instanceof Error && e.message.length < 220 && !e.message.includes("postgres")
      ? e.message
      : "请检查数据目录、数据库连接、迁移和监听端口";
  console.error("启动失败", note);
  process.exitCode = 1;
});
