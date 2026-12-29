import { Changes } from "./changes";
import { CopyMarkdown, MarkdownReply } from "./markdown";
import { session as s, useView } from "./session";
import { identities, modeName, type Plan, type Task } from "./types";
import { Avatar, B, cx, I, Marked, Stamp, StateTag } from "./ui";

export function Diff({ plan, context = false }: { plan: Plan; context?: boolean }) {
  const offset = Number(plan.offset ?? 0);
  const raw = plan.line ?? "";
  return (
    <span className="inlinechange">
      {context && raw.slice(0, offset)}
      <del>{plan.needle}</del>
      {!context && <I name="arrowRight" size={16} />}
      <ins>{plan.replacement}</ins>
      {context && raw.slice(offset + (plan.needle?.length ?? 0))}
    </span>
  );
}
export function openTask(task: Task) {
  if (!task.fileId) return;
  const preview = task.status === "pending" ? task.id : undefined;
  s.openFile(task.fileId, { preview, thread: task.thread, block: task.plan?.block });
}
export function TaskActions({ task, details = false }: { task: Task; details?: boolean }) {
  const { busy, fileId, preview } = useView();
  const { status, mine } = task;
  const waiting = mine && !task.restricted && status === "pending";
  const progress = mine && ["planning", "running", "writing", "notifying"].includes(status);
  const choosing = mine && ["which", "block", "person"].includes(status);
  const canRetry = mine && ["failedComment", "failedNotify"].includes(status);
  const recheck =
    mine &&
    !task.plan?.edited &&
    (["conflict", "blocked"].includes(status) || (status === "nothing" && !task.plan?.answer)) &&
    !task.restricted;
  const showPreview = waiting && task.fileId && (fileId !== task.fileId || preview !== task.id);
  const connect = mine && status === "offline" && s.data.tools.find((t) => t.kind === task.kind);
  if (!mine && !task.fileId && !task.plan?.answer) return null;
  return (
    <div className="jobactions">
      {task.plan?.answer && <CopyMarkdown text={task.plan.answer} />}
      {waiting && (
        <>
          <B primary icon="check" disabled={busy} onClick={() => s.request(task, "approve")}>
            批准执行
          </B>
          <B disabled={busy} onClick={() => s.request(task, "decline")}>
            拒绝
          </B>
          <B flat className={cx("linkbtn view-target", showPreview && "visible")} onClick={() => openTask(task)}>
            查看预览
          </B>
        </>
      )}
      {choosing && (
        <B sm disabled={busy} onClick={() => s.request(task, "decline")}>
          取消
        </B>
      )}
      {progress && (
        <B sm icon="stop" disabled={busy} onClick={() => s.request(task, "stop")}>
          停止
        </B>
      )}
      {canRetry && (
        <B primary disabled={busy} icon="refresh" onClick={() => s.request(task, "retry")}>
          {status === "failedNotify" ? "核实并补发" : "补写评论"}
        </B>
      )}
      {recheck && (
        <B sm disabled={busy} onClick={() => s.request(task, "recheck")}>
          {status === "nothing" ? "重新规划" : "重新检查"}
        </B>
      )}
      {connect && (
        <B sm icon="plug" onClick={() => s.modal({ type: "device", tool: connect })}>
          连接助手
        </B>
      )}
      {task.fileId && !waiting && !choosing && !progress && (
        <B sm primary={status === "done"} icon="document" onClick={() => openTask(task)}>
          {task.plan?.edited ? "查看修改" : "查看原文"}
        </B>
      )}
      {mine && task.plan?.canRevert && (
        <B sm flat icon="undo" disabled={busy} onClick={() => s.confirmRevert(task)}>
          撤销修改
        </B>
      )}
      {!details && (
        <>
          <span className="spacer" />
          <B flat className="detail linkbtn" onClick={() => s.modal({ type: "details", job: task })}>
            详情
            <I name="chevronRight" size={14} />
          </B>
        </>
      )}
    </div>
  );
}
export function TaskCard({ task, details = false }: { task: Task; details?: boolean }) {
  const { plan: p, status } = task;
  const { busy } = useView();
  const picked = p?.needle && p.replacement && p.line;
  const steps = p?.steps ?? [];
  const isReply = !!p?.answer;
  const purpose = isReply
    ? status === "nothing"
      ? "想确认一下"
      : "助手回复"
    : p?.grid
      ? p.grid.board
        ? "更新看板"
        : "表格改动"
      : p?.patch
        ? p.patch.rows.length > 1
          ? "文档改动"
          : "修改文档"
        : p?.needle
          ? "修改文档"
          : "助手任务";
  return (
    <section
      className={cx("jobcard", details && "task-details", isReply && "reply-card")}
      data-status={status}
      aria-label="助手请求"
    >
      {(!isReply || details) && (
        <div className="jobtitle">
          <span className="icon-label">
            <I name="sparkle" size={16} />
            {purpose}
          </span>
          {p?.revertedVersion ? <span className="statetag">已撤销</span> : <StateTag status={status} />}
        </div>
      )}
      {p?.answer && <MarkdownReply text={p.answer} />}
      {steps.length > 0 && (details || status === "planning") && (
        <div className="agent-steps" aria-live="polite">
          {(details ? steps : steps.slice(-1)).map((value, i, list) => (
            <div key={list.slice(0, i + 1).join("|")}>
              <I name="check" size={14} />
              <span>{value}</span>
            </div>
          ))}
        </div>
      )}
      {task.restricted && (
        <div className="restricted">
          <I name="lock" size={16} />
          {status === "done" ? "已处理一份受限文档" : "文档详情仅对有权查看的人开放"}
        </div>
      )}
      {!task.restricted && task.fileId && p && (
        <div className="jobinfo">
          <B flat className="filepath" onClick={() => openTask(task)}>
            <I name="document" size={16} />
            <b>{p.title}</b>
            <I name="chevronRight" size={14} />
            <span>{task.version ? `版本 ${task.version}` : p.space}</span>
          </B>
          {p.grid && (
            <div className="grid-diff">
              <b>{p.grid.summary}</b>
              {p.grid.changes.slice(0, details ? undefined : 3).map((row) => (
                <div key={`${row.sheet}!${row.cell}`}>
                  <strong>{row.cell}</strong>
                  <span>
                    {row.before && <del>{row.before}</del>}
                    <ins>{row.after || "清空"}</ins>
                  </span>
                </div>
              ))}
              {!details && p.grid.changes.length > 3 && (
                <B flat className="linkbtn" onClick={() => s.modal({ type: "details", job: task })}>
                  查看全部 {p.grid.changes.length} 项
                </B>
              )}
            </div>
          )}
          {p.patch && (
            <Changes patch={p.patch} details={details} onMore={() => s.modal({ type: "details", job: task })} />
          )}
          {picked && (
            <div className="changerow">
              {details ? (
                <Diff plan={p} context />
              ) : (
                <>
                  <span>
                    {p.line
                      ?.slice(Math.max(0, Number(p.offset) - 16), Number(p.offset))
                      .replace(/[，,。为：:\s]+$/u, "") || "选中文字"}
                  </span>
                  <Diff plan={p} />
                </>
              )}
            </div>
          )}
          {p.note && p.name && (
            <div className="commentline">
              <I name="comment" size={16} />
              <span>
                评论 <b title={p.who}>@{p.name}</b> {p.note}
              </span>
            </div>
          )}
          {p.note && !p.name && (
            <div className="commentline">
              <I name="comment" size={16} />
              <span>评论 {p.note}</span>
            </div>
          )}
          {p.edited && (
            <small className="delivered">
              <I name="check" size={14} />
              {[
                p.revertedVersion ? `已在版本 ${p.revertedVersion} 恢复正文` : "正文已更新",
                p.commented && "评论已保存",
                p.notified && `已提醒 ${p.name}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          )}
        </div>
      )}
      {task.problem && !task.restricted && (
        <p className="problem" role="status">
          {task.problem}
        </p>
      )}
      {task.choices && (
        <div className="choices">
          {task.choices.map((ch) => (
            <B flat key={ch.id} disabled={busy} onClick={() => s.request(task, "choose", ch.id)}>
              <span className="item-copy">
                <b>{ch.label}</b>
                <small>{ch.detail}</small>
              </span>
              <I name="chevronRight" size={16} />
            </B>
          ))}
        </div>
      )}
      {details && (
        <dl className="jobfacts">
          <dt>发起人</dt>
          <dd>{s.name(task.owner)}</dd>
          <dt>执行助手</dt>
          <dd>{task.agent}</dd>
          {p?.run && (
            <>
              <dt>执行记录</dt>
              <dd>
                {p.run.turns} 轮决策 · {p.run.calls} 次工具调用
              </dd>
              {!!p.run.tools?.length && (
                <>
                  <dt>工具记录</dt>
                  <dd className="tool-names">{p.run.tools.join(" → ")}</dd>
                </>
              )}
              <dt>上下文</dt>
              <dd>
                {p.run.compactions ? `已自动压缩 ${p.run.compactions} 次` : "未触发压缩"} · 本轮约 {p.run.tokens} Token
              </dd>
            </>
          )}
          {p?.usage && (
            <>
              <dt>调用模型</dt>
              <dd>{p.usage.model}</dd>
              <dt>本次用量</dt>
              <dd>
                输入 {p.usage.input} · 输出 {p.usage.output}
                {" Token"}
                {p.usage.cached > 0 ? `（输入含缓存 ${p.usage.cached}）` : ""}
              </dd>
            </>
          )}
          {task.mode && (
            <>
              <dt>工作模式</dt>
              <dd>{modeName(task.mode)}</dd>
            </>
          )}
          {p && (
            <>
              <dt>展示身份</dt>
              <dd>{identities[p.identity]}</dd>
            </>
          )}
          <dt>最后更新</dt>
          <dd>
            <Stamp at={task.updatedAt} full />
          </dd>
        </dl>
      )}
      <TaskActions task={task} details={details} />
    </section>
  );
}
export function TaskMessage({ task }: { task: Task }) {
  return (
    <article className="msg agentmsg">
      <div className="face">
        <Avatar kind={task.kind} />
      </div>
      <div className="msgbody">
        <div className="byline">
          <b>{task.agent}</b>
          <span className="botlabel">{task.kind === "official" ? "官方助手" : "私人助手"}</span>
          <Stamp at={task.createdAt} />
        </div>
        <TaskCard task={task} />
      </div>
    </article>
  );
}
export function QuoteLine({ author, body }: { author: string; body: string }) {
  return (
    <span className="quote-content">
      <b>{author}</b> <Marked text={body.slice(0, 160)} />
    </span>
  );
}
