import { strict as assert } from "node:assert";

export async function verifyChat({ open, close, state, request, button, nav, pass, snap, wait }) {
  const author = await open(),
    peer = await open("li", 390, 844),
    other = await open("zhou", 980, 900);
  const modal = author.getByRole("dialog");
  const input = author.getByLabel("输入消息");
  const group = "上线安排";
  await button(author, "新建会话").click();
  await modal.getByLabel("群名称").fill(group);
  await modal.locator(".people-list .list-item").filter({ hasText: "李四" }).click();
  await modal.locator(".people-list .list-item").filter({ hasText: "林悦" }).click();
  // Simulate a congested workspace refresh. A successfully created conversation must open independently.
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const statePath = `${new URL(author.url()).origin}/api/state`;
  const slow = async (route) => {
    await hold;
    await route.continue();
  };
  await author.route(statePath, slow);
  try {
    await button(modal, "创建群聊").click();
    await author.locator(".roomtitle").filter({ hasText: group }).waitFor({ timeout: 6500 });
  } finally {
    release();
    // Drain held requests before removing the page route. The context-wide network guard stays in place.
    await author.unrouteAll({ behavior: "wait" });
  }
  pass("工作区列表尚未刷新时也能立即进入刚创建的会话");
  const info = await state(author);
  const room = info.rooms.find((r) => r.name === group);
  assert.equal(room.members.length, 3);
  assert.ok(!(await state(other)).rooms.some((r) => r.id === room.id));
  await request(other, `/rooms/${room.id}/messages`, undefined, 404);
  await button(peer, "返回消息列表").tap();
  await nav(peer, "通知").tap();
  await input.fill("@li");
  await author.locator(".suggestions b").filter({ hasText: "李四" }).waitFor();
  await input.press("Enter");
  assert.equal(await input.inputValue(), "@李四 ");
  await input.press("End");
  await input.pressSequentially("请核对上线日期。");
  await input.press("Enter");
  await author.locator(".msg").filter({ hasText: "请核对上线日期" }).first().waitFor();
  await peer.locator(".notice").filter({ hasText: group }).first().tap();
  await peer.locator(".selected-message").filter({ hasText: "请核对上线日期" }).waitFor();
  pass("新建群聊、隔离非成员、输入 @ 选人、通知直达群消息");
  await author.locator(".msg").first().hover();
  await button(author, "引用消息").first().click();
  await input.fill("明天下午评审。");
  await button(author, "发送消息").click();
  const quoted = peer.locator(".msg").filter({ hasText: "明天下午评审" });
  await quoted.locator(".quote").waitFor();
  assert.match(await quoted.locator(".quote").innerText(), /请核对上线日期/);
  await author.keyboard.press("Control+k");
  await modal.locator("input").first().fill("明天下午评审");
  await modal.locator(".list-item").filter({ hasText: "明天下午评审" }).press("Enter");
  await author.locator(".selected-message").filter({ hasText: "明天下午评审" }).waitFor();
  await snap(author, "chat");
  pass("回复引用和搜索可重新定位到对应消息");
  const { id } = await request(author, "/files", {
    title: "上线复盘",
    lines: ["上线日期暂定周一。", "复盘日期暂定周五。"],
  });
  await wait(async () => (await state(author)).files.some((f) => f.id === id), "new file");
  await button(author, "关联文档").click();
  await modal.locator(".file-item").filter({ hasText: "上线复盘" }).click();
  await input.fill("这是内部版本。");
  await input.press("Enter");
  await author.locator(".doclink").filter({ hasText: "上线复盘" }).waitFor();
  await peer.locator(".chattext").filter({ hasText: "这是内部版本" }).waitFor();
  assert.equal(await peer.getByText("上线复盘", { exact: true }).count(), 0);
  await request(peer, `/files/${id}`, undefined, 403);
  pass("将文档链接发到群里不会额外授权");
  await request(author, `/files/${id}/share`, {
    userId: info.people.find((p) => p.login === "li").id,
    role: "comment",
  });
  await nav(author, "助手").click();
  const official = author.locator(".tool-card").filter({ hasText: "官方助手" }).first();
  await button(official, "审批模式").click();
  await modal.locator(".list-item").filter({ hasText: "无审批模式" }).click();
  await button(modal, "保存设置").click();
  await button(official, "无审批模式").waitFor();
  await button(official, "私聊").click();
  await author.locator(".roomtitle").filter({ hasText: "超信助手" }).waitFor();
  const privateRoom = (await state(author)).rooms.find(
    (r) => r.agentId === info.tools.find((t) => t.kind === "official").id,
  );
  assert.ok(privateRoom);
  await request(peer, `/rooms/${privateRoom.id}/messages`, undefined, 404);
  await input.fill("把《上线复盘》里的上线日期从周一改成周二，在这句话上评论，@李四 请确认排期。");
  await input.press("Enter");
  await author.locator(".jobcard[data-status=done]").first().waitFor();
  const result = await request(peer, `/files/${id}`);
  assert.equal(result.lines[0].text, "上线日期暂定周二。");
  assert.equal(result.comments[0].position.text, "周二");
  assert.equal((await state(peer)).inbox.filter((n) => n.file === id).length, 1);
  await snap(author, "private");
  pass("私聊官方助手无审批执行，其他同事只收到有权访问的评论");
  await button(author, "助手工作模式").click();
  await modal.locator(".list-item").filter({ hasText: "审批模式" }).first().click();
  await button(modal, "保存设置").click();
  await modal.waitFor({ state: "hidden" });
  await Promise.all([close(author), close(peer), close(other)]);
}
