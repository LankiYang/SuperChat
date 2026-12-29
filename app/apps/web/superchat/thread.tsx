import { Fragment, type ReactNode, useState } from "react";
import { ChangeText } from "./changes";
import { api, session as s, useView } from "./session";
import { Diff } from "./task";
import type { Doc, Line, Peer, SelectionRange, Task, Thread } from "./types";
import { Avatar, B, By, cx, I, IB, Input, Marked, Stamp } from "./ui";
import { selectRange } from "./writing-range";

export function focusThread(id: string) {
  s.set({ thread: id, preview: undefined, modal: undefined, showResolved: true, attention: s.v.attention + 1 });
}
export function Preview({ task }: { task: Task }) {
  const plan = task.plan;
  if (!plan?.note) return null;
  return (
    <div className="thread proposed">
      <div className="threadhead">
        <Avatar kind={task.kind} size={23} />
        <b>{task.agent}</b>
        <small>评论预览</small>
        <span className="spacer" />
        <I name="comment" size={14} />
      </div>
      <p>
        {plan.name && <span className="at">@{plan.name}</span>} {plan.note}
      </p>
    </div>
  );
}
export function Discussion({ note, doc }: { note: Thread; doc: Doc }) {
  const v = useView();
  const [text, setText] = useState("");
  const replies = doc.comments.filter((n) => n.parentId === note.id);
  const canReply = doc.role === "comment" || doc.role === "edit";
  const active = v.thread === note.id;
  const resolve = () =>
    s.action(async () => {
      await api(`/files/${doc.id}/comments/${note.id}`, { resolved: !note.resolved });
      s.set({ thread: note.resolved ? note.id : undefined });
      await s.document();
      s.note(note.resolved ? "讨论已重新打开" : "讨论已解决，可在评论列表查看");
    });
  return (
    <article className={cx("thread", note.resolved && "solved", active && "focused")} id={`note-${note.id}`}>
      {(!note.position || note.partial) && (
        <div className="orphan">
          <b>{note.position ? "部分原文已变更" : "原文已删除或变更"}</b>
          <span>{note.quote}</span>
        </div>
      )}
      <div className="threadhead">
        <Avatar
          size={24}
          kind={note.agentId && note.identity !== "owner" ? (note.kind ?? "official") : undefined}
          person={note.userId}
        />
        <b>
          <By
            externalName={note.externalName}
            id={note.userId}
            agent={note.agentId ?? undefined}
            kind={note.kind}
            identity={note.identity}
          />
        </b>
        <Stamp at={note.createdAt} />
        <span className="spacer" />
        {canReply && (
          <IB
            icon={note.resolved ? "undo" : "check"}
            label={note.resolved ? "重新打开讨论" : "解决讨论"}
            className="smallicon"
            disabled={v.busy}
            onClick={resolve}
          />
        )}
      </div>
      <p>
        <Marked text={note.body} />
      </p>
      {replies.map((reply) => (
        <div key={reply.id} className="threadreply">
          <Avatar person={reply.userId} size={23} />
          <div>
            <b>{s.name(reply.userId)}</b> <Stamp at={reply.createdAt} />
            <p>
              <Marked text={reply.body} />
            </p>
          </div>
        </div>
      ))}
      {note.resolved ? (
        <small>已解决</small>
      ) : canReply ? (
        <form
          className="replyinput"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void s.action(async () => {
              await s.postComment({ body: text.trim(), parentId: note.id }, note.id);
              setText("");
            });
          }}
        >
          <Input
            className="reply-box"
            aria-label="回复评论"
            value={text}
            maxLength={3000}
            placeholder="回复评论…"
            onChange={(e) => setText(e.currentTarget.value)}
          />
          <B flat type="submit" aria-label="发送回复" className="replysubmit" disabled={!text.trim() || v.busy}>
            <I name="arrowUp" size={16} />
          </B>
        </form>
      ) : (
        <small>你拥有查看权限</small>
      )}
    </article>
  );
}
export function InlineText({
  line,
  threads,
  preview,
  peers,
}: {
  line: Line;
  threads: Thread[];
  preview?: Task;
  peers: Peer[];
}) {
  const v = useView();
  const changed = preview?.plan?.patch?.rows.find((row) => (row.after ?? row.before)?.id === line.id);
  if (changed) return <ChangeText row={changed} inline />;
  if (preview?.plan?.needle && line.text === preview.plan.line) return <Diff plan={preview.plan} context />;
  const points = new Set([0, line.text.length]);
  for (const style of line.styles ?? []) {
    points.add(style.from);
    points.add(style.to);
  }
  for (const n of threads)
    if (n.position) {
      points.add(n.position.offset);
      points.add(n.position.offset + n.position.text.length);
    }
  const cursors = peers.filter((p) => p.block === line.id && p.offset !== undefined && p.offset <= line.text.length);
  for (const p of cursors) if (p.offset !== undefined) points.add(p.offset);
  const agent =
    v.agentCursor?.block === line.id && v.agentCursor.version === v.file?.version ? v.agentCursor : undefined;
  const end = agent ? agent.offset + agent.length : 0;
  if (agent) {
    points.add(agent.offset);
    points.add(end);
  }
  const stops = Array.from(points).sort((a, b) => a - b);
  return (
    <>
      {stops.map((offset, i) => {
        const matches = threads.filter(
          (n) => n.position && n.position.offset <= offset && n.position.offset + n.position.text.length > offset,
        );
        const active = matches.find((n) => n.id === v.thread) ?? matches[0];
        const part = line.text.slice(offset, stops[i + 1]);
        let slice: ReactNode =
          agent && offset >= agent.offset && offset < end ? <span className="agent-change">{part}</span> : part;
        for (const style of line.styles ?? []) {
          if (style.from > offset || style.to <= offset) continue;
          if (style.kind === "bold") slice = <strong>{slice}</strong>;
          else if (style.kind === "italic") slice = <em>{slice}</em>;
          else if (style.kind === "underline") slice = <u>{slice}</u>;
          else slice = <s>{slice}</s>;
        }
        return (
          <Fragment key={offset}>
            {agent && offset === end && (
              <span
                className="remote-cursor agent-position"
                data-name={agent.kind === "codex" ? "Codex" : agent.kind === "claude" ? "Claude Code" : "超信助手"}
                aria-hidden="true"
              />
            )}
            {cursors
              .filter((c) => c.offset === offset)
              .map((p) => (
                <span className="remote-cursor" key={p.id} data-name={s.name(p.id)} aria-hidden="true" />
              ))}
            {active ? (
              <mark className={cx(v.thread === active.id && "focused")}>
                <B
                  flat
                  className="inline-link"
                  aria-label={`定位评论 ${active.quote}`}
                  onClick={() => focusThread(active.id)}
                >
                  {slice}
                </B>
              </mark>
            ) : (
              slice
            )}
          </Fragment>
        );
      })}
    </>
  );
}
export function selection(element: HTMLElement, lines: Line[]): SelectionRange | undefined {
  const sel = window.getSelection();
  if (sel?.rangeCount !== 1 || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  function edge(container: Node, offset: number) {
    const target = container instanceof Element ? container : container.parentElement;
    const text = target?.closest(".prose");
    if (!text || !element.closest(".paper")?.contains(text)) return;
    const id = text.closest(".block")?.id.slice(6);
    const index = lines.findIndex((l) => l.id === id);
    if (index < 0) return;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(text);
    prefix.setEnd(container, offset);
    return { index, at: Math.min(prefix.toString().length, lines[index]?.text.length ?? 0) };
  }
  const first = edge(range.startContainer, range.startOffset),
    last = edge(range.endContainer, range.endOffset);
  if (!first || !last || first.index > last.index) return;
  return selectRange(lines.slice(first.index, last.index + 1), first.at, last.at);
}
