import { strict as assert } from "node:assert";

export async function verifyDirect({ open, close, state, request, button, pass, snap, wait }) {
  const author = await open("zhou", 1280, 800);
  const peer = await open("li", 390, 844);
  const third = await open("chen");
  const dialog = author.getByRole("dialog");
  await button(peer, "返回消息列表").tap();
  await button(author, "新建会话").click();
  await dialog.locator(".people-list .list-item").filter({ hasText: "李四" }).click();
  await button(dialog, "发起私聊").click();
  await author.locator(".roomtitle").filter({ hasText: "李四" }).waitFor();
  const info = await state(author);
  const room = info.rooms.find((r) => r.kind === "dm" && r.name === "李四");
  assert.equal(room.members.length, 2);
  const text = "周四下午评审 **初稿**，方便吗？";
  const answer = "可以，我带上新的原型。";
  const input = author.getByLabel("输入消息");
  await input.fill(text);
  await input.press("Enter");
  const row = peer.locator(".roomrow").filter({ has: peer.locator(".rowtitle b", { hasText: "周宁" }) });
  await row.locator(".count").filter({ hasText: /^1$/ }).waitFor();
  assert.equal((await state(peer)).rooms.find((r) => r.id === room.id).unread, 1);
  await row.tap();
  await peer.locator(".chattext").getByText(text, { exact: true }).waitFor();
  await wait(async () => (await state(peer)).rooms.find((r) => r.id === room.id).unread === 0, "read direct message");
  await peer.getByLabel("输入消息").fill(answer);
  await button(peer, "发送消息").tap();
  await author.locator(".chattext").getByText(answer, { exact: true }).waitFor();
  await snap(peer, "phone-private-message");
  pass("同事私聊双向实时收发，桌面按回车发送，手机未读加一、进入清零，普通消息保持原文");
  const again = await request(peer, "/rooms", { members: [info.me.userId] });
  assert.equal(again.id, room.id);
  await author.reload();
  await author
    .locator(".roomrow")
    .filter({ has: author.locator(".rowtitle b", { hasText: "李四" }) })
    .click();
  await author.locator(".chattext").getByText(answer, { exact: true }).waitFor();
  assert.deepEqual(await author.locator(".msg .chattext").allTextContents(), [text, answer]);
  assert.ok(!(await state(third)).rooms.some((r) => r.id === room.id));
  await request(third, `/rooms/${room.id}/messages`, undefined, 404);
  await request(third, "/messages", { channelId: room.id, clientId: crypto.randomUUID(), text: "越权尝试" }, 404);
  await snap(author, "desktop-private-message");
  pass("反向发起复用同一私聊，刷新保留顺序，非成员管理员不能读取或发言");
  await peer.setViewportSize({ width: 320, height: 700 });
  await button(peer.locator(".msg").filter({ hasText: text }), "引用消息").tap();
  const long = `评审前请确认这条记录 @${"project".repeat(12)}。`;
  await peer.getByLabel("输入消息").fill(long);
  await button(peer, "发送消息").tap();
  const reply = author.locator(".msg").filter({ hasText: long });
  await reply.locator(".quote").waitFor();
  assert.match(await reply.locator(".quote").innerText(), /周四下午评审/);
  await peer.locator(".chattext").filter({ hasText: long }).waitFor();
  for (const page of [peer, author]) {
    const overflows = await page
      .locator(".feed, .chattext")
      .evaluateAll((els) => els.some((el) => el.scrollWidth > el.clientWidth + 1));
    assert.equal(overflows, false);
  }
  await snap(peer, "phone-private-quote");
  await reply.locator(".quote").click();
  await author.locator(".selected-message .chattext").filter({ hasText: text }).waitFor();
  pass("窄屏私聊可引用和定位原文，长提及与回复可换行");
  await Promise.all([author, peer, third].map(close));
}
