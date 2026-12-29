import { strict as assert } from "node:assert";

export async function verifyLayout({ open, close, snap, button, nav, pass }) {
  const page = await open();
  const modal = page.getByRole("dialog");
  async function audit(key) {
    await page.waitForTimeout(225);
    const problems = await page.evaluate(() => {
      const shown = (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
      const overflow = Array.from(
        document.querySelectorAll("button,input,[role=dialog],.panehead,.stack,.content-column,.jobcard,.paper"),
      ).filter((el) => {
        const r = el.getBoundingClientRect();
        return shown(el) && (r.left < -1 || r.right > innerWidth + 1);
      });
      const scrolls = Array.from(
        document.querySelectorAll(
          "[role=dialog],main,.dialogbuttons,.sc-body,.paper,.chatpane,.sidebar,.jobcard,.roomscroll,.content-column",
        ),
      ).filter((el) => shown(el) && el.scrollWidth - el.clientWidth > 3);
      return [...overflow, ...scrolls].map((el) => [
        el.tagName,
        el.className?.toString().slice(0, 32),
        el.innerText?.slice(0, 16),
      ]);
    });
    assert.deepEqual(problems, [], key);
    await snap(page, key);
  }
  const closePanel = async () => {
    await page.keyboard.press("Escape");
    await modal.waitFor({ state: "hidden" });
  };
  await page.locator(".thread.proposed").waitFor();
  await audit("initial");
  for (const [label, key] of [
    ["详情", "details"],
    ["账号设置", "settings"],
    ["新建会话", "newroom"],
    ["员工管理", "admin"],
    ["关于超信", "about"],
    ["搜索消息", "search"],
  ]) {
    await button(page, label).first().click();
    await modal.waitFor();
    await audit(key);
    await closePanel();
  }
  await button(page, "配色").click();
  await modal.waitFor();
  const active = async (name) => assert.equal(await button(modal, name).getAttribute("aria-pressed"), "true", name);
  await active("新叶绿");
  await active("浅色");
  await audit("palette");
  await button(modal, "深色").click();
  await audit("palette-dark");
  await button(modal, "完成").click();
  await modal.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator(".thread.proposed").waitFor();
  await audit("dark");
  await nav(page, "助手").click();
  await audit("assist-dark");
  await button(page, "配色").click();
  await active("新叶绿");
  await active("深色");
  await button(modal, "浅色").click();
  for (const name of ["晴空蓝", "青竹绿", "鸢尾紫", "新叶绿"]) {
    await button(modal, name).click();
    await button(modal, "完成").click();
    await modal.waitFor({ state: "hidden" });
    await page.reload();
    await page.locator(".thread.proposed").waitFor();
    await button(page, "配色").click();
    await active(name);
    await active("浅色");
  }
  await button(modal, "完成").click();
  await modal.waitFor({ state: "hidden" });
  pass("新浏览器默认新叶绿，切换深色和四套配色后刷新保留选择，搜索和设置弹窗布局正常");
  for (const w of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width: w, height: w === 1440 ? 900 : w === 820 ? 1180 : 844 });
    if (w === 820 && (await button(page, "返回").count())) await button(page, "返回").click();
    await nav(page, "助手").click();
    await page.locator(".tool-card").first().waitFor();
    await audit(`assist${w}`);
    if (w === 1440 || w === 320) {
      await button(page.locator(".tool-card").first(), "私聊").click();
      await button(page, "修改并评论").waitFor();
      await audit(`welcome${w}`);
      await button(page, "修改并评论").click();
      const input = page.getByLabel("输入消息");
      assert.equal(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)), "文档名");
      await page.keyboard.insertText("上线计划");
      assert.match(await input.inputValue(), /《上线计划》/);
      assert.equal(await page.locator(".msg").count(), 0);
      await input.fill("");
      if (w === 320) await button(page, "返回消息列表").click();
      await nav(page, "助手").click();
    }
    if (w <= 390) {
      await button(page, "个人设置").click();
      await button(modal, "外观与配色").click();
      await active("新叶绿");
      await audit(`palette${w}`);
      await closePanel();
    }
    await button(page, "接入 API Key").click();
    await modal.waitFor();
    await audit(`model${w}`);
    await closePanel();
    await button(page.locator(".tool-card").first(), "审批模式").click();
    await modal.getByText("仅允许助手读取选定文档", { exact: true }).click();
    await modal.locator(".agent-files").waitFor();
    await audit(`scope${w}`);
    await closePanel();
    await button(page, "连接设备").first().click();
    await modal.waitFor();
    await audit(`device${w}`);
    await closePanel();
    await nav(page, "文档").click();
    await button(page, "新建文档").first().click();
    await modal.waitFor();
    await audit(`file${w}`);
    await closePanel();
  }
  pass("1440、820、390、320 像素下助手、设备连接和新建文档面板均在屏幕内");
  pass("助手私聊示例仅填入草稿，支持直接输入文档名，发送前不执行");
  await close(page);
}
