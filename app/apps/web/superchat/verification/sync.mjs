import { strict as assert } from "node:assert";

export async function verifySync({ open, close, send, state, button, request, task, wait, pass }) {
  const owner = await open(),
    peer = await open("li", 1366, 768);
  const people = (await state(owner)).people;
  const li = people.find((p) => p.login === "li").id;
  const { id: room } = await request(owner, "/rooms", { name: "断线重连验收", members: [li] });
  const { id: fileId } = await request(owner, "/files", { title: "发布会地点", lines: ["发布地点暂定上海。"] });
  const route = `/files/${fileId}`;
  await request(owner, `${route}/share`, { userId: li, role: "read" });
  await peer.locator(".roomrow").filter({ hasText: "断线重连验收" }).click();
  const link = await send(owner, "请看地点安排。", room, { fileId });
  const edit = await send(owner, "@超信助手 把《发布会地点》里发布地点从上海改成北京。", room);
  const pending = await task(owner, room, edit.requestId, "pending");
  await peer.locator(".doclink").filter({ hasText: "发布会地点" }).waitFor();
  await peer.locator(".jobcard[data-status=pending]").waitFor();
  const input = peer.getByLabel("输入消息");
  await peer.context().setOffline(true);
  await peer.locator(".chathead .reconnecting").waitFor();
  const draft = "这段文字需要在重连后手动发送。";
  await input.fill(draft);
  await button(peer, "发送消息").click();
  await peer.locator(".toast").waitFor();
  assert.equal(await input.inputValue(), draft);
  const messages = Array.from({ length: 105 }, (_, i) => `进度记录 ${i + 1}`);
  for (const text of messages) await send(owner, text, room);
  await request(owner, `/requests/${pending.id}`, { op: "approve", revision: pending.revision });
  await wait(async () => (await request(owner, route)).version === 2, "early approval committed");
  await peer.context().setOffline(false);
  await peer.locator(".chathead .reconnecting").waitFor({ state: "hidden" });
  await peer
    .locator(".chattext")
    .filter({ hasText: messages.at(-1) })
    .waitFor();
  await peer.locator(".jobcard[data-status=done]").waitFor();
  const lines = await peer.locator(".chattext").allInnerTexts();
  assert.deepEqual(lines.slice(2), messages);
  assert.equal(await input.inputValue(), draft);
  await button(peer, "发送消息").click();
  await peer.locator(".chattext").filter({ hasText: draft }).waitFor();
  assert.equal(await peer.locator(".chattext").filter({ hasText: draft }).count(), 1);
  pass("断网时草稿保留，恢复后按序补齐 105 条消息、刷新早期审批，手动重发一次");
  await request(owner, `${route}/share`, { userId: li, role: "none" });
  await peer.getByText("已处理一份受限文档", { exact: true }).waitFor();
  assert.equal(await peer.locator(".doclink,.jobcard .jobinfo").count(), 0);
  const scope = await request(peer, `/rooms/${room}/messages?ids=${link.id},${edit.id}`);
  assert.equal(scope.messages.length, 2);
  assert.equal(scope.messages[0].file, undefined);
  assert.equal(scope.messages[1].request.plan, undefined);
  const outside = (await state(owner)).rooms.find((r) => r.name === "产品研发群").last.id;
  assert.deepEqual((await request(peer, `/rooms/${room}/messages?ids=${outside}`)).messages, []);
  pass("更早页面中的文档和卡片同步撤权，不能跨会话读取");
  await Promise.all([close(owner), close(peer)]);
}
