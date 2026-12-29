import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { cli, connect, exchange, invoke, originOf } from "../../../server/superchat-agent.mjs";

// Launch a local fixture in place of either provider. Pairing, HTTP, WebSocket,
// stdin/stdout, JSON validation, persistence and authorization run end to end.
export async function verifyConnection({
  open,
  close,
  state,
  request,
  send,
  task,
  wait,
  pass,
  url,
  button,
  nav,
  snap,
}) {
  assert.throws(() => originOf("http://untrusted.example.com"));
  assert.throws(() => originOf("https://one:two@example.com"));
  const owner = await open("chen"),
    peer = await open("li", 800, 1100);
  const info = await state(owner);
  const room = info.rooms.find((r) => r.name === "产品研发群").id;
  const { id: fileId } = await request(owner, "/files", {
    title: "连接器测试",
    lines: ["接口版本为 1.0。", "展示版本为 1.0。"],
  });
  const target = info.people.find((p) => p.login === "li");
  await request(owner, `/files/${fileId}/share`, { role: "comment", userId: target.id });
  const downloaded = await owner.context().request.get(`${url}/api/connector`);
  assert.equal(downloaded.status(), 200);
  assert.match(downloaded.headers()["content-disposition"], /superchat-agent\.mjs/);
  for (const kind of ["codex", "claude"]) {
    const tool = info.tools.find((t) => t.kind === kind);
    const api = `/tools/${tool.id}`;
    const version = kind === "codex" ? ["1.0", "1.1"] : ["1.1", "1.2"];
    const command =
      "@" +
      tool.name +
      " 把《连接器测试》里的接口版本从 " +
      version[0] +
      " 改成 " +
      version[1] +
      "，在这里评论，@李四 请确认。";
    const offline = await send(owner, command, room);
    await task(owner, room, offline.requestId, "offline");
    await request(peer, `${api}/pair`, {}, 403);
    const { code } = await request(owner, `${api}/pair`, {});
    const token = await exchange(url, code, kind);
    await assert.rejects(exchange(url, code, kind));
    const args = cli(kind);
    const mock = {
      bin: process.execPath,
      prefix: [fileURLToPath(new URL("./provider-fixture.mjs", import.meta.url)), kind],
      options: args.options,
    };
    const replies = [];
    let calls = 0;
    let ready = false;
    const disconnect = connect(
      url,
      token,
      kind,
      async (body, signal) => {
        calls++;
        const json = JSON.parse(body.split("\n").at(-1));
        const context = JSON.parse(json.messages[0].content);
        assert.equal(context.documents[0].title, "连接器测试");
        assert.match(context.instruction, /接口版本/);
        if (calls > 1)
          assert.ok(
            json.messages.some(
              (message) =>
                Array.isArray(message.content) &&
                message.content.some((block) => block.type === "tool_result" && block.content.includes("接口版本")),
            ),
          );
        assert.ok(!JSON.stringify(json.messages).includes("邀请返利"));
        const out = await invoke(mock, body, signal);
        replies.push(out);
        return out;
      },
      (line) => {
        ready = line.startsWith("已连接");
      },
    );
    try {
      await wait(() => ready, `paired ${kind}`);
      await wait(async () => (await state(owner)).tools.find((t) => t.id === tool.id).online, "visible status");
      const prior = await task(owner, room, offline.requestId, "offline");
      assert.equal(prior.status, "offline");
      assert.equal(replies.length, 0);
      await nav(owner, "助手").click();
      const settings = owner.locator(".tool-card").filter({ hasText: tool.name }).first();
      await button(settings, "审批模式").click();
      const modal = owner.getByRole("dialog");
      await modal.getByText("仅允许助手读取选定文档", { exact: true }).click();
      await modal.locator(".agent-files").waitFor();
      await button(modal, "保存设置").click();
      await modal.waitFor({ state: "hidden" });
      const denied = await send(owner, command, room, { fileId });
      await task(owner, room, denied.requestId, "blocked");
      assert.equal(calls, 0);
      await button(settings, "审批模式").click();
      await modal.locator(".agent-files .list-item").filter({ hasText: "连接器测试" }).click();
      await snap(owner, `${kind}-scope`);
      await button(modal, "保存设置").click();
      await modal.waitFor({ state: "hidden" });
      const scope = (await state(owner)).tools.find((t) => t.id === tool.id);
      assert.deepEqual(scope.documentIds, [fileId]);
      pass(`${tool.name} 独立文档授权会在调用设备前拦截未授权请求`);
      const msg = await send(owner, command, room);
      const proposed = await task(owner, room, msg.requestId, "pending");
      assert.ok(proposed.plan.patch.rows[0].before.text.includes(version[0]));
      assert.equal(proposed.plan.replacement, version[1]);
      assert.equal(replies.length, 3);
      const action = { op: "approve", revision: proposed.revision };
      await request(peer, `/requests/${proposed.id}`, action, 403);
      await Promise.all([
        request(owner, `/requests/${proposed.id}`, action),
        request(owner, `/requests/${proposed.id}`, action),
      ]);
      const result = await task(owner, room, proposed.id, "done");
      const doc = await request(peer, `/files/${fileId}`);
      assert.equal(doc.lines[0].text, `接口版本为 ${version[1]}。`);
      assert.equal(doc.lines[1].text, "展示版本为 1.0。");
      assert.equal(doc.comments.at(-1).position.text, version[1]);
      assert.equal(doc.comments.at(-1).kind, kind);
      assert.equal(doc.changes.length, kind === "codex" ? 1 : 2);
      const alerts = (await state(peer)).inbox.filter((n) => n.thread === result.thread);
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].agentKind, kind);
      await request(owner, `${api}/disconnect`, {});
      await wait(async () => !(await state(owner)).tools.find((t) => t.id === tool.id).online, "revocation");
      pass(`${tool.name} 连接器配对、离线隔离、受控进程、重复批准、通知、撤销配对`);
    } finally {
      disconnect();
    }
  }
  await Promise.all([close(owner), close(peer)]);
}
