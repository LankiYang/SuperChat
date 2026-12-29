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
  await audit("palette");
  await button(modal, "深色").click();
  await button(modal, "完成").click();
  await modal.waitFor({ state: "hidden" });
  await audit("dark");
  await button(page, "配色").click();
  assert.equal(await button(modal, "深色").getAttribute("aria-pressed"), "true");
  await button(modal, "浅色").click();
  await button(modal, "完成").click();
  await modal.waitFor({ state: "hidden" });
  pass("桌面默认配色、深色、搜索和设置弹窗布局");
  for (const w of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width: w, height: w === 1440 ? 900 : w === 820 ? 1180 : 844 });
    if (w === 820 && (await button(page, "返回").count())) await button(page, "返回").click();
    await nav(page, "助手").click();
    await page.locator(".tool-card").first().waitFor();
    await audit(`assist${w}`);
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
  await close(page);
}
