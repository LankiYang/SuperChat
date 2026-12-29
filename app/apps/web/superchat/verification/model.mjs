import { strict as assert } from "node:assert";
import { verifyAgent } from "./agent.mjs";

export async function verifyModel({ open, close, button, nav, request, state, wait, pass, snap }) {
  const admin = await open();
  const panel = admin.getByRole("dialog");
  const member = await open("li", 390, 844);
  if (await button(member, "返回消息列表").count()) await button(member, "返回消息列表").tap();
  await nav(member, "助手").tap();
  await member.locator(".tool-card").first().waitFor();
  assert.equal(await button(member, "接入 API Key").count(), 0);
  await request(member, "/admin/model", {}, 403);
  await nav(admin, "助手").click();
  await button(admin, "接入 API Key").click();
  const field = panel.getByLabel("API Key", { exact: true });
  const item = panel.getByLabel("模型 ID");
  const model = await item.inputValue();
  assert.equal(await field.getAttribute("type"), "password");
  await field.fill(`sk-${crypto.randomUUID()}`);
  await button(panel, "验证并启用").click();
  await panel.waitFor({ state: "hidden" });
  await admin
    .getByText(/本次验证使用 74 个 Token/)
    .first()
    .waitFor();
  await member.locator(".tool-card").getByText(model, { exact: false }).first().waitFor();
  assert.equal(await button(member, "管理 API Key").count(), 0);
  assert.equal((await state(member)).model, model);
  await snap(member, "member-model");
  pass("仅管理员可以接入企业密钥，生效后手机端同步显示模型");
  await button(member.locator(".tool-card").first(), "私聊").tap();
  await button(member, "重构文档").waitFor();
  await snap(member, "welcome-model");
  await button(member, "重构文档").tap();
  const draft = member.getByLabel("输入消息");
  assert.match(await draft.inputValue(), /重构/);
  assert.equal(await member.locator(".msg").count(), 0);
  await draft.fill("");
  const memberDialog = member.getByRole("dialog");
  async function toggleReadOnly() {
    await button(member, "助手工作模式").tap();
    await memberDialog.getByText("仅允许读取，禁止代写和评论", { exact: true }).tap();
    await button(memberDialog, "保存设置").tap();
    await memberDialog.waitFor({ state: "hidden" });
  }
  await toggleReadOnly();
  await button(member, "总结文档").waitFor();
  assert.equal(await button(member, "重构文档").count(), 0);
  await toggleReadOnly();
  await button(member, "重构文档").waitFor();
  await button(member, "返回消息列表").tap();
  await nav(member, "助手").tap();
  pass("已接模型的手机端可填入重构指令，未发送时不会调用助手，只读时仅提供查询入口");
  await button(admin, "管理 API Key").click();
  assert.equal(await field.inputValue(), "");
  await item.fill("refused-model");
  await button(panel, "验证并启用").click();
  await panel.getByRole("alert").waitFor();
  assert.equal((await state(admin)).model, model);
  assert.equal(await field.inputValue(), "");
  await admin.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  pass("验证失败保留旧模型，重新打开设置时密钥输入框为空");
  await nav(admin, "消息").click();
  const li = (await state(admin)).people.find((p) => p.login === "li").id;
  const group = "官方助手联调";
  await request(admin, "/rooms", { name: group, members: [li] });
  const { id } = await request(admin, "/files", {
    title: "本期测试规则",
    lines: ["充值返利为 10%。", "邀请返利为 10%。"],
  });
  await request(admin, `/files/${id}/share`, { userId: li, role: "comment" });
  await admin.locator(".roomrow").filter({ hasText: group }).first().click();
  await admin.locator(".roomtitle").filter({ hasText: group }).waitFor();
  await admin.getByLabel("输入消息").fill("@超信助手 把《本期测试规则》中的充值返利上调至 16%，@李四 请确认排期");
  await admin.locator(".model-notice").getByText(/百炼/).waitFor();
  await button(admin, "发送消息").click();
  const card = admin.locator(".jobcard[data-status=pending]");
  await button(card, "详情").click();
  await panel.locator(".jobfacts").getByText(model, { exact: false }).waitFor();
  await panel
    .locator(".jobfacts")
    .getByText(/输入 159 · 输出 63/)
    .waitFor();
  await panel
    .locator(".jobfacts")
    .getByText(/输入含缓存 36/)
    .waitFor();
  await snap(admin, "model-tokens");
  await admin.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await button(card, "拒绝").click();
  await admin.locator(".jobcard[data-status=declined]").waitFor();
  pass("输入区提示模型服务，发起人可在详情查看实际模型和 Token 用量");
  await verifyAgent({ page: admin, member, id, snap, pass, wait, button, request, state });
  await admin.reload();
  await nav(admin, "助手").click();
  await button(admin, "管理 API Key").click();
  await panel.waitFor();
  await snap(admin, "managed-model");
  await button(panel, "断开连接，改用本地规则").click();
  await button(panel, "确认断开").click();
  await panel.waitFor({ state: "hidden" });
  await wait(async () => (await state(member)).model === null, "解除百炼连接");
  await member
    .locator(".tool-card")
    .getByText(/本地规则/)
    .first()
    .waitFor();
  pass("管理员确认断开，其他端回到本地规则");
  await Promise.all([admin, member].map(close));
}
