import { useState } from "react";
import { session as s, useView } from "./session";
import { modeName, roles, type Section, type Tool } from "./types";
import { Avatar, B, Brand, By, cx, Empty, FileIcon, type Glyph, I, IB, Marked, Search, Stamp } from "./ui";

const sections: Array<{ id: Section; name: string; icon: Glyph }> = [
  { id: "chat", name: "消息", icon: "message" },
  { id: "docs", name: "文档", icon: "document" },
  { id: "inbox", name: "通知", icon: "bell" },
  { id: "tools", name: "助手", icon: "sparkle" },
];
export function Rail({ mobile = false }: { mobile?: boolean }) {
  const v = useView(),
    { me, rooms, inbox } = s.data;
  const alerts = inbox.filter((n) => !n.read).length;
  const unseen = rooms.reduce((n, r) => n + r.unread, 0);
  const buttons = sections.map(({ id, name, icon }) => {
    const count = id === "inbox" ? alerts : id === "chat" ? unseen : 0;
    return (
      <B
        flat
        key={id}
        aria-label={name}
        aria-current={v.section === id ? "page" : undefined}
        title={count ? `${name} · ${count} 条未读` : name}
        className={cx(mobile ? "" : "railbtn", v.section === id && (mobile ? "current" : "chosen"))}
        onClick={() => s.section(id)}
      >
        <span className="withbadge">
          <I name={icon} size={20} />
          {count > 0 && <i />}
        </span>
        <small>{name}</small>
      </B>
    );
  });
  const profile = (
    <B flat aria-label="个人设置" className="profile-trigger" onClick={() => s.modal({ type: "settings" })}>
      <Avatar person={me.userId} size={mobile ? 23 : 34} online={v.online} />
      {mobile && <small>我的</small>}
    </B>
  );
  if (mobile)
    return (
      <nav className="phonebar" aria-label="底部导航">
        {buttons}
        {profile}
      </nav>
    );
  return (
    <nav className="rail" aria-label="主导航">
      <B flat className="brandbtn" aria-label="关于超信" onClick={() => s.modal({ type: "about" })}>
        <Brand />
      </B>
      <div className="railitems">{buttons}</div>
      <div className="spacer" />
      <div className="railend">
        {me.admin && <IB icon="personAdd" label="员工管理" onClick={() => s.modal({ type: "admin" })} />}
        <IB label="配色" icon="fillColor" onClick={() => s.modal({ type: "appearance" })} />
        <IB label="账号设置" icon="settings" onClick={() => s.modal({ type: "settings" })} />
        {profile}
      </div>
    </nav>
  );
}
export function Documents({ picker = false }: { picker?: boolean }) {
  const [term, setTerm] = useState(""),
    [filter, choose] = useState("全部");
  const files = s.data.files.filter(
    (f) =>
      (filter === "全部" ||
        (filter === "我创建的" && f.owner === s.data.me.userId) ||
        (filter === "共享给我" && f.owner !== s.data.me.userId)) &&
      [f.title, f.space].join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
  const create = () => s.modal({ type: "newFile" });
  return (
    <section className={picker ? "file-picker" : "workpage"}>
      {!picker && (
        <header className="panehead">
          <h2>文档</h2>
          <span className="spacer" />
          <B primary icon="plus" onClick={create}>
            新建文档
          </B>
        </header>
      )}
      <div className="content-column stack">
        {!picker && (
          <div className="file-create">
            <B flat onClick={() => s.modal({ type: "newFile", kind: "sheet" })}>
              <FileIcon kind="sheet" />
              <span>
                <b>电子表格</b>
                <small>空白表格、Excel 或 CSV</small>
              </span>
              <I name="plus" size={16} />
            </B>
            <B flat onClick={() => s.modal({ type: "newFile", kind: "base" })}>
              <FileIcon kind="base" />
              <span>
                <b>多维表格</b>
                <small>记录、关联与看板</small>
              </span>
              <I name="plus" size={16} />
            </B>
          </div>
        )}
        <Search placeholder="搜索文档标题、空间" value={term} onChange={setTerm} />
        <div className="tabs">
          {["全部", "我创建的", "共享给我"].map((f) => (
            <B key={f} flat className={cx(filter === f && "sel")} onClick={() => choose(f)}>
              {f}
            </B>
          ))}
        </div>
        <div>
          {files.length ? (
            files.map((f) => (
              <B
                flat
                key={f.id}
                className="list-item file-item"
                onClick={() => {
                  if (picker) {
                    s.draftChange({ fileId: f.id });
                    s.modal();
                    document.getElementById("composer")?.focus();
                  } else s.openFile(f.id, { full: true });
                }}
              >
                <FileIcon kind={f.kind} />
                <span className="item-copy">
                  <b>{f.title}</b>
                  <small>
                    {f.kind === "base" ? "多维表格 · " : f.kind === "sheet" ? "电子表格 · " : ""}
                    {f.space} · {s.name(f.owner)} · v{f.version}
                  </small>
                </span>
                <small>{roles[f.role]}</small>
                <Stamp at={f.updatedAt} />
                <I name="chevronRight" size={16} />
              </B>
            ))
          ) : (
            <Empty title={term ? "未找到文档" : "暂时没有文档"} icon="document">
              <B sm onClick={create}>
                新建文档
              </B>
            </Empty>
          )}
        </div>
      </div>
    </section>
  );
}
export function Inbox() {
  const [all, view] = useState(true),
    v = useView();
  const list = s.data.inbox.filter((n) => all || !n.read);
  const count = s.data.inbox.filter((n) => !n.read).length;
  return (
    <section className="inboxpage">
      <header className="panehead">
        <h2>通知</h2>
        <span className="spacer" />
        <small>{count ? `${count} 条未读` : "已全部读完"}</small>
      </header>
      <div className="inboxlist">
        <div className="tabs">
          <B flat className={cx(all && "sel")} onClick={() => view(true)}>
            全部
          </B>
          <B flat className={cx(!all && "sel")} onClick={() => view(false)}>
            未读
          </B>
        </div>
        {!list.length && <Empty title={all ? "暂无通知" : "没有未读通知"} icon="bell" />}
        {list.map((n) => (
          <B
            key={n.id}
            flat
            className={cx("notice", n.file && v.thread === n.thread && "here")}
            onClick={() => s.action(() => s.notice(n))}
          >
            {n.kind === "denied" ? (
              <I name="lock" />
            ) : (
              <Avatar person={n.person} kind={n.identity === "agent" ? n.agentKind : undefined} size={34} />
            )}
            <span className="noticebody">
              <span>
                {n.kind === "denied" ? (
                  "无权访问原文"
                ) : (
                  <>
                    <b>
                      <By id={n.person ?? ""} agent={n.agentId} kind={n.agentKind} identity={n.identity} />
                    </b>
                    {n.kind === "reply"
                      ? " 回复了你的评论"
                      : n.kind === "chat"
                        ? " 在会话中提到了你"
                        : " 在文档评论中提到了你"}
                  </>
                )}
                {!n.read && <i className="unread-dot" />}
              </span>
              {n.title && (
                <span className="doctitle">
                  <I name={n.room ? "message" : "document"} size={16} />
                  {n.title}
                </span>
              )}
              {n.body && (
                <span className="quotenote">
                  <Marked text={n.body} />
                </span>
              )}
              {n.kind !== "denied" && (
                <span className="noticelink">
                  {n.room ? "查看消息" : "查看原文"}
                  <I name="arrowRight" size={14} />
                </span>
              )}
            </span>
            <Stamp at={n.createdAt} />
          </B>
        ))}
      </div>
    </section>
  );
}
function ToolActions({ tool }: { tool: Tool }) {
  const { me, modelSource, modelRevision } = s.data;
  const official = tool.kind === "official";
  const canConfigure = official && me.admin && !!modelRevision;
  if (!tool.allowed && !canConfigure) return null;
  return (
    <div className="toolbar wrap agent-actions">
      {tool.allowed && (
        <>
          <B
            primary={official}
            sm
            icon="message"
            onClick={() => s.action(() => s.createRoom({ assistantId: tool.id }))}
          >
            私聊
          </B>
          <B sm icon="settings" onClick={() => s.modal({ type: "assistant", tool })}>
            {tool.readOnly ? "只读" : modeName(tool.mode)}
          </B>
        </>
      )}
      {canConfigure && (
        <B sm icon="lock" onClick={() => s.modal({ type: "model" })}>
          {modelSource === "bailian" ? "管理 API Key" : "接入 API Key"}
        </B>
      )}
      {!official && tool.allowed && (
        <B sm icon="plug" onClick={() => s.modal({ type: "device", tool })}>
          {tool.paired ? "管理连接" : "连接设备"}
        </B>
      )}
    </div>
  );
}

function ToolState({ tool }: { tool: Tool }) {
  const online = tool.allowed && tool.online;
  return (
    <span className={cx("agent-presence", online && "connected")}>
      <i />
      {!tool.allowed ? "未开放" : online ? "在线" : tool.kind !== "official" && !tool.paired ? "未配对" : "离线"}
    </span>
  );
}

function AssistantArt() {
  return (
    <svg
      className="assistant-art"
      viewBox="0 0 280 170"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <g className="orbit" strokeWidth="1.2">
        <ellipse cx="160" cy="94" rx="117" ry="53" transform="rotate(-17 160 94)" />
        <ellipse cx="160" cy="94" rx="127" ry="64" transform="rotate(-17 160 94)" />
        <ellipse cx="160" cy="94" rx="137" ry="75" transform="rotate(-17 160 94)" />
      </g>
      <g transform="translate(32 43) rotate(-13)">
        <path d="M0 0h30l10 10v40H0Z" fill="var(--art-paper)" />
        <path d="M30 0v10h10M9 19h22M9 27h22M9 35h13" />
      </g>
      <g transform="translate(213 88) rotate(12)">
        <path d="M0 7Q0 0 7 0H40Q47 0 47 7V25Q47 32 40 32H22L11 41V32H7Q0 32 0 25Z" fill="var(--art-paper)" />
        <path d="M12 12h22M12 20h13" />
      </g>
      <g transform="rotate(6 145 98)">
        <path d="M141 52V31" />
        <circle cx="141" cy="28" r="6" fill="var(--art-light)" />
        <rect x="77" y="73" width="128" height="30" rx="12" fill="var(--art-light)" />
        <path d="M102 170v-20c0-16 16-27 39-27s39 11 39 27v20" fill="var(--art-paper)" />
        <path d="M122 151h38" strokeWidth="5" />
        <rect x="87" y="47" width="108" height="85" rx="33" fill="var(--art-paper)" />
        <rect x="99" y="63" width="84" height="53" rx="23" fill="currentColor" />
        <path d="M122 83v11M153 83v11" stroke="var(--art-light)" strokeWidth="8" />
        <path d="M134 101q4 4 8 0" stroke="var(--art-light)" strokeWidth="2" />
      </g>
      <path
        d="M215 18q0 17 16 17-16 0-16 16 0-16-16-16 16 0 16-17ZM63 110q0 12 12 12-12 0-12 12 0-12-12-12 12 0 12-12Z"
        fill="var(--art-light)"
      />
    </svg>
  );
}

function officialDescription(tool: Tool) {
  if (!tool.allowed) return "当前账号不在官方助手的使用范围内。";
  if (!s.data.model)
    return tool.readOnly
      ? "当前为只读模式。接入模型后可查询文档和汇总表格。"
      : "本地规则支持单处改写和行内评论。接入模型后可重构文档、汇总表格。";
  const ability = tool.readOnly ? "只读模式可查询文档和汇总表格。" : "可在群内或私聊中重构文档、汇总表格、创建看板。";
  return `${ability}会按需向模型发送近期对话、引用及授权文件内容。`;
}

export function Tools() {
  const { tools, model, modelSource, me } = s.data;
  const official = tools.find((tool) => tool.kind === "official");
  const personal = tools.filter((tool) => tool.kind !== "official");
  const online = tools.filter((tool) => tool.allowed && tool.online).length;
  return (
    <section className="workpage agents-page">
      <header className="panehead">
        <h2>我的助手</h2>
        <small>{online} 位在线</small>
        <span className="spacer" />
        {me.admin && (
          <B sm icon="members" onClick={() => s.modal({ type: "audience" })}>
            官方助手范围
          </B>
        )}
      </header>
      <div className="content-column agent-directory">
        {official && (
          <section className="tool-card agent-feature">
            <AssistantArt />
            <div className="agent-summary">
              <div className="toolbar wrap">
                <h3>
                  <span className="agent-at">@</span>
                  {official.name}
                </h3>
                <ToolState tool={official} />
              </div>
              <small>
                官方助手 · {modelSource === "bailian" ? "阿里云百炼 / " : ""}
                {model ?? "本地规则"}
              </small>
              <p>{officialDescription(official)}</p>
              <ToolActions tool={official} />
            </div>
          </section>
        )}
        {personal.length > 0 && (
          <section className="personal-tools">
            <h3>私人助手</h3>
            <p>仅你可调用，在你的电脑上运行并使用个人账号额度。</p>
            <div className="tool-register">
              {personal.map((tool) => (
                <section className="tool-card agent-row" key={tool.id}>
                  <div className="toolbar">
                    <Avatar kind={tool.kind} size={40} />
                    <span className="item-copy">
                      <b>{tool.name}</b>
                      <small>{tool.device || (tool.paired ? "已配对设备" : "等待连接电脑")}</small>
                    </span>
                    <ToolState tool={tool} />
                  </div>
                  <ToolActions tool={tool} />
                </section>
              ))}
            </div>
          </section>
        )}
      </div>
    </section>
  );
}
