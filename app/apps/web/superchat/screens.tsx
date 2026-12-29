import { useState } from "react";
import { session as s, useView } from "./session";
import { modeName, roles, type Section } from "./types";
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
export function Tools() {
  const data = s.data;
  return (
    <section className="workpage">
      <header className="panehead">
        <h2>我的助手</h2>
        <span className="spacer" />
        {data.me.admin && (
          <B sm icon="members" onClick={() => s.modal({ type: "audience" })}>
            官方助手范围
          </B>
        )}
      </header>
      <div className="content-column stack">
        {data.tools.map((tool) => (
          <div key={tool.id} className="tool-card">
            <div className="toolbar">
              <Avatar kind={tool.kind} online={tool.allowed && tool.online} size={42} />
              <span className="item-copy">
                <b>{tool.name}</b>
                <small>
                  {tool.kind === "official"
                    ? `官方助手 · ${data.modelSource === "bailian" ? "阿里云百炼 / " : ""}${data.model ?? "本地规则"}`
                    : `私人助手 · ${tool.device || "未配对"}`}
                </small>
              </span>
              <span className={cx("statetag", tool.online && tool.allowed && "success")}>
                {tool.allowed ? (tool.online ? "在线" : "离线") : "未开放"}
              </span>
            </div>
            <p className="subtle">
              {tool.kind === "official"
                ? data.model
                  ? "可以聊天、重构文档、汇总表格和创建看板。按需向模型发送近期对话、引用及授权文件内容。"
                  : "按明确指令修改单处文字，可在新文字上评论并 @ 同事。"
                : "只有你能调用。连接后在你的电脑上运行，使用个人账号额度。"}
            </p>
            {(tool.allowed || (tool.kind === "official" && data.me.admin && data.modelRevision)) && (
              <div className="toolbar wrap">
                {tool.allowed && (
                  <>
                    <B primary sm icon="message" onClick={() => s.action(() => s.createRoom({ assistantId: tool.id }))}>
                      私聊
                    </B>
                    <B sm icon="settings" onClick={() => s.modal({ type: "assistant", tool })}>
                      {tool.readOnly ? "只读" : modeName(tool.mode)}
                    </B>
                  </>
                )}
                {tool.kind === "official" && data.me.admin && data.modelRevision && (
                  <B sm icon="lock" onClick={() => s.modal({ type: "model" })}>
                    {data.modelSource === "bailian" ? "管理 API Key" : "接入 API Key"}
                  </B>
                )}
                {tool.kind !== "official" && (
                  <B sm icon="plug" onClick={() => s.modal({ type: "device", tool })}>
                    {tool.paired ? "管理连接" : "连接设备"}
                  </B>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
