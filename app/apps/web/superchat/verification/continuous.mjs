import { strict as assert } from "node:assert";

async function paste(page, text, html) {
  await page.locator(".writing-body").evaluate(
    (root, { text, html }) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      if (html) data.setData("text/html", html);
      root.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { text, html },
  );
}

export async function verifyContinuous({ open, close, state, request, button, nav, pass, snap, wait }) {
  const page = await open("chen");
  const modal = page.getByRole("dialog");
  const title = "春季产品计划";
  const body = page.getByRole("textbox", { name: "文档内容", exact: true });
  const lines = body.locator(".prose");
  const point = (index, offset) =>
    lines.nth(index).evaluate((node, offset) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const value = walker.nextNode();
      const range = new Range();
      range.setStart(value, offset < 0 ? value.length : offset);
      range.collapse(true);
      const box = range.getBoundingClientRect();
      return { x: box.left + 1, y: box.top + box.height / 2 };
    }, offset);
  const press = (key) => page.keyboard.press(key);
  const type = (text) => page.keyboard.insertText(text);
  await nav(page, "文档").click();
  await button(page, "新建文档").first().click();
  await modal.getByLabel("文档标题").fill(title);
  await button(modal, "创建文档").click();
  await body.waitFor();
  assert.equal(await body.getAttribute("contenteditable"), "true");
  assert.equal(await page.locator(".paper textarea,.editing").count(), 0);
  assert.equal(await button(page, "编辑段落").count(), 0);
  const info = await state(page);
  const id = info.files.find((f) => f.title === title).id;
  const url = `/files/${id}`;
  assert.equal(new URL(page.url()).pathname, `/d/${id}`);
  await page.goBack();
  await body.waitFor({ state: "hidden" });
  await page.goForward();
  await body.waitFor();
  assert.equal(new URL(page.url()).pathname, `/d/${id}`);
  pass("新建文档有独立地址，浏览器后退和前进返回同一篇文档");
  const latest = () => request(page, url);
  const saved = async (texts) => {
    await wait(
      async () => JSON.stringify((await latest()).lines.map((l) => l.text)) === JSON.stringify(texts),
      `persist ${JSON.stringify(texts).slice(0, 120)}`,
    );
    await page.locator(".writing-save.saved").waitFor();
  };
  const openFile = async (p) => {
    const back = button(p, "返回消息列表");
    if (await back.isVisible()) await back.tap();
    await nav(p, "文档").click();
    await p.locator(".file-item").filter({ hasText: title }).first().click();
    await p.getByRole("heading", { name: title }).waitFor();
  };
  const grant = async (login, role) =>
    request(page, `${url}/share`, { userId: info.people.find((p) => p.login === login).id, role });
  await snap(page, "blank");
  await body.click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "chanpin", selectionStart: 7, selectionEnd: 7 });
  await page.waitForTimeout(720);
  assert.equal((await latest()).lines[0].text, "");
  await cdp.send("Input.insertText", { text: "产品" });
  await type("计划");
  await press("Enter");
  await type("这周见面");
  await saved(["产品计划", "这周见面"]);
  const middle = await point(1, 2);
  await page.mouse.click(middle.x, middle.y);
  await type("三");
  await press("Enter");
  await saved(["产品计划", "这周三", "见面"]);
  await press("Backspace");
  await saved(["产品计划", "这周三见面"]);
  await press("Shift+Enter");
  await saved(["产品计划", "这周三\n见面"]);
  await press("Control+z");
  await saved(["产品计划", "这周三见面"]);
  await press("Control+Shift+z");
  await saved(["产品计划", "这周三\n见面"]);
  pass("空白位置直接写，输入法候选不提前提交，回车拆分、退格合并、软换行和保存后撤销重做");

  await press("Control+a");
  await paste(page, "产品讨论\r\n\r\n第一个方案\r\n第二个方案");
  await saved(["产品讨论", "", "第一个方案", "第二个方案"]);
  const snapshot = await latest();
  assert.equal(new Set(snapshot.lines.map((l) => l.id)).size, 4);
  await press("Control+a");
  await button(page, "就选文问助手").click();
  await modal.locator(".grid-context").filter({ hasText: "第一个方案" }).filter({ hasText: "第二个方案" }).waitFor();
  await press("Escape");
  await modal.waitFor({ state: "hidden" });
  await lines.first().click();
  await press("Control+a");
  assert.match(await page.evaluate(() => window.getSelection().toString()), /第二个方案/);
  await type("跨段替换");
  await saved(["跨段替换"]);
  await press("Control+z");
  await saved(["产品讨论", "", "第一个方案", "第二个方案"]);
  await lines.first().click();
  await page.getByRole("combobox", { name: "正文样式" }).click();
  await page.getByRole("option", { name: "标题 2", exact: true }).click();
  await wait(async () => (await latest()).lines[0].heading === 2, "heading saved");
  await lines.nth(2).click();
  await press("Home");
  await press("Shift+End");
  await press("Control+b");
  await lines.nth(2).locator("strong").waitFor();
  await button(page, "下划线").click();
  await button(page, "项目符号").click();
  await lines.nth(3).click();
  await button(page, "项目符号").click();
  await press("Tab");
  await wait(async () => (await latest()).lines[3].level === 1, "nested bullet");
  await press("Shift+Tab");
  await wait(async () => !(await latest()).lines[3].level, "outdent");
  const formats = (await latest()).lines[2].styles;
  assert.deepEqual(
    formats.map((f) => [f.kind, f.from, f.to]),
    [
      ["bold", 0, 5],
      ["underline", 0, 5],
    ],
  );
  await snap(page, "format");
  pass("整篇粘贴保留空行，跨段选文问助手、替换和撤销，标题、加粗、下划线和列表缩进可保存");

  await grant("li", "read");
  const reader = await open("li", 820, 1100);
  await openFile(reader);
  await reader.locator(".prose strong").filter({ hasText: "第一个方案" }).waitFor();
  assert.equal(await reader.locator(".paper [contenteditable=true],.writing-tools").count(), 0);
  await request(reader, `${url}/edit`, { op: "compose", version: (await latest()).version, updates: [] }, 403);
  assert.equal(new URL(page.url()).pathname, `/d/${id}`);
  await page.reload();
  await body.waitFor();
  assert.equal(new URL(page.url()).pathname, `/d/${id}`);
  await lines.nth(2).locator("strong u").waitFor();
  await lines.first().click();
  await press("End");
  await type("记录");
  await button(page, "关闭文档").click();
  await body.waitFor({ state: "hidden" });
  assert.equal((await latest()).lines[0].text, "产品讨论记录");
  await openFile(page);
  await lines.first().filter({ hasText: "产品讨论记录" }).waitFor();
  pass("刷新和只读视图保留富文本，越权写入被拒绝，最后一笔输入后立即关闭也不丢字");

  await grant("zhou", "edit");
  const mobile = await open("zhou", 390, 844);
  await openFile(mobile);
  const phone = mobile.locator(".writing-body");
  const first = phone.locator(".prose").first();
  await first.tap();
  await mobile.keyboard.press("End");
  await mobile.keyboard.insertText("（内测）");
  await lines.first().filter({ hasText: "（内测）" }).waitFor();
  await phone.locator(".prose").last().tap();
  await mobile.keyboard.press("End");
  await mobile.keyboard.press("Enter");
  await mobile.keyboard.insertText("第三个方案");
  await lines.nth(4).filter({ hasText: "第三个方案" }).waitFor();
  await wait(async () => (await latest()).lines[4]?.list === "bullet", "list continuation");
  await snap(mobile, "touch");
  for (const width of [320, 390, 820]) {
    await mobile.setViewportSize({ width, height: 790 });
    assert.ok(
      await mobile.evaluate(() => {
        const paper = document.querySelector(".docscroll");
        const tools = document.querySelector(".writing-row");
        return paper.scrollWidth <= paper.clientWidth + 1 && tools.getBoundingClientRect().right <= window.innerWidth;
      }),
      `no horizontal document overflow ${width}`,
    );
  }
  pass("手机点正文和回车续写列表，同步到桌面，320、390 和 820 宽度没有整页横向滚动");

  await first.tap();
  await mobile.keyboard.press("Home");
  await mobile.context().setOffline(true);
  await mobile.keyboard.insertText("内部");
  await mobile.locator(".writing-save.error").waitFor();
  await lines.first().click();
  await press("End");
  await type("已确认");
  await page.locator(".writing-save.saved").waitFor();
  await wait(async () => (await latest()).lines[0].text === "产品讨论记录（内测）已确认", "saved while offline");
  await mobile.context().setOffline(false);
  await wait(async () => (await latest()).lines[0].text === "内部产品讨论记录（内测）已确认", "offline rebase");
  await mobile.locator(".writing-save.saved").waitFor();
  await lines.first().filter({ hasText: "内部产品讨论记录（内测）已确认" }).waitFor();
  await press("Control+z");
  await wait(async () => (await latest()).lines[0].text === "内部产品讨论记录（内测）", "undo keeps peer change");
  pass("断网后保留草稿，重连合并同句两端的修改，撤销本人的输入不会撤掉同事的文字");

  await phone.locator(".prose").last().tap();
  await mobile.keyboard.press("End");
  await mobile.context().setOffline(true);
  await mobile.keyboard.press("Enter");
  await mobile.keyboard.insertText("收尾检查");
  await mobile.locator(".writing-save.error").waitFor();
  await lines.first().click();
  await press("End");
  await press("Enter");
  await type("计划确认");
  await wait(async () => (await latest()).lines[1].text === "计划确认", "first insert");
  await mobile.context().setOffline(false);
  await wait(async () => {
    const content = (await latest()).lines;
    return content[1].text === "计划确认" && content.at(-1).text === "收尾检查" && content.length === 7;
  }, "independent paragraph insertions");
  await lines.last().filter({ hasText: "收尾检查" }).waitFor();
  pass("两人离线和在线分别在文首与文末新增内容，重连后顺序正确");

  await lines.first().click();
  await press("Control+a");
  await paste(page, "排期\n周三", "<h3>排期</h3><p><em>周三</em></p>");
  await saved(["排期", "周三"]);
  assert.equal((await latest()).lines[0].heading, 3);
  await lines.nth(1).locator("em").waitFor();
  await lines.nth(1).click();
  await press("End");
  await press("Enter");
  await type("预算");
  await press("Control+s");
  await saved(["排期", "周三", "预算"]);
  await snap(page, "saved");
  pass("粘贴带格式的网页文字后可以接着输入、快捷键保存");
  await press("Control+a");
  await paste(page, "## 版本规划\n\n- 周三提交设计\n- 周四完成评审");
  await saved(["版本规划", "", "周三提交设计", "周四完成评审"]);
  const list = await latest();
  assert.equal(list.lines[0].heading, 2);
  assert.equal(list.lines[2].list, "bullet");
  const a = await point(0, 0),
    b = await point(3, -1);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 14 });
  await page.mouse.up();
  await button(page, "评论选文").waitFor();
  assert.equal((await point(0, 0)).y, a.y);
  await snap(page, "selection");
  await button(page, "评论选文").click();
  const quote = "版本规划\n\n周三提交设计\n周四完成评审";
  assert.equal(await modal.locator("blockquote").textContent(), quote);
  await modal.locator("textarea").fill("这两项安排一起确认。");
  await button(modal, "发送评论").click();
  await page.locator(".thread.focused").waitFor();
  await reader.locator(".thread").filter({ hasText: "这两项安排一起确认。" }).waitFor();
  assert.equal(await page.locator(".writing-body mark.focused").count(), 3);
  assert.equal(await reader.locator(".docpane mark").count(), 3);
  assert.equal(await reader.locator(".thread").count(), 1);
  assert.equal((await latest()).comments[0].quote, quote);
  await snap(page, "cross-comment");
  await lines.nth(3).locator("mark").click();
  await press("Home");
  await type("下午");
  await wait(async () => (await latest()).comments[0].positions[2]?.offset === 2, "multi-range follows typing");
  pass("跨段评论只创建一条讨论，空行和所有引用原文保留，编辑与只读视图均能定位");
  const previous = await latest();
  await press("Control+a");
  await paste(page, Array.from({ length: 501 }, (_v, i) => String(i)).join("\n"));
  await page.locator(".writing-error").filter({ hasText: "500" }).waitFor();
  assert.equal((await latest()).version, previous.version);
  await press("Control+z");
  await saved(previous.lines.map((l) => l.text));
  pass("超出长度上限会明确提示，撤销后恢复原文");
  await Promise.all([page, mobile, reader].map(close));
}
