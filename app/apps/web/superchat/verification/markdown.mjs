import { strict as assert } from "node:assert";

export async function verifyMarkdown({ open, close, button, state, request, pass, snap, url }) {
  const author = await open("chen", 1280, 980);
  const peer = await open("li", 390, 844);
  const start = await state(author);
  if (!start.model)
    await request(author, "/admin/model", {
      action: "connect",
      model: "deepseek-v4.1-flash-1017",
      revision: start.modelRevision,
      apiKey: `sk-${crypto.randomUUID()}`,
    });
  const group = "版本验收小组";
  const li = start.people.find((p) => p.login === "li").id;
  const { id } = await request(author, "/rooms", { name: group, members: [li] });
  const select = async (p) => {
    if (await button(p, "返回消息列表").isVisible()) await button(p, "返回消息列表").click();
    await p.locator(".roomrow").filter({ hasText: group }).first().click();
    await p.locator(".roomtitle").filter({ hasText: group }).waitFor();
  };
  await select(author);
  await select(peer);
  const send = async (t) => {
    await author.getByLabel("输入消息").fill(`@超信助手 ${t}`);
    await button(author, "发送消息").click();
  };
  await send("按模板总结发布进度");
  const reply = author.locator(".agentmsg .assistant-text").first();
  await reply.locator("h2 strong").filter({ hasText: "发布周报" }).waitFor();
  assert.equal(await reply.locator("ol > li").count(), 2);
  const tasks = reply.locator("ol ul input");
  assert.equal(await tasks.count(), 2);
  assert.ok(
    (await tasks.first().isChecked()) && !(await tasks.last().isChecked()) && (await tasks.first().isDisabled()),
  );
  assert.equal(await reply.locator("em").innerText(), "顺利");
  assert.equal(await reply.locator("del").innerText(), "旧版");
  assert.equal(await reply.locator("p code").innerText(), "v2");
  assert.equal(await reply.locator("th").count(), 5);
  assert.equal(await reply.locator("tbody td strong").innerText(), "100%");
  assert.equal(await reply.locator("blockquote").innerText(), "下一步核验手机端。");
  const link = reply.locator("a");
  assert.equal(await link.getAttribute("href"), "https://example.org/guide");
  assert.match(await link.getAttribute("rel"), /noreferrer/);
  const preview = await author.locator(".roomrow.selected .rowdesc").first().innerText();
  assert.ok(preview.includes("发布周报") && !preview.includes("**") && !preview.includes("##"));
  await snap(author, "markdown");
  pass("群聊助手回复显示标题、粗斜体、删除线、嵌套任务、表格、链接、引用和代码，会话摘要显示纯文本");
  const history = await request(author, `/rooms/${id}/messages`);
  const raw = history.messages.at(-1).request.plan.answer;
  assert.ok(raw.startsWith("## **发布周报**"));
  await author.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await author.bringToFront();
  const copy = async (label, value) => {
    await button(author, label).click();
    await author.waitForFunction((v) => navigator.clipboard.readText().then((t) => t === v), value);
  };
  await copy("复制代码", await reply.locator("pre code").textContent());
  await copy("复制回复", raw);
  await button(author.locator(".agentmsg"), "详情").click();
  await author.getByRole("dialog").locator(".assistant-text tbody td strong").waitFor();
  await author.keyboard.press("Escape");
  await author.reload();
  await select(author);
  await reply.locator("h2 strong").waitFor();
  pass("原文入库，复制回复保留 Markdown，代码独立复制，操作详情和刷新后的历史回复同样排版");
  const mobile = peer.locator(".agentmsg .assistant-text").first();
  await mobile.locator("tbody td strong").waitFor();
  for (const width of [390, 320]) {
    await peer.setViewportSize({ width, height: 844 });
    await mobile.locator("h2").evaluate((el) => el.scrollIntoView({ block: "start" }));
    const head = await mobile.locator("h2").boundingBox();
    const avatar = await peer.locator(".agentmsg .face").first().boundingBox();
    assert.ok(head.y > avatar.y + avatar.height, "assistant heading clears avatar");
    for (const css of [".md-table", "pre"]) {
      const ok = await mobile.locator(css).evaluate((el) => {
        const { left, right } = el.getBoundingClientRect();
        el.scrollLeft = 80;
        const moved = el.scrollLeft > 0;
        el.scrollLeft = 0;
        return (
          moved && left >= 0 && right <= window.innerWidth && document.documentElement.scrollWidth <= window.innerWidth
        );
      });
      assert.ok(ok, `${width} / ${css} should scroll within the message`);
    }
    await snap(peer, `markdown-${width}`);
  }
  pass("另一名群成员可见相同排版，390 和 320 宽度的表格及代码在气泡内独立滚动");
  const before = (await state(peer)).inbox.map((item) => item.id);
  await send("展示安全示例");
  const unsafe = author.locator(".agentmsg .assistant-text").last();
  await unsafe.locator("summary").click();
  await unsafe.locator("details strong").filter({ hasText: "仅示例" }).waitFor();
  assert.equal(await unsafe.locator("img,script,iframe,object,video,svg,a[href^='javascript:']").count(), 0);
  assert.match(await unsafe.innerText(), /<script>/);
  assert.equal(await unsafe.locator("a").count(), 1);
  assert.deepEqual(
    (await state(peer)).inbox.map((item) => item.id),
    before,
  );
  pass("模型回复中的 HTML 不执行、危险链接不可点击、图片不自动请求，正文 @ 同事不触发通知");
  await Promise.all([author, peer].map(close));
}
