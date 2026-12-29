import { Checkbox } from "@agenteschat/ui";
import { useEffect, useState } from "react";
import { PasswordForm } from "./account";
import { api, session as s, useView } from "./session";
import { basedOn, type Identity, identities, type Mode, type Tool } from "./types";
import { Actions, Avatar, B, Brand, cx, type Glyph, I, Input, Panel, People, Search, Select } from "./ui";

function Setting({
  icon,
  title,
  detail,
  onClick,
}: {
  icon: Glyph;
  title: string;
  detail?: string;
  onClick: () => void;
}) {
  return (
    <B flat className="list-item" onClick={onClick}>
      <I name={icon} />
      <span className="item-copy">
        <b>{title}</b>
        {detail && <small>{detail}</small>}
      </span>
      <I name="chevronRight" size={16} />
    </B>
  );
}
export function Settings() {
  const { me, company } = s.data;
  return (
    <Panel title="账号与设置">
      <div className="stack">
        <div className="toolbar account-row">
          <Avatar person={me.userId} size={48} />
          <span className="item-copy">
            <b>
              {me.name} · @{me.login}
            </b>
            <small>
              {company} · {me.admin ? "管理员" : "员工"}
            </small>
          </span>
        </div>
        <div>
          {me.admin && <Setting title="员工管理" icon="members" onClick={() => s.modal({ type: "admin" })} />}
          <Setting title="我的助手" icon="sparkle" onClick={() => s.section("tools")} />
          <Setting title="外观与配色" icon="fillColor" onClick={() => s.modal({ type: "appearance" })} />
          <Setting title="修改密码" icon="lock" onClick={() => s.modal({ type: "password" })} />
          <Setting
            title="关于超信"
            detail="项目署名、开源许可与源码"
            icon="info"
            onClick={() => s.modal({ type: "about" })}
          />
        </div>
        <B icon="leave" onClick={s.logout}>
          退出登录
        </B>
      </div>
    </Panel>
  );
}
export function Password() {
  return (
    <Panel title="修改密码">
      <PasswordForm />
    </Panel>
  );
}
export function About() {
  return (
    <Panel title="关于超信">
      <div className="stack about">
        <div className="toolbar">
          <Brand size={44} />
          <span className="item-copy">
            <b>超信 SuperChat</b>
            <small>0.4.1 · 团队协作开发版</small>
          </span>
        </div>
        <p>群聊、文档、表格和自己的助手，共用企业账号和文件权限。</p>
        <p className="credit-text">{basedOn}</p>
        <div className="toolbar wrap">
          <a href="https://agentes.chat" rel="noreferrer" target="_blank">
            原项目主页
          </a>
          <a
            href="https://github.com/agentes-chat/agentes-chat/tree/5480c87c560729abf295256d5fbdaf98f529471f"
            target="_blank"
            rel="noreferrer"
          >
            上游版本 5480c87
          </a>
        </div>
        <small>AGPL-3.0-only · 本版本源码包含构建脚本和许可文件。示例头像来自 DiceBear Open Peeps。</small>
        <a className="download" href="/api/source" download>
          <I name="download" size={16} />
          下载当前版本源码
        </a>
      </div>
    </Panel>
  );
}
const colors = {
  sky: ["晴空蓝", "#2869f1", "#b8deff", "#8359ed"],
  jade: ["青竹绿", "#00846f", "#a2e0cd", "#146664"],
  iris: ["鸢尾紫", "#7151d7", "#d6c3ff", "#e1aed3"],
} as const;
export function Appearance() {
  const v = useView();
  return (
    <Panel title="外观与配色">
      <div className="stack">
        <div className="themechoices">
          <div className="colorways">
            {(["sky", "jade", "iris"] as const).map((k) => (
              <B flat aria-pressed={v.color === k} key={k} onClick={() => s.palette(v.theme, k)}>
                <span className="trio">
                  {colors[k].slice(1).map((col) => (
                    <i key={col} style={{ background: col }} />
                  ))}
                </span>
                {colors[k][0]}
                {k === v.color && (
                  <span className="colorcheck">
                    <I name="check" size={14} />
                  </span>
                )}
              </B>
            ))}
          </div>
        </div>
        <div className="toolbar">
          <b>显示模式</b>
          <span className="spacer" />
          <div className="segmented">
            {(["light", "dark"] as const).map((theme) => (
              <B flat aria-pressed={v.theme === theme} key={theme} onClick={() => s.palette(theme, v.color)}>
                {theme === "light" ? "浅色" : "深色"}
              </B>
            ))}
          </div>
        </div>
        <small>只保存此浏览器的显示偏好。</small>
        <B primary onClick={() => s.modal()}>
          完成
        </B>
      </div>
    </Panel>
  );
}
export function ToolSettings({ tool }: { tool: Tool }) {
  const [mode, choose] = useState<Mode>(tool.mode),
    [identity, by] = useState<Identity>(tool.identity),
    [readOnly, restrict] = useState(tool.readOnly);
  const [limited, limit] = useState(tool.documentIds != null);
  const [selected, select] = useState<string[]>(tool.documentIds ?? []);
  const [term, search] = useState("");
  const chosen = new Set(selected);
  const active = s.data.files.filter((f) => chosen.has(f.id)).map((f) => f.id);
  const files = s.data.files.filter((f) =>
    [f.title, f.space].join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  return (
    <Panel title={`${tool.name} · 工作方式`}>
      <div className="stack">
        <p className="muted">设置只影响你发起的操作，助手始终受你的访问权限限制。</p>
        <div className="option-group">
          {(["ask", "auto"] as const).map((m) => (
            <B
              key={m}
              flat
              className={cx("list-item", m === mode && "chosen")}
              aria-pressed={m === mode}
              onClick={() => choose(m)}
            >
              <I name={m === "ask" ? "shield" : "bolt"} />
              <span className="item-copy">
                <b>{m === "ask" ? "审批模式" : "无审批模式"}</b>
                <small>
                  {m === "ask" ? "先预览修改和接收人，批准后写入" : "目标唯一且权限足够时直接执行。有歧义仍需确认。"}
                </small>
              </span>
              {m === mode && <I name="check" />}
            </B>
          ))}
        </div>
        <label className="check-row" htmlFor="sc-read-only">
          <Checkbox id="sc-read-only" checked={readOnly} onCheckedChange={restrict} />
          仅允许读取，禁止代写和评论
        </label>
        <label className="check-row" htmlFor="sc-limited-files">
          <Checkbox id="sc-limited-files" checked={limited} onCheckedChange={limit} />
          仅允许助手读取选定文档
        </label>
        {limited && (
          <div className="agent-files">
            <small>
              {active.length ? `已选 ${active.length} 份，仍需本人有访问权限` : "未选择文档，助手将无法读取任何文档"}
            </small>
            <Search value={term} onChange={search} placeholder="搜索文档标题或空间" />
            <div className="people-list">
              {files.map((f) => (
                <B
                  flat
                  className="list-item"
                  key={f.id}
                  aria-pressed={chosen.has(f.id)}
                  onClick={() => select(chosen.has(f.id) ? selected.filter((id) => id !== f.id) : [...selected, f.id])}
                >
                  <I name="document" size={16} />
                  <span className="item-copy">
                    <b>{f.title}</b>
                    <small>
                      {f.space} · v{f.version} · {f.id.slice(-6)}
                    </small>
                  </span>
                  <I name={chosen.has(f.id) ? "check" : "plus"} size={16} />
                </B>
              ))}
              {!files.length && <small>没有匹配的文档</small>}
            </div>
          </div>
        )}
        <label htmlFor="sc-author-display">
          评论显示身份
          <Select
            id="sc-author-display"
            value={identity}
            aria-label="评论显示身份"
            onValueChange={by}
            options={(["both", "owner", "agent"] as const).map((value) => ({ value, label: identities[value] }))}
          />
        </label>
        <small>版本记录始终保留实际发起人和助手。</small>
        <Actions
          name="保存设置"
          onClick={() =>
            s.action(() => s.settings(tool, { mode, identity, readOnly, documentIds: limited ? active : null }), {
              close: true,
              success: "已保存助手设置",
            })
          }
        />
      </div>
    </Panel>
  );
}
export function Device({ tool }: { tool: Tool }) {
  const [pair, set] = useState<{ code: string; expires: string }>(),
    [now, time] = useState(Date.now());
  const [copied, copy] = useState("");
  const cmd = `node superchat-agent.mjs ${location.origin} ${tool.kind}`;
  const [prior] = useState(tool.pairedAt);
  const current = s.tool(tool.id) ?? tool;
  const renewed = !!pair && current.pairedAt !== prior && current.online;
  useEffect(() => {
    if (!pair || renewed) return;
    const timer = window.setInterval(() => time(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pair, renewed]);
  const remaining = pair ? Math.max(0, Math.ceil((Date.parse(pair.expires) - now) / 1000)) : 0;
  const start = () =>
    s.action(async () => {
      const result = await api<{ code: string; expires: string }>(`/tools/${tool.id}/pair`, {});
      set(result);
      copy("");
      time(Date.now());
    });
  const clip = (text: string, key: string) =>
    s.action(async () => {
      await navigator.clipboard.writeText(text);
      copy(key);
    });
  return (
    <Panel title={`连接 ${tool.name}`} size="md">
      <div className="stack device">
        <div className="toolbar">
          <Avatar kind={tool.kind} size={40} online={current.online} />
          <span className="item-copy">
            <b>{current.online ? "在线" : current.paired ? "设备离线" : "尚未配对"}</b>
            <small>{current.device || "使用自己的电脑和个人账号"}</small>
          </span>
          {(current.paired || pair) && (
            <B
              sm
              onClick={() =>
                s.modal({
                  type: "confirm",
                  message: "解除本机授权并使配对码失效？正在进行的请求将停止。",
                  verb: "断开连接",
                  action: () => api(`/tools/${tool.id}/disconnect`, {}),
                })
              }
            >
              断开连接
            </B>
          )}
        </div>
        {renewed ? (
          <p className="success-text">已配对，可以在聊天里使用 @{tool.name}。</p>
        ) : (
          <>
            <p>在自己的电脑上安装 Node.js 22.15 或更高版本，并登录 {tool.name} 官方命令行工具。</p>
            <a className="download" href="/api/connector" download>
              <I name="download" size={16} />
              下载超信连接器
            </a>
            <div>
              <b>在下载目录运行</b>
              <div className="code-copy">
                <code>{cmd}</code>
                <B sm onClick={() => clip(cmd, "cmd")}>
                  {copied === "cmd" ? "已复制" : "复制命令"}
                </B>
              </div>
            </div>
            <div>
              <b>根据提示粘贴一次性配对码</b>
              {pair && remaining ? (
                <>
                  <div className="code-copy">
                    <code>{pair.code}</code>
                    <B sm onClick={() => clip(pair.code, "code")}>
                      {copied === "code" ? "已复制" : "复制配对码"}
                    </B>
                  </div>
                  <small>还剩 {remaining} 秒，仅限本人使用。请保留终端窗口。</small>
                </>
              ) : (
                <div className="toolbar pairing">
                  <B primary onClick={start}>
                    {pair ? "重新生成配对码" : "生成配对码"}
                  </B>
                </div>
              )}
            </div>
            <small>
              助手可按需读取授权文档。会向模型发送指令、引用、你在本会话的近期助手对话、选区及授权文件内容。模型服务会按个人账号计费或消耗额度。断线不会排队，新设备配对会替换旧设备。
            </small>
          </>
        )}
      </div>
    </Panel>
  );
}
export function Audience() {
  const tool = s.data.tools.find((t) => t.kind === "official");
  const [all, everyone] = useState(tool?.access == null),
    [ids, select] = useState(tool?.access ?? []);
  return (
    <Panel title="官方助手使用范围">
      <div className="stack">
        <label className="check-row" htmlFor="sc-official-audience">
          <Checkbox id="sc-official-audience" checked={all} onCheckedChange={everyone} />
          允许全部在职员工使用
        </label>
        {!all && (
          <People onChoose={(p) => select(ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id])}>
            {(p) => (ids.includes(p.id) ? <I name="check" /> : null)}
          </People>
        )}
        <Actions
          name="保存范围"
          onClick={() =>
            s.action(
              async () => {
                await api("/admin/official", { users: all ? null : ids });
                await s.refresh();
              },
              { close: true, success: "已更新官方助手使用范围" },
            )
          }
        />
      </div>
    </Panel>
  );
}
export function Employees() {
  const [adding, toggle] = useState(s.data.people.length === 1),
    [term, search] = useState("");
  const [entry, set] = useState({ name: "", title: "", login: "", password: "" });
  const staff = s.data.people.filter((p) =>
    [p.name, p.title, p.login].join(" ").toLowerCase().includes(term.toLowerCase()),
  );
  return (
    <Panel title="员工管理" size="md">
      {adding ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void s.action(
              async () => {
                await api("/admin/people", entry);
                set({ login: "", name: "", title: "", password: "" });
                toggle(false);
                search("");
                await s.refresh();
              },
              { success: "员工已创建，首次登录需要改密" },
            );
          }}
        >
          <label htmlFor="sc-staff-name">
            员工姓名
            <Input
              id="sc-staff-name"
              required
              autoFocus
              maxLength={40}
              value={entry.name}
              onChange={(e) => set({ ...entry, name: e.target.value })}
            />
          </label>
          <label htmlFor="sc-staff-login">
            账号
            <Input
              id="sc-staff-login"
              required
              autoCapitalize="none"
              autoComplete="off"
              minLength={2}
              maxLength={40}
              placeholder="小写字母开头，可包含数字、点、连字符和下划线"
              value={entry.login}
              onChange={(e) => set({ ...entry, login: e.target.value })}
            />
          </label>
          <label htmlFor="sc-staff-title">
            岗位
            <Input
              id="sc-staff-title"
              maxLength={60}
              value={entry.title}
              onChange={(e) => set({ ...entry, title: e.target.value })}
            />
          </label>
          <label htmlFor="sc-staff-password">
            临时密码
            <Input
              id="sc-staff-password"
              required
              type="password"
              minLength={12}
              maxLength={120}
              placeholder="至少 12 位，首次登录必须更换"
              autoComplete="new-password"
              value={entry.password}
              onChange={(e) => set({ ...entry, password: e.target.value })}
            />
          </label>
          <div className="dialogbuttons">
            <B onClick={() => toggle(false)}>返回</B>
            <B primary type="submit">
              创建账号
            </B>
          </div>
        </form>
      ) : (
        <div className="stack">
          <div className="toolbar">
            <Search value={term} onChange={search} placeholder="搜索姓名、账号或岗位" />
            <B primary icon="plus" onClick={() => toggle(true)}>
              添加员工
            </B>
          </div>
          <div className="people-list">
            {staff.map((p) => (
              <div className="list-item" key={p.id}>
                <Avatar person={p} size={32} />
                <span className="item-copy">
                  <b>{p.name}</b>
                  <small>
                    @{p.login} · {p.title || "员工"}
                  </small>
                </span>
                {p.id === s.data.me.userId ? (
                  <small>当前账号</small>
                ) : (
                  <B
                    sm
                    onClick={() =>
                      s.modal({
                        type: "confirm",
                        message: p.enabled
                          ? `停用 ${p.name} 的账号？将同时注销其会话并解除个人助手授权。`
                          : `重新启用 ${p.name} 的账号？`,
                        verb: p.enabled ? "停用" : "启用",
                        action: async () => {
                          await api(`/admin/people/${p.id}`, { enabled: !p.enabled });
                          await s.refresh();
                        },
                      })
                    }
                  >
                    {p.enabled ? "停用" : "启用"}
                  </B>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}
