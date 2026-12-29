import { flushSync } from "react-dom";
import { session as s } from "./session";
import type { Tool } from "./types";
import { Avatar, B, Brand, type Glyph } from "./ui";

type Starter = { icon: Glyph; label: string; message: string; slot: string };

function suggestions(tool: Tool): Starter[] {
  if (tool.documentIds?.length === 0) return [];
  const edit = !tool.readOnly;
  if (tool.kind === "official" && !s.data.model)
    return edit
      ? [
          {
            icon: "document",
            label: "修改并评论",
            message: "把《文档名》里的“原文”改成“新内容”，在这句话上评论“请确认”。",
            slot: "文档名",
          },
        ]
      : [];
  const tasks: Starter[] = [
    { icon: "document", label: "总结文档", message: "总结《文档名》里的关键决定、待办和负责人。", slot: "文档名" },
    { icon: "spreadsheet", label: "分析表格", message: "分析《表格名》的数据，找出主要变化和异常值。", slot: "表格名" },
  ];
  if (edit)
    tasks.push({
      icon: "sparkle",
      label: "重构文档",
      message: "把《文档名》重构成背景、目标、实施计划和风险四节，保留原有事实和数据。",
      slot: "文档名",
    });
  return tasks;
}

function prepare({ message, slot }: Starter) {
  if (s.draft.text || s.draft.fileId) return;
  flushSync(() => s.draftChange({ text: message }));
  const input = document.querySelector<HTMLTextAreaElement>("#composer");
  input?.focus();
  const start = message.indexOf(slot);
  if (start >= 0) input?.setSelectionRange(start, start + slot.length);
}

export function AssistantWelcome({ tool }: { tool: Tool }) {
  const ready = tool.allowed && tool.online;
  const tasks = ready && !s.draft.text && !s.draft.fileId ? suggestions(tool) : [];
  return (
    <div className="chat-welcome">
      <Avatar kind={tool.kind} size={56} online={ready} />
      <h2>{tool.name}</h2>
      <p>
        {!tool.allowed
          ? "当前账号暂时无法使用这位助手。"
          : !ready
            ? "助手离线，连接后即可开始私聊。"
            : "私聊仅你可见。文档评论按文档权限展示。"}
      </p>
      {tasks.length > 0 && (
        <div className="toolbar wrap">
          {tasks.map((item) => (
            <B key={item.label} icon={item.icon} onClick={() => prepare(item)}>
              {item.label}
            </B>
          ))}
        </div>
      )}
    </div>
  );
}

export function TeamWelcome() {
  const first = s.data.me.admin && s.data.people.length === 1;
  return (
    <div className="chat-welcome">
      <Brand size={56} />
      <h2>开始团队协作</h2>
      <p>{first ? "为同事开通账号，一起在群聊里讨论和修改文档。" : "发起私聊或群聊，在会话中 @ 助手处理文档。"}</p>
      <div className="toolbar wrap">
        <B primary icon="plus" onClick={() => s.modal({ type: first ? "admin" : "newRoom" })}>
          {first ? "添加第一位同事" : "发起会话"}
        </B>
        <B icon="sparkle" onClick={() => s.section("tools")}>
          我的助手
        </B>
      </div>
    </div>
  );
}
