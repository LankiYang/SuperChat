import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { verifyAccounts } from "./verification/accounts.mjs";
import { verifyApproval } from "./verification/approval.mjs";
import { verifyChat } from "./verification/chat.mjs";
import { verifyContinuous } from "./verification/continuous.mjs";
import { verifyConnection } from "./verification/device.mjs";
import { verifyDirect } from "./verification/direct.mjs";
import { verifyLayout } from "./verification/layout.mjs";
import { verifyLinks } from "./verification/links.mjs";
import { verifyMarkdown } from "./verification/markdown.mjs";
import { verifyModel } from "./verification/model.mjs";
import { verifySheets } from "./verification/sheets.mjs";
import { verifySync } from "./verification/sync.mjs";
import { verifyWriting } from "./verification/writing.mjs";

const { chromium } = createRequire(new URL("../../browser-extension/package.json", import.meta.url))("playwright-core");
const { url, creds, report, channel, suite } = JSON.parse(readFileSync(0, "utf8"));
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error("Only a temporary local instance is allowed");
const start = performance.now();
const steps = [],
  errors = [],
  external = [];
const pages = new Set();
const button = (p, name) => p.getByRole("button", { name, exact: true });
const nav = (p, name) => button(p.getByRole("navigation").first(), name);
async function snap(page, name) {
  await page.waitForTimeout(180);
  await page.screenshot({
    mask: [page.locator(".issued-key")],
    path: join(report, `${name}.png`),
    animations: "disabled",
  });
}
function pass(name) {
  steps.push({ name, ms: Math.round(performance.now() - start) });
  console.log("PASS", name);
}
async function wait(check, description, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(80);
  }
  throw Error(`Timeout: ${description}`);
}
await mkdir(report, { recursive: true });
const browser = await chromium.launch({
  channel,
  headless: true,
  args: ["--disable-background-networking", "--disable-component-update"],
});
async function request(page, path, data, status) {
  const params = { headers: { Origin: url }, data };
  const gateway = page.context().request;
  const response =
    data === undefined
      ? await gateway.get(`${url}/api${path}`, params)
      : await gateway.post(`${url}/api${path}`, params);
  if (status) assert.equal(response.status(), status, path);
  else assert.ok(response.ok(), `${path} HTTP ${response.status()}`);
  return response.json();
}
async function open(
  handle = "chen",
  width = 1440,
  height = 900,
  { form = false, touch = width < 1080, temporary, documentId } = {},
) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: touch,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  });
  const page = await context.newPage();
  pages.add(page);
  page.on("close", () => pages.delete(page));
  page.setDefaultTimeout(11000);
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 130)));
  page.on("response", (r) => {
    if (r.status() >= 500) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`);
  });
  await context.route("**/*", (r) => {
    if (new URL(r.request().url()).origin === url) return r.continue();
    external.push(new URL(r.request().url()).hostname);
    return r.abort();
  });
  if (!form) await request(page, "/login", { login: handle, password: temporary ?? creds[handle] });
  await page.goto(documentId ? `${url}/d/${documentId}` : url, { waitUntil: "load" });
  if (form) {
    await page.getByLabel("员工账号").waitFor();
    if (documentId) await page.getByText("登录后打开分享文档", { exact: true }).waitFor();
    await snap(page, documentId ? "login-document" : "login");
    await page.getByLabel("员工账号").fill(handle);
    await page.getByLabel("密码", { exact: true }).fill(temporary ?? creds[handle]);
    await button(page, "登录超信").click();
  }
  if (temporary) {
    await page.getByLabel("初始密码").waitFor();
    return page;
  }
  await page.locator(".app").waitFor();
  await page.locator(".reconnecting:visible").first().waitFor({ state: "hidden" });
  return page;
}
const state = (page) => request(page, "/state");
async function send(page, text, room, extra = {}) {
  const channelId = room ?? (await state(page)).rooms.find((r) => r.name === "产品研发群").id;
  const data = { channelId, clientId: crypto.randomUUID(), text, ...extra };
  return request(page, "/messages", data);
}
async function task(page, room, id, status) {
  let result;
  await wait(
    async () => {
      const history = await request(page, `/rooms/${room}/messages`);
      result = history.messages.find((m) => m.request?.id === id)?.request;
      return result?.status === status;
    },
    `request ${status}`,
    15000,
  );
  return result;
}
const close = async (page) => page.context().close();
async function roundtrip() {
  const desktop = await open("chen", 1440, 900, { form: true });
  await desktop.locator(".thread.proposed").waitFor();
  for (let i = 0; i < 3; i++) {
    await desktop.reload({ waitUntil: "load" });
    await desktop.locator(".thread.proposed").waitFor();
  }
  await snap(desktop, "approval");
  pass("登录和重复刷新后桌面稳定显示待审批、修改预览");
  const phone = await open("li", 390, 844),
    other = await open("zhou", 820, 1180);
  await phone.locator(".jobcard[data-status=pending]").waitFor();
  assert.equal(await button(phone, "批准执行").count(), 0);
  assert.equal(await button(other, "批准执行").count(), 0);
  await button(phone, "返回消息列表").tap();
  await nav(phone, "通知").tap();
  await phone.getByText("暂无通知", { exact: true }).waitFor();
  pass("指令提及不会提前通知，其他人没有批准入口");
  await button(desktop.locator(".jobcard"), "批准执行").click();
  await desktop.locator(".agent-position").waitFor();
  assert.equal(await desktop.locator(".agent-change").innerText(), "15%");
  pass("打开的文档显示助手实际落笔位置和修改的文字");
  await desktop.locator(".jobcard[data-status=done]").waitFor();
  await phone.locator(".notice").first().waitFor();
  await other.getByText("已处理一份受限文档", { exact: true }).waitFor();
  assert.equal(await other.locator(".jobcard .jobinfo,.jobcard .filepath,.doclink").count(), 0);
  pass("审批实时送达手机，缺少权限的群成员只能看到状态和公开指令");
  await snap(other, "restricted-tablet");
  assert.equal(await phone.locator(".notice").count(), 1);
  await snap(phone, "notification");
  await phone.locator(".notice").first().tap();
  await phone.locator("mark.focused").waitFor();
  assert.equal((await phone.locator("mark.focused").first().innerText()).trim(), "15%");
  assert.match(await phone.locator(".docscroll").innerText(), /邀请返利为 10%/);
  assert.equal(await phone.locator(".thread.focused").count(), 1);
  pass("通知定位 15%，另一处 10% 没有改变");
  await snap(phone, "highlight");
  const reply = "需要同步调整计算逻辑，评审时一起确认。";
  await phone.getByLabel("回复评论", { exact: true }).fill(reply);
  await button(phone, "发送回复").tap();
  await desktop.getByText(reply, { exact: true }).first().waitFor();
  await snap(desktop, "result");
  await snap(phone, "reply");
  pass("李四回复实时同步到陈明桌面");
  await desktop.reload({ waitUntil: "load" });
  await desktop.getByText(reply, { exact: true }).first().waitFor();
  await button(desktop, "版本记录").click();
  const versions = desktop.getByRole("dialog");
  await versions.getByText("v2", { exact: true }).waitFor();
  assert.equal(await versions.locator(".version").count(), 1);
  await snap(desktop, "versions");
  pass("刷新后讨论可复查，只有一个新版本");
  await desktop.keyboard.press("Escape");
  await button(phone, "返回").tap();
  await phone.locator(".notice").waitFor();
  assert.equal(await phone.locator(".notice .unread-dot").count(), 0);
  await nav(phone, "消息").tap();
  await phone.locator(".roomrow").filter({ hasText: "产品研发群" }).first().tap();
  const text = "我已收到并回复，文档已核对。";
  await phone.getByLabel("输入消息").fill(text);
  await button(phone, "发送消息").tap();
  await desktop.locator(".chattext").getByText(text, { exact: true }).first().waitFor();
  pass("通知标记已读，手机群聊同步至桌面");
  await Promise.all([desktop, phone, other].map(close));
}
const options = { open, close, state, request, send, task, wait, pass, snap, button, nav, url };
const checks = {
  layout: verifyLayout,
  roundtrip,
  writing: verifyWriting,
  continuous: verifyContinuous,
  chat: verifyChat,
  approval: verifyApproval,
  device: verifyConnection,
  accounts: verifyAccounts,
  model: verifyModel,
  sync: verifySync,
  sheets: verifySheets,
  direct: verifyDirect,
  markdown: verifyMarkdown,
  links: verifyLinks,
};
try {
  if (suite !== "all" && !Object.hasOwn(checks, suite)) throw Error("Unknown test group");
  for (const [name, run] of Object.entries(checks)) {
    if (suite !== "all" && name !== suite) continue;
    console.log("Suite", name);
    await run(options);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  pass("无脚本异常、HTTP 5xx 或页面外部网络请求");
} catch (e) {
  console.error("Test failed", e.stack?.slice(0, 1250));
  for (const [i, page] of Array.from(pages).entries()) await snap(page, `failed-${i}`).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  await writeFile(
    join(report, "report.json"),
    `${JSON.stringify({ status: process.exitCode ? "failed" : "passed", suite, steps, errors, external }, null, 2)}\n`,
    "utf8",
  );
}
