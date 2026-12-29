import { useState } from "react";
import { Chats } from "./chat";
import { DocumentLinks, PersonalKeys } from "./doc-sharing";
import { ManualComment, NewFile, Share, Threads, Versions, Write } from "./filePanels";
import { AskFile, GridDialog } from "./gridDialogs";
import { ModelSettings } from "./modelSettings";
import { Documents } from "./screens";
import { api, session as s, useView } from "./session";
import { About, Appearance, Audience, Device, Employees, Password, Settings, ToolSettings } from "./settings";
import { TaskCard } from "./task";
import { Actions, Avatar, B, Empty, FileIcon, I, Input, Panel, People, Search } from "./ui";

function NewRoom() {
  const [members, set] = useState<string[]>([]),
    [name, rename] = useState("");
  const group = members.length > 1 || !!name.trim();
  return (
    <Panel title="新建会话" hint="选择一位同事发起私聊，或选择多位同事创建群聊。">
      <div className="stack">
        <label htmlFor="sc-group-title">
          群名称
          <Input
            id="sc-group-title"
            placeholder="私聊时留空"
            value={name}
            maxLength={72}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        <People
          filter={(p) => p.enabled && p.id !== s.data.me.userId}
          onChoose={(p) => set(members.includes(p.id) ? members.filter((id) => id !== p.id) : [...members, p.id])}
        >
          {(p) => (members.includes(p.id) ? <I name="check" /> : <I name="plus" size={16} />)}
        </People>
        <small>
          已选择 {members.length} 人{group && !name.trim() ? "，请填写群名称" : ""}
        </small>
        <Actions
          name={group ? "创建群聊" : "发起私聊"}
          disabled={!members.length || (group && !name.trim())}
          onClick={() => s.action(() => s.createRoom({ members, name: group ? name.trim() : undefined }))}
        />
      </div>
    </Panel>
  );
}
function SearchAll() {
  const [term, search] = useState("");
  const q = term.trim().toLowerCase();
  const has = (...values: string[]) => values.join(" ").toLowerCase().includes(q);
  const rooms = s.data.rooms.filter((r) => has(r.name)).slice(0, 20);
  const files = s.data.files.filter((f) => has(f.title, f.space)).slice(0, 20);
  const colleagues = q
    ? s.data.people.filter((p) => p.enabled && p.id !== s.data.me.userId && has(p.name, p.title, p.login)).slice(0, 20)
    : [];
  const messages = q
    ? s.v.messages
        .filter((m) => has(m.body))
        .reverse()
        .slice(0, 30)
    : [];
  return (
    <Panel title="搜索" size="md">
      <div className="stack">
        <Search focus value={term} onChange={search} placeholder="查找同事、会话、文档或当前会话消息" />
        <div className="search-list">
          {!!messages.length && <h3>当前已加载的消息</h3>}
          {messages.map((m) => (
            <B
              flat
              key={m.id}
              className="list-item"
              onClick={() => {
                s.modal();
                s.section("chat");
                s.set({ list: false });
                void s.jump(m.id);
              }}
            >
              <Avatar person={m.userId} size={30} />
              <span className="item-copy">
                <b>{s.name(m.userId)}</b>
                <small>{m.body.slice(0, 150)}</small>
              </span>
            </B>
          ))}
          {!!files.length && <h3>文档</h3>}
          {files.map((f) => (
            <B
              flat
              key={f.id}
              className="list-item"
              onClick={() => {
                s.set({ list: false });
                s.openFile(f.id);
              }}
            >
              <FileIcon />
              <span className="item-copy">
                <b>{f.title}</b>
                <small>{f.space}</small>
              </span>
            </B>
          ))}
          {!!rooms.length && <h3>会话</h3>}
          {rooms.map((r) => (
            <B flat key={r.id} className="list-item" onClick={() => s.openRoom(r.id)}>
              <Avatar room={r} size={32} />
              <span className="item-copy">{r.name}</span>
            </B>
          ))}
          {!!colleagues.length && <h3>同事</h3>}
          {colleagues.map((p) => (
            <B flat key={p.id} className="list-item" onClick={() => s.action(() => s.createRoom({ members: [p.id] }))}>
              <Avatar person={p} size={32} />
              <span className="item-copy">
                <b>{p.name}</b>
                <small>
                  {p.title} · @{p.login}
                </small>
              </span>
              <I name="message" />
            </B>
          ))}
          {!files.length && !rooms.length && !colleagues.length && !messages.length && (
            <Empty title="没有找到结果" icon="search" />
          )}
        </div>
      </div>
    </Panel>
  );
}
function RoomInfo() {
  const room = s.current;
  if (!room) return null;
  const me = s.data.me;
  const tool = s.tool(room.agentId);
  const canSet = room.kind === "channel" && (room.owner === me.userId || me.admin);
  const members = s.data.people.filter((p) => room.members.includes(p.id));
  const change = (proactive: boolean) =>
    s.action(async () => {
      await api(`/rooms/${room.id}/mode`, { proactive });
      await s.refresh();
    });
  return (
    <Panel title={room.name}>
      <div className="stack">
        {tool ? (
          <>
            <p className="subtle">这个私聊仅本人可见。修改共享文档或提醒同事时，对方可以看到相应结果。</p>
            <B onClick={() => s.modal({ type: "assistant", tool })}>助手工作方式</B>
            {tool.kind !== "official" && <B onClick={() => s.modal({ type: "device", tool })}>设备管理</B>}
          </>
        ) : (
          <>
            {canSet && (
              <div className="stack">
                <div className="toolbar wrap">
                  <b>官方助手</b>
                  <span className="spacer" />
                  <div className="segmented">
                    {[false, true].map((value) => (
                      <B flat key={String(value)} aria-pressed={room.proactive === value} onClick={() => change(value)}>
                        {value ? "主动参与" : "仅被 @ 时"}
                      </B>
                    ))}
                  </div>
                </div>
                <small>开启主动参与后，包含文档名和明确替换要求的群消息可生成建议，仍需发起人批准。</small>
              </div>
            )}
            <b>会话成员 · {members.length}</b>
            <div className="people-list">
              {members.map((p) => (
                <div className="list-item" key={p.id}>
                  <Avatar person={p} size={34} />
                  <span className="item-copy">
                    <b>{p.name}</b>
                    <small>
                      {p.title} · @{p.login}
                    </small>
                  </span>
                  {room.kind === "channel" && p.id === room.owner && <small>群主</small>}
                  {p.enabled && p.id !== me.userId && room.kind === "channel" && (
                    <B sm icon="message" onClick={() => s.action(() => s.createRoom({ members: [p.id] }))}>
                      私聊
                    </B>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
export function Modals() {
  const { modal: m, file, room } = useView();
  if (!m) return null;
  switch (m.type) {
    case "appearance":
      return <Appearance />;
    case "about":
      return <About />;
    case "password":
      return <Password />;
    case "settings":
      return <Settings />;
    case "admin":
      return s.data.me.admin ? <Employees /> : null;
    case "model":
      return s.data.me.admin && s.data.modelRevision ? <ModelSettings /> : null;
    case "audience":
      return s.data.me.admin ? <Audience /> : null;
    case "device":
      return <Device tool={m.tool} />;
    case "assistant":
      return <ToolSettings tool={s.tool(m.tool.id) ?? m.tool} />;
    case "room":
      return <RoomInfo key={room} />;
    case "chats":
      return (
        <Panel title="切换会话">
          <Chats compact />
        </Panel>
      );
    case "newRoom":
      return <NewRoom />;
    case "search":
      return <SearchAll />;
    case "details": {
      const job = s.job(m.job.id);
      return (
        <Panel title="操作详情" size="md">
          {job ? <TaskCard task={job} details /> : <p>请在原会话查看这条请求。</p>}
        </Panel>
      );
    }
    case "attach":
      return (
        <Panel title="关联文档" size="md" hint="群成员不会因为收到文档链接而获得查看权限。">
          <Documents picker />
        </Panel>
      );
    case "newFile":
      return <NewFile initial={m.kind} />;
    case "grid":
      return file?.book ? <GridDialog doc={file} input={m} /> : null;
    case "askFile":
      return file ? <AskFile doc={file} input={m} /> : null;
    case "write":
      return file ? <Write key={file.id} doc={file} /> : null;
    case "personalKeys":
      return <PersonalKeys />;
    case "links":
      return file?.kind === "document" ? <DocumentLinks key={file.id} doc={file} /> : null;
    case "share":
      return file ? <Share doc={file} /> : null;
    case "history":
      return file ? <Versions doc={file} /> : null;
    case "threads":
      return file ? <Threads doc={file} /> : null;
    case "comment":
      return file ? <ManualComment input={m} /> : null;
    case "confirm":
      return (
        <Panel title={m.verb}>
          <p>{m.message}</p>
          <Actions name={m.verb} danger onClick={() => s.action(m.action, { close: true })} />
        </Panel>
      );
  }
}
