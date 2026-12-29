import { strict as assert } from "node:assert";

export async function verifyAccounts({ open, close, button, request, state, pass, wait, snap }) {
  const admin = await open(),
    panel = admin.getByRole("dialog");
  const temporary = crypto.randomUUID(),
    password = crypto.randomUUID();
  const login = "qa.staff";
  await button(admin, "员工管理").click();
  await button(panel, "添加员工").click();
  await panel.getByLabel("员工姓名").fill("林晨");
  await panel.getByLabel("账号", { exact: true }).fill(login);
  await panel.getByLabel("岗位").fill("测试工程师");
  await panel.getByLabel("临时密码").fill(temporary);
  await button(panel, "创建账号").click();
  const row = panel.locator(".list-item").filter({ hasText: `@${login}` });
  await row.waitFor();
  const employee = await open(login, 390, 844, { temporary, form: true });
  const limited = await state(employee);
  assert.equal(limited.me.mustChange, true);
  assert.equal(limited.files, undefined);
  await request(employee, "/tools", undefined, 403);
  await employee.getByLabel("初始密码").fill(temporary);
  await employee.getByLabel("新密码", { exact: true }).fill(password);
  await employee.getByLabel("确认新密码").fill(password);
  await button(employee, "保存新密码").tap();
  await employee.locator(".app").waitFor();
  const data = await state(employee);
  assert.equal(data.me.mustChange, false);
  assert.equal(data.rooms.length, 0);
  assert.equal(data.files.length, 0);
  assert.equal(data.tools.filter((t) => t.kind !== "official").length, 2);
  await request(employee, "/admin/official", { users: null }, 403);
  await snap(employee, "new-employee");
  pass("管理员从界面添加员工，临时密码登录必须换密，新员工没有其他人的文档或私聊");
  await button(row, "停用").click();
  await button(panel, "停用").click();
  await employee.getByLabel("员工账号").waitFor();
  await request(employee, "/state", undefined, 401);
  await wait(async () => (await state(admin)).people.some((p) => p.login === login && !p.enabled), "account disabled");
  await request(employee, "/login", { login, password }, 401);
  pass("停用账号强制退出手机，使旧会话和密码均无法访问");
  await button(admin, "员工管理").click();
  await button(row, "启用").click();
  await button(panel, "启用").click();
  await wait(async () => (await state(admin)).people.some((p) => p.login === login && p.enabled), "account enabled");
  await request(employee, "/state", undefined, 401);
  await request(employee, "/login", { login, password: temporary }, 401);
  await request(employee, "/login", { login, password });
  assert.equal((await state(employee)).me.login, login);
  pass("重新启用不会复活旧会话或初始密码，员工可用新密码重新登录");
  await Promise.all([close(admin), close(employee)]);
}
