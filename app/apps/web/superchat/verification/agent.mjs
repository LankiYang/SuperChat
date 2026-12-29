import { strict as assert } from "node:assert";

export async function verifyAgent({ page, button, pass, request, state, snap, wait, id, member }) {
  const send = async (text) => {
    await page.getByLabel("输入消息").fill(`@超信助手 ${text}`);
    await button(page, "发送消息").click();
  };
  const file = () => request(page, `/files/${id}`);
  const dialog = page.getByRole("dialog");
  const last = page.locator(".agentmsg").last();
  await send("重构本期测试规则，划分规则和生效范围，返利分别改为 20% 和 12%");
  const panel = page.locator(".docpane");
  const card = last.locator(".jobcard[data-status=pending]");
  await card.waitFor();
  await card.getByText(/查看全部/).click();
  await dialog
    .locator(".agent-steps")
    .getByText(/已核对/)
    .waitFor();
  await dialog
    .locator(".jobfacts")
    .getByText(/3 轮决策 · 3 次工具调用/)
    .waitFor();
  assert.ok((await dialog.locator(".change-entry").count()) >= 4);
  await snap(page, "agent-steps");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  if (await button(card, "查看预览").isVisible()) await button(card, "查看预览").click();
  await panel.getByText("生效范围", { exact: true }).first().waitFor();
  await panel
    .getByText(/会员可用/)
    .first()
    .waitFor();
  assert.equal((await file()).version, 1);
  await snap(page, "agent-preview");
  await button(card, "批准执行").click();
  await wait(async () => (await file()).version === 2, "批准整份重构");
  assert.equal((await file()).lines.length, 5);
  pass("重构在批准前仅显示多段预览，详情有工具调用次数，批准后只写一个版本");
  const tool = (await state(page)).tools.find((t) => t.kind === "official");
  await request(page, `/tools/${tool.id}/settings`, { mode: "auto" });
  await send("改生效范围，改为所有用户");
  await wait(async () => (await file()).version === 3, "省略标题的连续修改");
  assert.equal((await file()).lines.at(-1).text, "所有用户可用。");
  await button(last, "撤销修改").click();
  await button(dialog, "撤销这次修改").click();
  await wait(async () => (await file()).version === 4, "整批撤销");
  assert.equal((await file()).lines.at(-1).text, "会员可用。");
  await last.getByText("已撤销", { exact: true }).waitFor();
  pass("无审批模式沿用上一份文档，撤销恢复正文并保留历史");
  await send("我们来聊天");
  await last
    .locator(".assistant-text")
    .filter({ hasText: /聊点什么/ })
    .waitFor();
  assert.equal(await last.locator(".choices").count(), 0);
  assert.equal((await file()).version, 4);
  await snap(page, "agent-chat");
  await request(page, `/tools/${tool.id}/settings`, { mode: "ask" });
  if (await button(member, "返回消息列表").isVisible()) await button(member, "返回消息列表").tap();
  pass("聊天直接回复，无文档选择也无写入");
}
