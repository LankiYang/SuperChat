import { strict as assert } from "node:assert";

export async function verifyApproval({ open, close, request, state, button, pass, task, nav, snap, wait }) {
  const author = await open(),
    recipient = await open("li", 820, 1180);
  const info = await state(author);
  const li = info.people.find((p) => p.login === "li").id;
  const group = "灰度发布审批";
  const { id: room } = await request(author, "/rooms", { name: group, members: [li] });
  const { id } = await request(author, "/files", {
    title: "本周灰度计划",
    lines: ["首批比例为 10%。", "二批比例为 10%。"],
  });
  const api = `/files/${id}`,
    doc = () => request(author, api);
  await request(author, `${api}/share`, { userId: li, role: "edit" });
  const rows = (p) => p.locator(".roomrow").filter({ hasText: group });
  await rows(author).first().click();
  await author.locator(".roomtitle").filter({ hasText: group }).waitFor();
  const compose = author.getByLabel("输入消息");
  const submit = async (text) => {
    await compose.fill(text);
    const message = author.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/messages" && r.request().method() === "POST",
    );
    await button(author, "发送消息").click();
    return (await (await message).json()).requestId;
  };
  const cmd = (label, amount) =>
    `@超信助手 把《本周灰度计划》里${label}比例从 10% 改为 ${amount}%，在这里评论，@李四 请确认排期。`;
  const first = await submit(cmd("首批", 15));
  const preview = author.locator(".docpane .inlinechange ins");
  await preview.filter({ hasText: "15%" }).waitFor();
  const p1 = await task(author, room, first, "pending");
  const second = await submit(cmd("二批", 18));
  await task(author, room, second, "pending");
  const cards = (p) => p.locator(".jobcard");
  await cards(author).nth(1).waitFor();
  await button(cards(author).nth(1), "查看预览").click();
  await preview.filter({ hasText: "18%" }).waitFor();
  await button(cards(author).nth(0), "查看预览").click();
  await preview.filter({ hasText: "15%" }).waitFor();
  await snap(author, "two-approvals");
  assert.equal((await doc()).changes.length, 0);
  assert.equal((await state(recipient)).inbox.filter((n) => n.file === id).length, 0);
  pass("桌面一次发起两项修改，任意切换审批卡片时能查看对应预览");
  const phone = await open("chen", 390, 844);
  await phone.locator(".roomtitle").filter({ hasText: group }).waitFor();
  await button(cards(phone).first(), "拒绝").tap();
  await cards(author).first().and(author.locator("[data-status=declined]")).waitFor();
  await request(author, `/requests/${first}`, { op: "approve", revision: p1.revision }, 409);
  assert.equal((await doc()).changes.length, 0);
  pass("手机拒绝同步至桌面，过期批准不能写入文档");
  const original = (await doc()).lines[1];
  await request(recipient, `${api}/edit`, {
    op: "edit",
    id: original.id,
    expected: original.text,
    text: "二批比例为 12%。",
  });
  await button(cards(author).nth(1), "批准执行").click();
  await cards(author).nth(1).and(author.locator("[data-status=conflict]")).waitFor();
  assert.equal((await doc()).lines[1].text, "二批比例为 12%。");
  assert.equal((await doc()).comments.length, 0);
  pass("审批期间他人已改目标句，旧批准停住且没有发评论");
  const third = await submit(cmd("首批", 19));
  await task(author, room, third, "pending");
  await request(author, `${api}/share`, { userId: li, role: "none" });
  await button(cards(author).nth(2), "批准执行").click();
  await task(author, room, third, "blocked");
  assert.equal((await doc()).lines[0].text, "首批比例为 10%。");
  await request(author, `${api}/share`, { userId: li, role: "comment" });
  await button(cards(author).nth(2), "重新检查").click();
  const ready = await task(author, room, third, "pending");
  assert.ok(ready.revision > 1);
  await nav(recipient, "文档").click();
  await recipient.locator(".file-item").filter({ hasText: "本周灰度计划" }).click();
  await recipient.getByText("首批比例为 10%。", { exact: true }).waitFor();
  await author
    .locator(".people-here")
    .getByText(/正在查看/)
    .first()
    .waitFor();
  await button(cards(phone).nth(2), "批准执行").tap();
  await recipient.locator(".agent-position").waitFor();
  assert.equal(await recipient.locator(".agent-change").innerText(), "19%");
  await task(author, room, third, "done");
  const done = await doc();
  assert.equal(done.lines[0].text, "首批比例为 19%。");
  assert.equal(done.lines[1].text, "二批比例为 12%。");
  assert.equal(done.changes.length, 2);
  assert.equal(done.comments.length, 1);
  await wait(async () => (await state(recipient)).inbox.filter((n) => n.file === id).length === 1, "new mention");
  pass("审批前撤销接收人权限会阻止修改，恢复后需重新批准，平板可见助手落笔");
  await close(recipient);
  const moved = done.lines[0];
  await request(author, `${api}/edit`, { op: "move", id: moved.id, version: done.version, delta: 1 });
  const later = await open("li", 390, 844);
  await button(later, "返回消息列表").tap();
  await nav(later, "通知").tap();
  await later.locator(".notice").filter({ hasText: "本周灰度计划" }).tap();
  await later.locator("mark.focused").waitFor();
  assert.equal(await later.locator("mark.focused").innerText(), "19%");
  const block = later.locator(".block").filter({ has: later.locator("mark.focused") });
  assert.equal(await block.getAttribute("id"), `block-${moved.id}`);
  await request(author, `${api}/edit`, { op: "edit", id: moved.id, expected: moved.text, text: "首批已结束。" });
  await later.locator(".thread.focused .orphan").waitFor();
  assert.equal(await later.locator("mark.focused").count(), 0);
  assert.match(await later.locator(".orphan").innerText(), /19%/);
  await snap(later, "orphan");
  pass("离线后段落移动仍定位正确，原文删除后保留讨论且不误标其他段落");
  await Promise.all([close(author), close(phone), close(later)]);
}
