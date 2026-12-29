import { strict as assert } from "node:assert";

export async function verifyLinks({ open, close, state, request, button, pass, snap, wait, url, send }) {
  const owner = await open("chen");
  const info = await state(owner);
  const title = "长青计划 · 春季发布说明";
  const { id } = await request(owner, "/files", {
    title,
    lines: [
      "## 试用范围",
      "首轮邀请 30 人，3 月上旬开始。",
      "## 交付清单",
      "- 公开说明与操作指南",
      "- 反馈渠道和联系人",
      "1. 确认试用名单",
      "2. 收集试用反馈",
    ],
  });
  const endpoint = `${url}/api/v1/documents/${id}`;
  const team = `${url}/d/${id}`;
  const dialog = owner.getByRole("dialog");
  const body = owner.getByRole("textbox", { name: "文档内容", exact: true });
  await request(owner, `/files/${id}/share`, { userId: info.people.find((p) => p.login === "li").id, role: "read" });
  await owner.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await owner.goto(team);
  await body.waitFor();
  await owner.reload();
  await body.waitFor();
  await button(owner, "分享文档").click();
  await button(dialog, "创建并复制分享链接").waitFor();
  await snap(owner, "sharing-start");
  await button(dialog, "复制团队链接").click();
  await dialog.getByText("已复制团队链接").waitFor();
  const clipboard = () => owner.evaluate(() => navigator.clipboard.readText());
  assert.equal(await clipboard(), team);
  await button(dialog, "复制给 Agent").click();
  await dialog.getByText("已复制文档地址和 Agent 使用说明").waitFor();
  assert.ok((await clipboard()).includes(`${team}/agent.md`));
  assert.equal((await request(owner, `/files/${id}/link`)).code, null);
  pass("地址栏和团队链接刷新可直达原文，复制给 Agent 不会自动公开文档");
  await button(dialog, "创建并复制分享链接").click();
  await dialog.getByText("分享链接已创建并复制").waitFor();
  await owner.locator(".doc-share").getByText("已公开").waitFor();
  const href = await dialog.getByLabel("公开只读链接").inputValue();
  assert.match(href, /\/s\/[\w-]{32}$/);
  assert.equal(await clipboard(), href);
  await button(dialog, "复制给 Agent").click();
  await dialog.getByText("已复制文档地址和 Agent 使用说明").waitFor();
  const instructions = await clipboard();
  assert.ok(
    instructions.includes(`${href}/agent.md`) && instructions.includes(endpoint) && !instructions.includes("sc_doc_"),
  );
  await snap(owner, "sharing-active");
  const isolated = await owner
    .context()
    .browser()
    .newContext({ viewport: { width: 1280, height: 820 }, javaScriptEnabled: false });
  const reader = await isolated.newPage();
  reader.setDefaultTimeout(8000);
  const response = await reader.goto(href);
  assert.equal(response.status(), 200);
  assert.equal((await isolated.cookies()).length, 0);
  await reader.getByRole("heading", { name: title }).waitFor();
  assert.equal(await reader.locator("[contenteditable],script,textarea").count(), 0);
  await snap(reader, "public-desktop");
  await reader.setViewportSize({ width: 320, height: 700 });
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await snap(reader, "public-small");
  await reader.getByRole("link", { name: "Agent 使用指南" }).click();
  await reader.getByText("先确认授权", { exact: true }).waitFor();
  assert.ok(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await snap(reader, "guide-small");
  const md = await (await isolated.request.get(`${href}/agent.md`)).text();
  assert.ok(md.includes(endpoint) && md.includes("Authorization: Bearer $SUPERCHAT_API_KEY"));
  assert.equal((await isolated.request.get(endpoint)).status(), 401);
  pass("匿名且关闭 JavaScript 的桌面和 320 宽手机能读正文、打开指南，公开链接不能直接写入");
  await owner.bringToFront();
  await button(dialog, "个人 API 密钥").click();
  await dialog.getByLabel("密钥名称").fill("策划组 Codex");
  await snap(owner, "key-manager");
  await button(dialog, "创建个人密钥").click();
  const secret = await dialog.getByLabel("新建的个人密钥").inputValue();
  assert.ok(secret.startsWith("sc_doc_"));
  await button(dialog, "我已保存").click();
  await button(dialog, "撤销").first().waitFor();
  assert.equal(await dialog.getByLabel("新建的个人密钥").count(), 0);
  assert.ok(
    await owner.evaluate(
      (value) => ![localStorage, sessionStorage].some((storage) => JSON.stringify(storage).includes(value)),
      secret,
    ),
  );
  await button(dialog, "关闭").click();
  const headers = { Authorization: `Bearer ${secret}` };
  const read = () => isolated.request.get(endpoint, { headers });
  const post = (data) => isolated.request.post(endpoint, { headers, data });
  const initial = await (await read()).json();
  assert.equal(initial.canEdit, true);
  const payload = {
    version: initial.version,
    replacements: [
      { find: "30 人", text: "50 人" },
      { find: "3 月上旬", text: "3 月中旬" },
    ],
    comment: { quote: "50 人", body: "请核对邀请名单", mention: "li" },
  };
  const preview = await (await post({ ...payload, dryRun: true })).json();
  assert.ok(preview.markdown.includes("50 人"));
  assert.equal((await (await read()).json()).version, initial.version);
  assert.equal((await post(payload)).status(), 200);
  assert.equal((await post(payload)).status(), 409);
  await body.getByText("首轮邀请 50 人，3 月中旬开始。", { exact: true }).waitFor();
  await button(owner, "版本记录").click();
  await dialog.getByText(/陈明 · 外部 Agent（策划组 Codex）/).waitFor();
  await snap(owner, "external-history");
  await button(dialog, "关闭").click();
  const linked = await request(owner, `/files/${id}`);
  assert.equal(linked.comments[0].position.text, "50 人");
  const other = await open("li", 390, 844, { form: true, documentId: id });
  await wait(async () => (await state(other)).inbox.some((n) => n.thread === linked.comments[0].id), "notification");
  assert.equal(other.url(), team);
  await other.getByRole("heading", { name: title }).waitFor();
  assert.equal(await other.getByRole("textbox", { name: "文档内容", exact: true }).count(), 0);
  await button(other, "分享文档").tap();
  const menu = other.getByRole("dialog");
  await button(menu, "复制链接").waitFor();
  assert.equal(await button(menu, "关闭分享").count(), 0);
  await snap(other, "sharing-phone");
  await close(other);
  await reader.goto(href);
  const content = await reader.locator("article").innerText();
  assert.ok(content.includes("50 人") && !content.includes("策划组 Codex") && !content.includes("请核对邀请名单"));
  pass("无 Cookie 的 Agent 读取、预览、批量改写和行内通知成功，原作者实时看到版本署名，访客看不到讨论");
  const denied = await open("zhou", 780, 900);
  await denied.goto(team);
  await denied.getByText("无法访问此文档，请联系文档所有者确认权限").waitFor();
  assert.equal(await denied.getByText(title, { exact: true }).count(), 0);
  await close(denied);
  await owner.bringToFront();
  await button(owner, "分享文档").click();
  await button(dialog, "关闭分享").click();
  await button(dialog, "确认关闭").click();
  await button(dialog, "创建并复制分享链接").waitFor();
  assert.equal((await reader.goto(href)).status(), 404);
  assert.equal((await isolated.request.get(`${href}/agent.md`)).status(), 404);
  assert.equal((await read()).status(), 200);
  await button(dialog, "创建并复制分享链接").click();
  await dialog.getByText("分享链接已创建并复制").waitFor();
  const renewed = await dialog.getByLabel("公开只读链接").inputValue();
  assert.ok(renewed !== href);
  assert.equal((await isolated.request.get(href)).status(), 404);
  await button(dialog, "关闭").click();
  await owner.goto(url);
  await button(owner, "个人设置").first().click();
  await button(dialog, "个人 API 密钥").click();
  const row = dialog.locator(".key-row").filter({ hasText: "策划组 Codex" });
  await button(row, "撤销").click();
  await button(row, "确认撤销").click();
  await row.waitFor({ state: "detached" });
  assert.equal((await read()).status(), 401);
  assert.equal((await isolated.request.get(renewed)).status(), 200);
  await button(dialog, "关闭").click();
  pass("团队入口拦截未获权人员，关闭和重开会换链接，员工从头像撤销密钥后 API 立即拒绝");
  await owner
    .locator(".roomrow")
    .filter({ has: owner.locator(".rowtitle b", { hasText: "产品研发群" }) })
    .first()
    .click();
  await owner.locator(".roomtitle").filter({ hasText: "产品研发群" }).waitFor();
  await send(owner, `本轮说明 ${renewed} ，团队协作 ${team}`);
  for (const link of [renewed, team]) await owner.locator(`.chattext a[href="${link}"]`).first().waitFor();
  for (const [href, selector] of [
    [renewed, ".reader-content"],
    [team, ".writer"],
  ]) {
    const [opened] = await Promise.all([
      owner.waitForEvent("popup"),
      owner.locator(`.chattext a[href="${href}"]`).first().click(),
    ]);
    await opened.locator(selector).waitFor({ timeout: 11000 });
    assert.equal(opened.url(), href);
    await opened.close();
  }
  pass("群聊里的分享链接和团队链接可直接打开");
  await isolated.close();
  await close(owner);
}
