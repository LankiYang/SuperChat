import { strict as assert } from "node:assert";
export async function verifySheets({ open, close, button, nav, state, request, wait, pass, snap }) {
  const author = await open("chen", 1280, 850);
  const dialog = author.getByRole("dialog");
  const start = await state(author);
  if (!start.model)
    await request(author, "/admin/model", {
      action: "connect",
      model: "deepseek-v4.1-flash-1017",
      revision: start.modelRevision,
      apiKey: `sk-${crypto.randomUUID()}`,
    });
  const tool = start.tools.find((t) => t.kind === "official");
  await request(author, `/tools/${tool.id}/settings`, { mode: "ask", readOnly: false, documentIds: null });
  const li = start.people.find((p) => p.login === "li").id;
  const docs = async () => {
    await nav(author, "文档").click();
    await author.locator(".file-create").waitFor();
  };
  const add = async (kind) => {
    const multi = kind === "多维表格";
    await author.locator(".file-create button").filter({ hasText: kind }).click();
    await button(dialog, multi ? "项目示例" : "销售示例").click();
    await button(dialog, `创建${kind}`).click();
    await author.locator(".native-grid").waitFor();
    await dialog.waitFor({ state: "hidden" });
    return (await state(author)).files.find((f) => f.title === (multi ? "迭代事项" : "销售台账")).id;
  };
  const cell = (addr, page = author) => page.locator(`[data-cell="${addr}"]`);
  const grid = author.locator(".book-pane");
  const formula = author.getByLabel("单元格内容或公式");
  const geometry = async (page) => {
    const measures = await page.evaluate(() => {
      const panel = document.querySelector(".book-pane");
      const shown = Array.from(
        panel.querySelectorAll(
          ".dochead button,.grid-title button,.sheet-actions button,.grid-download,.formula-bar button,.book-tabs > button,.mobileapprove button",
        ),
      ).filter((b) => b.offsetWidth > 0);
      return {
        page: document.documentElement.scrollWidth - innerWidth,
        overflow: panel.scrollWidth - panel.clientWidth,
        clipped: shown
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.left < -2 ||
              r.right > innerWidth + 2 ||
              !el.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2))
            );
          })
          .map((b) => b.getAttribute("aria-label") || b.innerText),
        height: panel.querySelector(".book-main").clientHeight,
      };
    });
    assert.ok(
      measures.page < 3 && measures.overflow < 3 && measures.height > 120 && !measures.clipped.length,
      JSON.stringify(measures),
    );
  };
  await docs();
  await snap(author, "documents");
  const id = await add("电子表格");
  const url = `/files/${id}`;
  const file = () => request(author, url);
  await cell("E2").click();
  assert.equal(await formula.inputValue(), "=C2*D2");
  await geometry(author);
  await snap(author, "sales");
  await cell("C2").click();
  await author.keyboard.press("ArrowRight");
  await wait(async () => (await author.getByLabel("当前地址").inputValue()) === "D2", "键盘导航");
  await author.keyboard.press("ArrowLeft");
  await wait(async () => (await author.getByLabel("当前地址").inputValue()) === "C2", "返回数量");
  await formula.fill("17");
  await formula.press("Enter");
  await wait(async () => (await file()).book.sheets[0].cells.E2.number === 5440, "公式联动");
  await wait(async () => (await cell("E2").innerText()) === "5440", "网页重算");
  await formula.fill("23");
  await formula.press("Escape");
  assert.equal(await formula.inputValue(), "17");
  await cell("C2").click();
  await cell("C2").evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "12\t320\n8\t680\n");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await wait(async () => (await file()).book.sheets[0].cells.E2.number === 3840, "粘贴");
  await cell("E2").click();
  await button(grid, "按当前列升序").click();
  assert.equal(await author.locator(".matrix-row").nth(1).locator(".grid-value").first().innerText(), "华南");
  await button(grid, "按当前列降序").click();
  await button(grid, "清除排序").click();
  await button(grid, "筛选表格").click();
  await grid.getByLabel("筛选内容").fill("华东");
  assert.equal(await grid.locator(".matrix-row").count(), 3);
  await button(grid, "清除筛选").click();
  await wait(async () => (await cell("C2").innerText()) === "12", "清除筛选");
  assert.equal((await file()).version, 3);
  pass("原生电子表格支持键盘切换、回车保存、取消、矩形粘贴、公式重算与非破坏排序筛选");
  await request(author, `${url}/share`, { userId: li, role: "comment" });
  const phone = await open("li", 390, 844);
  if (await button(phone, "返回消息列表").isVisible()) await button(phone, "返回消息列表").tap();
  await nav(phone, "通知").tap();
  const memberCount = await phone.locator(".notice").count();
  await button(grid, "问助手").click();
  await dialog
    .getByLabel("私聊指令")
    .fill("按区域汇总本月销售额，在新工作表生成图表，保留原表公式，在华东金额评论 @李四 请核对华东收入");
  await button(dialog, "发送给助手").click();
  await dialog.waitFor({ state: "hidden" });
  const card = author.locator(".agentmsg .jobcard").last();
  await card.locator(".grid-diff").waitFor({ timeout: 18000 });
  const handle = author.locator(".agentmsg .jobcard[data-status=pending]").last();
  await handle.waitFor();
  await grid.locator(".book-chart").waitFor();
  assert.equal((await file()).book.sheets.length, 1);
  assert.equal(await phone.locator(".notice").count(), memberCount);
  await snap(author, "sheet-preview");
  await button(grid, "原文").click();
  await grid.locator(".book-chart").waitFor({ state: "hidden" });
  await button(grid, "修改预览").click();
  await grid.locator(".book-chart").waitFor();
  pass("从表格打开私聊，原表和图表预览可切换，批准前同事没有收到提醒");
  await button(handle, "批准执行").click();
  await author.locator(".agentmsg .jobcard[data-status=done]").last().waitFor();
  await wait(async () => (await file()).comments.length === 1, "留言");
  await wait(async () => (await phone.locator(".notice").count()) === memberCount + 1, "到账");
  await phone.locator(".notice").filter({ hasText: "销售台账" }).first().tap();
  await phone.locator(".grid-notes .thread.focused").waitFor();
  assert.equal(await cell("B2", phone).innerText(), "7920");
  assert.equal(await phone.getByLabel("当前地址").inputValue(), "B2");
  assert.equal(await phone.getByLabel("单元格内容或公式").getAttribute("readonly"), "");
  await geometry(phone);
  await snap(phone, "sheet-phone");
  await phone.getByLabel("回复评论", { exact: true }).fill("本月金额已核对");
  await button(phone, "发送回复").tap();
  await wait(async () => (await file()).comments.length === 2, "手机回复");
  await button(grid, "全屏文档").click();
  await button(grid, "本月汇总").click();
  if (await button(grid, "收起单元格评论").isVisible()) await button(grid, "收起单元格评论").click();
  await grid.locator(".book-chart").waitFor();
  assert.equal(
    await grid
      .locator(".chart-total")
      .innerText()
      .then((v) => v.includes("17,840")),
    true,
  );
  await snap(author, "sheet-chart");
  pass("审批一次写入新工作表并保留公式，手机收到一条通知并定位 B2，评论权限可以回复");
  const download = author.waitForEvent("download");
  await grid.getByText("导出 Excel").click();
  const xlsx = await download;
  assert.ok(xlsx.suggestedFilename().endsWith(".xlsx"));
  const tmp = await xlsx.path();
  // Reuse a real second browser session and upgrade its role in place.
  await request(author, `${url}/share`, { userId: li, role: "edit" });
  const phoneValue = phone.getByLabel("单元格内容或公式");
  await wait(async () => await phoneValue.isEditable(), "手机接收实时授权");
  await button(phone, "销售明细").tap();
  await cell("C2", phone).tap();
  await phoneValue.fill("17");
  await button(phone, "保存单元格").tap();
  await wait(async () => (await file()).book.sheets[0].cells.E2.number === 5440, "同事修改源表");
  await wait(async () => (await cell("B2").innerText()) === "9520", "另一端汇总重算");
  await wait(async () => (await grid.locator(".chart-total").innerText()).includes("19,440"), "图表实时联动");
  assert.equal((await file()).comments[0].position?.text, "9520");
  await request(author, `${url}/share`, { userId: li, role: "comment" });
  await wait(async () => !(await phoneValue.isEditable()), "手机收回编辑权限");
  pass("手机实时取得编辑权限并改销量，桌面汇总、图表和评论同步更新，撤权后无法编辑");
  await button(grid, "关闭文档").click();
  await docs();
  await author.locator(".file-create button").filter({ hasText: "电子表格" }).click();
  await button(dialog, "导入文件").click();
  await dialog.locator("#sc-upload").setInputFiles({
    name: "导入副本.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: await (await import("node:fs/promises")).readFile(tmp),
  });
  await button(dialog, "导入电子表格").click();
  await button(grid, "本月汇总").click();
  await cell("B2").click();
  assert.match(await formula.inputValue(), /SUMIFS/);
  assert.equal(await cell("B2").innerText(), "7920");
  assert.equal(
    (await state(phone)).files.some((f) => f.title === "导入副本"),
    false,
  );
  pass("通过网页下载 Excel 并导入为私有副本，跨表公式和值保持一致");
  await button(grid, "插入图表").click();
  await dialog.locator("#sc-chart-title").fill("各区营业额");
  await dialog.locator("#sc-chart-range").fill("A1:B4");
  await dialog.getByRole("combobox", { name: "图表类型" }).click();
  await author.getByRole("option", { name: "折线图", exact: true }).click();
  await button(dialog, "保存图表").click();
  await grid.locator(".book-chart").filter({ hasText: "各区营业额" }).waitFor();
  assert.ok((await grid.locator(".chart-total").innerText()).includes("17,840"));
  await button(grid, "新建工作表").click();
  await dialog.getByLabel("工作表名称").fill("测算");
  await button(dialog, "保存").click();
  await button(grid, "测算").click();
  const locate = async (address) => {
    const field = grid.getByLabel("当前地址");
    await field.fill(address);
    await field.press("Enter");
    await wait(async () => (await field.inputValue()) === address, `跳转到 ${address}`);
    await cell(address).waitFor();
    await wait(
      () =>
        cell(address).evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }),
      `选中单元格可见 ${address}`,
    );
  };
  await locate("T4000");
  assert.ok((await grid.locator(".matrix-row").count()) < 80);
  await formula.fill("=11*680");
  await formula.press("Enter");
  await wait(async () => (await cell("T4000").innerText()) === "7480", "远处公式计算");
  await locate("A1");
  await locate("T4000");
  assert.equal(await formula.inputValue(), "=11*680");
  pass("手工创建折线图和工作表，虚拟滚动精确定位 T4000 并保留公式");
  await button(grid, "关闭文档").click();
  await docs();
  const base = await add("多维表格");
  const latest = () => request(author, `/files/${base}`);
  await button(grid, "看板").click();
  await grid.locator(".record-card").filter({ hasText: "安排验收" }).click();
  await dialog.getByRole("combobox", { name: "负责人" }).click();
  await author.getByRole("option", { name: "李四", exact: true }).click();
  await button(dialog, "保存记录").click();
  await dialog.waitFor({ state: "hidden" });
  await wait(async () => (await latest()).book.sheets[0].cells.B4.text === "李四", "改负责人");
  await button(grid, "表格").click();
  assert.equal(await cell("B4").innerText(), "李四");
  await button(grid, "新增字段").click();
  await dialog.getByLabel("名称", { exact: true }).fill("优先级");
  await dialog.getByRole("combobox", { name: "字段类型" }).click();
  await author.getByRole("option", { name: "单选", exact: true }).click();
  await dialog.locator("#sc-options").fill("紧急，正常");
  await button(dialog, "保存").click();
  await dialog.waitFor({ state: "hidden" });
  await button(grid, "添加记录").click();
  await dialog.getByLabel("事项", { exact: true }).fill("完成回归");
  await dialog.getByRole("combobox", { name: "状态" }).click();
  await author.getByRole("option", { name: "进行中", exact: true }).click();
  await dialog.getByRole("combobox", { name: "关联事项" }).click();
  await author.getByRole("option", { name: /完善原型/ }).click();
  await dialog.getByRole("combobox", { name: "优先级" }).click();
  await author.getByRole("option", { name: "紧急", exact: true }).click();
  await button(dialog, "添加记录").click();
  await dialog.waitFor({ state: "hidden" });
  await cell("F5").waitFor();
  assert.equal(await cell("F5").innerText(), "紧急");
  assert.equal(await cell("E5").innerText(), "完善原型");
  pass("表格和看板共用负责人、单选字段及稳定的关联记录");
  await button(grid, "看板").click();
  await snap(author, "records");
  await button(grid, "问助手").click();
  await dialog.getByLabel("私聊指令").fill("把本周到期且未完成的事项按负责人分组，创建一个看板。");
  await button(dialog, "发送给助手").click();
  await handle.waitFor({ timeout: 15000 });
  await grid.locator(".board-meta").filter({ hasText: "本周待办" }).waitFor();
  await button(handle, "批准执行").click();
  await wait(async () => (await latest()).book.sheets[0].board.name === "本周待办", "看板落盘");
  await button(grid, "全屏文档").click();
  await button(grid, "看板").click();
  await grid.locator(".board-meta").filter({ hasText: "本周待办" }).waitFor();
  assert.equal(await grid.locator(".record-card").count(), 2);
  for (const [width, height] of [
    [1280, 850],
    [820, 1100],
    [390, 844],
    [320, 660],
  ]) {
    await author.setViewportSize({ width, height });
    await author.waitForTimeout(180);
    await geometry(author);
    await snap(author, `board-${width}`);
    await button(grid, "表格").click();
    await geometry(author);
    await cell("B2").click();
    const choice = grid.getByRole("combobox", { name: "单元格选项" });
    const box = await choice.boundingBox();
    assert.ok(box && box.width > 125, "选项可见");
    await snap(author, `base-${width}`);
    await button(grid, "看板").click();
  }
  pass("助手按本周和未完成条件生成负责人看板，1280、820、390、320 像素下表格、看板和操作区可用");
  await author.setViewportSize({ width: 1280, height: 850 });
  await button(grid, "关闭文档").click();
  await button(card, "撤销修改").click();
  await button(dialog, "撤销这次修改").click();
  await wait(async () => (await latest()).book.sheets[0].board.groupBy === "C", "看板撤销");
  assert.equal((await latest()).book.sheets[0].cells.E5.text, "完善原型");
  pass("整批撤销看板变更，保留之前添加的记录和关系");
  await docs();
  await author.locator(".file-item").filter({ hasText: "迭代事项" }).click();
  await cell("A5").click();
  await button(grid, "编辑记录").click();
  await button(dialog, "删除记录").click();
  await dialog.getByText(/将从表格和看板删除/).waitFor();
  assert.equal((await latest()).book.sheets[0].cells.A5.text, "完成回归");
  await button(dialog, "删除记录").click();
  await dialog.waitFor({ state: "hidden" });
  await wait(async () => (await latest()).book.sheets[0].height === 4, "人工删除记录");
  await button(grid, "看板").click();
  assert.equal(await grid.locator(".record-card").filter({ hasText: "完成回归" }).count(), 0);
  assert.equal(await grid.locator(".record-card").count(), 3);
  await button(grid, "关闭文档").click();
  pass("删除记录前显示名称并单独确认，表格和看板同步移除");
  await button(author, "配色").click();
  await button(dialog, "深色").click();
  await button(dialog, "完成").click();
  await docs();
  await author.locator(".file-create button").filter({ hasText: "电子表格" }).click();
  await button(dialog, "导入文件").click();
  await dialog.locator("#sc-upload").setInputFiles({
    name: "季度收入.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("\uFEFF季度,金额\r\n一季度,2300\r\n二季度,3780\r\n", "utf8"),
  });
  await button(dialog, "导入电子表格").click();
  await cell("B3").click();
  assert.equal(await cell("A2").innerText(), "一季度");
  assert.equal(await formula.inputValue(), "3780");
  await geometry(author);
  await snap(author, "sheet-dark");
  await button(grid, "关闭文档").click();
  await button(author, "配色").click();
  await button(dialog, "浅色").click();
  await button(dialog, "完成").click();
  pass("深色模式导入带 BOM 的 UTF-8 中文 CSV，核对文本与数值");
  const model = await state(author);
  await request(author, "/admin/model", { action: "disconnect", revision: model.modelRevision });
  await Promise.all([author, phone].map(close));
}
