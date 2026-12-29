import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { testConfig } from "@agenteschat/config";
import { createTestDatabase } from "@agenteschat/db/testing";
import { provision } from "../src/superchat/bootstrap";
import { serve } from "../src/superchat/serve";
import { modelFixture } from "../test/superchat-model-fixture";

// Only temporary data is passed to the headless browser. No operator or employee credentials are loaded.
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    candidate: { type: "boolean" },
    out: { type: "string" },
    channel: { type: "string" },
    case: { type: "string" },
  },
});
const directory = await mkdtemp(join(tmpdir(), "sc-test-"));
const report = values.out ? resolve(values.out) : join(directory, "captures");
const temp = await createTestDatabase();
async function port() {
  const socket = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 404 }) });
  const chosen = socket.port;
  await socket.stop(true);
  if (!chosen) throw new Error("Could not allocate loopback port");
  return chosen;
}
let status = 1;
try {
  const chosen = await port(),
    url = `http://127.0.0.1:${chosen}`;
  const conf = testConfig({ HOST: "127.0.0.1", PUBLIC_URL: url, PORT: String(chosen) });
  const creds: Record<string, string> = {};
  await provision(temp.db, { company: "晴空科技 · 验收空间", name: "", login: "", sample: true }, async (profiles) => {
    for (const row of profiles) creds[row.login] = row.password;
  });
  const root = resolve(
    import.meta.dir,
    values.candidate ? "../../web/dist/superchat-candidate" : "../../web/dist/superchat",
  );
  if (!(await Bun.file(join(root, "app.js")).exists())) throw Error("Build the web client first");
  const source = join(directory, "SuperChat-source.zip");
  await writeFile(source, "Archive endpoint test");
  const errors: unknown[] = [];
  const server = await serve({
    handle: { db: temp.db, client: null },
    root,
    source,
    config: conf,
    modelNetwork: modelFixture(({ instruction, round, target, recent }) => {
      const sheet = instruction.startsWith("按区域汇总");
      const board = instruction.startsWith("把本周到期");
      if (sheet || board) {
        const document = target ?? recent;
        if (round === 0) return { name: "read_sheet", args: { document } };
        if (round === 1)
          return sheet
            ? {
                name: "summarize_sheet",
                args: {
                  document,
                  sheet: "销售明细",
                  amount: "销售额",
                  groupBy: "区域",
                  dateColumn: "订单日期",
                  period: "month",
                  output: "本月汇总",
                  chart: "bar",
                  title: "区域销售额",
                },
              }
            : {
                name: "draft_board",
                args: {
                  document,
                  sheet: "事项",
                  name: "本周待办",
                  groupBy: "负责人",
                  filters: [
                    { column: "截止日期", op: "week" },
                    { column: "状态", op: "neq", value: "已完成" },
                  ],
                },
              };
        return {
          name: "submit_changes",
          args: instruction.includes("@李四") ? { cell: "B2", note: "请核对华东收入" } : {},
        };
      }
      if (instruction === "按模板总结发布进度")
        return {
          answer:
            "## **发布周报**\n本周 *顺利* 交付，~~旧版~~ 已下线。\n请按 `v2` 检查 [使用说明](https://example.org/guide)。\n\n1. **检查服务**\n   - [x] 备份完成\n   - [ ] 验证通知\n2. 确认负责人\n\n| 模块 | 负责人 | 计划 | 已验收 | 进度 |\n| :--- | :---: | ---: | ---: | ---: |\n| 消息 | 李四 | 8 | 8 | **100%** |\n| 文档 | 林悦 | 5 | 4 | 80% |\n\n> 下一步核验手机端。\n\n```ts\nconst release = { version: 'v2', modules: ['chat', 'notices', 'documents', 'spreadsheets'] };\nconsole.log(release);\n```",
        };
      if (instruction === "展示安全示例")
        return {
          answer:
            "### 安全检查\n[不可执行](javascript:alert) ![远程配图](https://example.org/pixel.png)\n<img src=x onerror=alert(1)> <script>alert('x')</script>\n<details><summary>附注</summary>\n**仅示例** @李四\n</details>",
        };
      if (instruction === "我们来聊天") return { answer: "我在，聊点什么？" };
      const rewrite = instruction.startsWith("重构本期测试规则");
      if (!rewrite && !instruction.startsWith("改生效范围")) return;
      const document = target ?? recent;
      if (round === 0) return { name: "read_document", args: { document } };
      if (round === 1)
        return rewrite
          ? {
              name: "rewrite_document",
              args: { document, markdown: "## 规则\n- 充值返利为 20%。\n- 邀请返利为 12%。\n## 生效范围\n会员可用。" },
            }
          : {
              name: "draft_changes",
              args: { document, edits: [{ op: "edit", block: 5, find: "会员", text: "所有用户" }] },
            };
      return { name: "submit_changes", args: {} };
    }).network,
    onError: (e) => {
      errors.push(e);
      console.error(e instanceof Error ? e.name : "Error");
    },
  });
  try {
    const cli = resolve(import.meta.dir, "../../web/superchat/verify.mjs");
    const runner = Bun.spawn(["node", cli], { stdin: "pipe", stdout: "inherit", stderr: "inherit" });
    runner.stdin.write(
      JSON.stringify({
        url,
        creds,
        report,
        channel: values.channel ?? (process.platform === "win32" ? "msedge" : undefined),
        suite: values.case ?? "all",
      }),
    );
    await runner.stdin.end();
    status = await runner.exited;
  } finally {
    await server.close();
  }
  if (errors.length) throw Error(`Server errors: ${errors.length}`);
} finally {
  await temp.close();
  await rm(directory, { recursive: true, force: true });
}
process.exit(status);
