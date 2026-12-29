import { plainLine } from "@agenteschat/ui/markdown";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { phone, session as s, useView } from "./session";
import { QuoteLine, TaskMessage } from "./task";
import { labels, type Message, modeName, type Person, type Room, sample, type Tool } from "./types";
import { Avatar, B, cx, Empty, FileIcon, I, IB, Marked, Spinner, Stamp, Textarea } from "./ui";

function RoomRow({ room }: { room: Room }) {
  const current = s.v.room === room.id;
  const peer = s.tool(room.agentId);
  const job = current ? s.v.messages.at(-1)?.request : null;
  const answer = job?.plan?.answer;
  const summary = useMemo(() => answer && plainLine(answer, 120), [answer]);
  const preview = job
    ? summary || `${job.agent} · ${labels[job.status]}`
    : room.last
      ? (room.kind === "channel" ? `${s.name(room.last.by)}：` : "") + room.last.text
      : peer
        ? peer.online
          ? "助手在线，直接发消息"
          : "设备未连接"
        : "开始对话";
  return (
    <B
      flat
      className={cx("roomrow", current && "selected")}
      aria-current={current ? "page" : undefined}
      onClick={() => s.openRoom(room.id)}
    >
      <Avatar room={room} size={40} />
      <span className="roominfo">
        <span className="rowtitle">
          <b>{room.name}</b>
          {room.last && <Stamp at={room.last.created} />}
        </span>
        <span className="rowdesc">
          <span>{preview}</span>
          {room.unread > 0 && <i className="count">{room.unread > 99 ? "99+" : room.unread}</i>}
        </span>
      </span>
    </B>
  );
}
function RoomList({ title, rooms }: { title: string; rooms: Room[] }) {
  const [fold, setFold] = useState(false);
  if (!rooms.length) return null;
  return (
    <section>
      <B flat className="sectiontitle" aria-expanded={!fold} onClick={() => setFold(!fold)}>
        <I name={fold ? "chevronRight" : "chevronDown"} size={14} />
        {title}
      </B>
      {!fold && rooms.map((r) => <RoomRow key={r.id} room={r} />)}
    </section>
  );
}
export function Chats({ compact = false }: { compact?: boolean }) {
  const v = useView(),
    { me, rooms, tools } = s.data;
  const [filter, setFilter] = useState("全部");
  const shown = rooms.filter(
    (r) =>
      filter === "全部" ||
      (filter === "未读" && r.unread > 0) ||
      (filter === "群聊" && r.kind === "channel") ||
      (filter === "助手" && r.agentId),
  );
  const pinned = shown.filter(
    (r) => r.icon === "layers" || r.icon === "growth" || (r.agentId && s.tool(r.agentId)?.kind === "official"),
  );
  const rest = shown.filter((r) => !pinned.includes(r));
  const available = tools.filter((t) => t.allowed && !rooms.some((r) => r.agentId === t.id));
  const name = s.person(me.userId);
  return (
    <div className={cx("sidebar", compact && "chats-dialog")}>
      <div className="listhead">
        <h1>消息</h1>
        <div>
          {!v.online && <small className="reconnecting">重连中</small>}
          <IB label="新建会话" className="newchat" icon="plus" onClick={() => s.modal({ type: "newRoom" })} />
        </div>
      </div>
      <B flat className="searchbox" onClick={() => s.modal({ type: "search" })}>
        <I size={16} name="search" />
        搜索<kbd>Ctrl K</kbd>
      </B>
      <div className="tabs">
        {["全部", "未读", "群聊", "助手"].map((f) => (
          <B
            flat
            key={f}
            className={cx(filter === f && "sel")}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
          >
            {f}
          </B>
        ))}
      </div>
      <div className="roomscroll">
        <RoomList title="常用会话" rooms={pinned} />
        <RoomList title="最近消息" rooms={rest} />
        {filter === "助手" &&
          available.map((t) => (
            <B flat className="roomrow" key={t.id} onClick={() => s.action(() => s.createRoom({ assistantId: t.id }))}>
              <Avatar kind={t.kind} online={t.online} size={40} />
              <span className="item-copy">
                <b>{t.name}</b>
                <small>{t.online ? "发起私聊" : "设备未连接"}</small>
              </span>
            </B>
          ))}
        {!shown.length && filter !== "助手" && (
          <Empty title={filter === "未读" ? "暂无未读消息" : "暂无会话"} icon="message">
            <B sm icon="plus" onClick={() => s.modal({ type: "newRoom" })}>
              发起聊天
            </B>
          </Empty>
        )}
      </div>
      {!compact && (
        <B flat className="switchaccount" aria-label="账号与设置" onClick={() => s.modal({ type: "settings" })}>
          <Avatar person={me.userId} size={32} />
          <span className="item-copy">
            <b>{me.name}</b>
            <small>{name?.title || s.data.company}</small>
          </span>
          {me.admin && <span className="melabel">管理员</span>}
          <I name="chevronDown" size={14} />
        </B>
      )}
    </div>
  );
}
function ChatHead({ room }: { room: Room }) {
  const v = useView();
  const file = v.messages
    .slice()
    .reverse()
    .find((m) => m.request?.fileId || m.file);
  const attached = file?.request?.fileId ?? file?.file?.id;
  const tool = s.tool(room.agentId);
  const open = () => {
    if (v.fileId) s.closeFile();
    else if (attached)
      s.openFile(attached, {
        preview: file?.request?.status === "pending" ? file.request.id : undefined,
        thread: file?.request?.thread,
      });
    else s.section("docs");
  };
  return (
    <header className="panehead chathead">
      <IB label="返回消息列表" icon="chevronLeft" className="backmobile" onClick={() => s.set({ list: true })} />
      <IB label="切换会话" icon="menu" className="openlist" onClick={() => s.modal({ type: "chats" })} />
      <B flat className="roomtitle" aria-label="会话信息" onClick={() => s.modal({ type: "room" })}>
        <h2>{room.name}</h2>
        {room.kind === "channel" && (
          <span className="member-count">
            <I name="members" size={14} />
            {room.members.length}
          </span>
        )}
        {tool && <small>{tool.online ? "在线" : "离线"}</small>}
        <I name="chevronDown" size={14} />
      </B>
      <span className="spacer" />
      {!v.online && <small className="reconnecting">正在重连</small>}
      <IB label="搜索消息" icon="search" onClick={() => s.modal({ type: "search" })} />
      <IB
        label={v.fileId ? "收起文档" : "打开文档"}
        icon="sidebar"
        className={cx("doc-toggle", v.fileId && "active")}
        onClick={open}
      />
      <IB label="会话设置" icon="settings" onClick={() => s.modal({ type: "room" })} />
    </header>
  );
}
function MessageItem({ m }: { m: Message }) {
  const { quote, file } = m;
  const v = useView();
  return (
    <>
      <article id={`msg-${m.id}`} className={cx("msg", v.target?.id === m.id && "selected-message")}>
        <div className="face">
          <Avatar person={m.userId} />
        </div>
        <div className="msgbody">
          <div className="byline">
            <b>{s.name(m.userId)}</b>
            {m.userId === s.data.me.userId && <span className="melabel">我</span>}
            <Stamp at={m.createdAt} />
          </div>
          {quote && (
            <B flat className="quote" onClick={() => s.action(() => s.jump(quote.id))}>
              <QuoteLine author={s.name(quote.userId)} body={quote.body} />
            </B>
          )}
          <div className="chattext">
            <Marked text={m.body} />
          </div>
          {file && !m.request && (
            <B flat className="doclink" onClick={() => s.openFile(file.id)}>
              <FileIcon />
              <b>{file.title}</b>
              <I name="chevronRight" size={14} />
            </B>
          )}
          <div className="hovertools">
            <IB
              icon="quote"
              label="引用消息"
              onClick={() => {
                s.draftChange({ quote: m });
                document.getElementById("composer")?.focus();
              }}
            />
            <IB
              icon="copy"
              label="复制消息"
              onClick={() =>
                s.action(async () => {
                  await navigator.clipboard.writeText(m.body);
                  s.note("消息已复制");
                })
              }
            />
          </div>
        </div>
      </article>
      {m.request && <TaskMessage task={m.request} />}
    </>
  );
}
function Timeline() {
  const v = useView();
  const feed = useRef<HTMLDivElement>(null);
  const near = useRef(true);
  const anchor = useRef<{ height: number; scroll: number } | undefined>(undefined);
  const [unseen, showUnseen] = useState(false);
  const last = v.messages.at(-1);
  useLayoutEffect(() => {
    const el = feed.current;
    if (!el || v.target || v.loading || !v.messages.length || !last?.id) return;
    if (anchor.current) {
      el.scrollTop = anchor.current.scroll + el.scrollHeight - anchor.current.height;
      anchor.current = undefined;
    } else if (near.current || (last?.userId === v.me?.userId && last?.request?.status === "planning"))
      el.scrollTop = el.scrollHeight;
    else if (el.scrollHeight - el.scrollTop - el.clientHeight > 90) showUnseen(true);
  }, [last?.id, last?.userId, last?.request?.status, v.messages.length, v.target, v.me?.userId, v.loading]);
  useLayoutEffect(() => {
    if (v.target) document.getElementById(`msg-${v.target.id}`)?.scrollIntoView({ block: "center" });
  }, [v.target]);
  const earlier = async () => {
    if (!feed.current) return;
    anchor.current = { height: feed.current.scrollHeight, scroll: feed.current.scrollTop };
    try {
      await s.earlier();
    } catch {
      anchor.current = undefined;
      s.note("无法读取更早消息，请重试");
    }
  };
  const today = new Date().toDateString();
  return (
    <div
      className="feed"
      ref={feed}
      onScroll={(e) => {
        const el = e.currentTarget;
        near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
        if (near.current) showUnseen(false);
      }}
    >
      <div className="feedinner">
        {v.loading ? (
          <Spinner label="正在加载会话" />
        ) : v.roomError ? (
          <Empty title={v.roomError}>
            <B onClick={() => s.messages()}>重试</B>
          </Empty>
        ) : !v.messages.length ? (
          <Empty title={s.current?.agentId ? "直接发消息给助手" : "还没有消息"} icon="message">
            <small>
              {s.current?.agentId
                ? "私聊仅你可见，@ 同事会在评论写入后提醒对方"
                : "发一条消息，或 @ 助手提问、查找和重构文档"}
            </small>
          </Empty>
        ) : (
          <>
            {v.more && (
              <div className="center">
                <B flat className="linkbtn" onClick={earlier}>
                  查看更早消息
                </B>
              </div>
            )}
            {v.messages.map((m, i) => {
              const day = new Date(m.createdAt);
              const previous = v.messages[i - 1];
              const first = !previous || day.toDateString() !== new Date(previous.createdAt).toDateString();
              return (
                <Fragment key={m.id}>
                  {first && (
                    <div className="dayline">
                      <i />
                      {day.toDateString() === today ? "今天" : day.toLocaleDateString("zh-CN")}
                      <i />
                    </div>
                  )}
                  <MessageItem m={m} />
                </Fragment>
              );
            })}
          </>
        )}
      </div>
      {unseen && (
        <B
          className="unseen"
          sm
          icon="arrowDown"
          onClick={() => {
            if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
          }}
        >
          到最新消息
        </B>
      )}
    </div>
  );
}
const leading = /^@(超信助手|Codex|Claude(?:\s+Code)?)(?=\s|[，,：:]|$)\s*/iu;
type PickItem = { id: string; title: string; detail: string; person?: Person; tool?: Tool };
function Compose({ room }: { room: Room }) {
  const v = useView(),
    draft = s.draft;
  const [choice, choose] = useState<"mention" | "emoji" | "assistant">();
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const { tools, people, files } = s.data;
  const raw = draft.text;
  const mentioned = raw.match(leading)?.[1]?.toLowerCase();
  const fixed = s.tool(room.agentId);
  const active =
    fixed ?? tools.find((t) => t.name.toLowerCase() === mentioned || (mentioned === "claude" && t.kind === "claude"));
  const effective = active ?? tools.find((t) => t.kind === "official" && t.allowed);
  const context = files.find((f) => f.id === draft.fileId);
  const fragment = raw.match(/@([^\s@，。]*)$/u);
  const term = fragment?.[1]?.toLowerCase() ?? "";
  const matches = (...values: string[]) => values.join(" ").toLowerCase().includes(term);
  const suggestions: PickItem[] = [
    ...tools
      .filter((t) => t.allowed && !fixed && (!active || choice === "assistant") && matches(t.name))
      .map((tool) => ({ id: tool.id, tool, title: tool.name, detail: tool.online ? modeName(tool.mode) : "离线" })),
    ...people
      .filter(
        (p) =>
          choice !== "assistant" &&
          p.enabled &&
          p.id !== s.data.me.userId &&
          (active || room.members.includes(p.id)) &&
          matches(p.name, p.title, p.login),
      )
      .map((person) => ({
        id: person.id,
        person,
        title: person.name,
        detail: `@${person.login} · ${person.title}`,
      })),
  ];
  const open = (mode: typeof choice) => {
    choose(mode);
    setIndex(0);
  };
  const change = (text: string) => {
    s.draftChange({ text, assistantId: undefined });
    open(/@[^\s@，。]*$/u.test(text) ? "mention" : undefined);
  };
  const pick = (p: PickItem) => {
    const stripped = raw.replace(/@[^\s@，。]*$/u, "");
    const name =
      p.person && people.some((other) => other.id !== p.id && other.name === p.title) ? p.person.login : p.title;
    const text = p.tool ? `@${name} ${stripped.replace(leading, "")}` : `${stripped}@${name} `;
    s.draftChange({ text, assistantId: undefined });
    open(undefined);
    ref.current?.focus();
  };
  useEffect(() => {
    const clear = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        choose(undefined);
        setIndex(0);
      }
    };
    document.addEventListener("pointerdown", clear);
    return () => document.removeEventListener("pointerdown", clear);
  }, []);
  const send = () => {
    open(undefined);
    void s.send();
    ref.current?.focus();
  };
  const good = raw.trim().length > 0;
  const show = choice === "mention" || choice === "assistant";
  const chips = suggestions.slice(0, 30);
  const example = () => {
    const name = effective?.name;
    const demo = files.find((f) => f.title === "会员系统需求");
    const prompt = demo
      ? sample
      : `把《${context?.title ?? files[0]?.title ?? "文档名"}》里的“原文”改成“新内容”，评论“请确认”并 @`;
    change((name && !fixed ? `@${name} ` : "") + prompt);
    open(undefined);
    ref.current?.focus();
  };
  return (
    <div className="writewrap">
      <div className="composer" ref={box}>
        {draft.quote && (
          <div className="draftquote">
            <QuoteLine author={s.name(draft.quote.userId)} body={draft.quote.body} />
            <IB icon="close" label="取消引用" onClick={() => s.draftChange({ quote: undefined })} />
          </div>
        )}
        {context && (
          <div className="draftquote">
            <I name="document" size={16} />
            <span>{context.title}</span>
            <IB icon="close" label="取消关联文档" onClick={() => s.draftChange({ fileId: undefined })} />
          </div>
        )}
        {s.data.modelSource === "bailian" && (active?.kind === "official" || (!active && room.proactive)) && (
          <div className="model-notice">
            <I name="sparkle" size={14} />
            <span>
              {active ? "百炼会按需接收指令、近期上下文及相关文档内容" : "主动协助已开启，匹配的文档指令会使用百炼"}
            </span>
          </div>
        )}
        {active && !active.online && (
          <div className="offline-tip">
            {active.name} 离线，指令不会排队。
            <B flat className="linkbtn" onClick={() => s.modal({ type: "device", tool: active })}>
              连接设备
            </B>
          </div>
        )}
        <Textarea
          id="composer"
          aria-label="输入消息"
          autoGrow
          ref={ref}
          rows={2}
          placeholder={fixed ? `发消息给 ${fixed.name}…` : "发消息，输入 @ 提及同事或助手…"}
          value={raw}
          maxLength={8000}
          onChange={(e) => change(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              open(undefined);
              return;
            }
            if (show && chips[0] && ["ArrowUp", "ArrowDown", "Enter", "Tab"].includes(e.key)) {
              e.preventDefault();
              if (e.key === "Enter" || e.key === "Tab") pick(chips[index] ?? chips[0]);
              else setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + chips.length) % chips.length);
            } else if (e.key === "Enter" && !e.shiftKey && (!phone() || e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="writetools">
          <IB label="关联文档" icon="attach" onClick={() => s.modal({ type: "attach" })} />
          <IB
            label="提及同事或助手"
            icon="at"
            onClick={() => {
              open(choice === "mention" ? undefined : "mention");
              ref.current?.focus();
            }}
          />
          <IB label="表情" icon="smile" onClick={() => open(choice === "emoji" ? undefined : "emoji")} />
          <IB
            label="助手快捷指令"
            icon="sparkle"
            onClick={() => open(choice === "assistant" ? undefined : "assistant")}
          />
          <span className="spacer" />
          {effective && (
            <B
              flat
              className="mode"
              aria-label="助手工作模式"
              onClick={() => s.modal({ type: "assistant", tool: effective })}
            >
              <I name={effective.readOnly ? "eye" : "shield"} size={14} />
              {effective.readOnly ? "只读" : modeName(effective.mode)}
              <I name="chevronDown" size={14} />
            </B>
          )}
          <B flat className="sendmsg" aria-label="发送消息" disabled={!good || v.busy} onClick={send}>
            <I name="arrowUp" size={20} />
          </B>
        </div>
        {show && (
          <div className="suggestions">
            {choice === "assistant" && effective && (
              <B flat icon="document" onClick={example}>
                填入修改文档示例
              </B>
            )}
            {chips.map((p, i) => (
              <B flat key={p.id} className={i === index ? "highlight" : ""} onClick={() => pick(p)}>
                <Avatar person={p.person} kind={p.tool?.kind} size={26} />
                <b>{p.title}</b>
                <small>{p.detail}</small>
              </B>
            ))}
            {!chips.length && choice !== "assistant" && <small>没有匹配的同事或助手</small>}
          </div>
        )}
        {choice === "emoji" && (
          <div className="suggestions">
            <div className="emojis">
              {["👍", "👌", "🎉", "❤️", "🙏", "😊", "👏", "✅"].map((x) => (
                <B
                  flat
                  key={x}
                  onClick={() => {
                    change(raw + x);
                    ref.current?.focus();
                  }}
                >
                  {x}
                </B>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
export function Chat() {
  useView();
  const room = s.current;
  if (!room)
    return (
      <section className="chatpane">
        <Empty title="开始团队协作" icon="members">
          <B
            primary
            icon="plus"
            onClick={() => s.modal({ type: s.data.me.admin && s.data.people.length === 1 ? "admin" : "newRoom" })}
          >
            {s.data.me.admin && s.data.people.length === 1 ? "添加第一位同事" : "发起会话"}
          </B>
        </Empty>
      </section>
    );
  return (
    <section className="chatpane">
      <ChatHead room={room} />
      <Timeline key={room.id} />
      <Compose room={room} key={`write${room.id}`} />
    </section>
  );
}
