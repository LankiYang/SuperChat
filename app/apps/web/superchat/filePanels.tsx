import type { SuperFileKind } from "@agenteschat/live/spreadsheet";
import { useState } from "react";
import { ApiError, api, session as s } from "./session";
import { focusThread } from "./thread";
import { type Change, type Doc, fileKinds, type Modal, type Person, type Role, roles } from "./types";
import { Actions, Avatar, B, By, cx, Empty, I, Input, Panel, Search, Select, Stamp, Textarea } from "./ui";

async function readUpload(f: File) {
  if (!f.size || f.size > 1400000) throw new ApiError("请使用 1.4 MB 以内的非空表格文件", 400);
  if (!/\.(xlsx|xls|csv|tsv|ods)$/iu.test(f.name)) throw new ApiError("请选择 Excel、CSV、TSV 或 ODS 文件", 400);
  const bytes = new Uint8Array(await f.arrayBuffer());
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { name: f.name, data: btoa(raw) };
}
export function NewFile({ initial = "document" }: { initial?: SuperFileKind }) {
  const [kind, kindOf] = useState(initial);
  const [mode, choose] = useState("blank");
  const [file, upload] = useState<File>();
  const imported = kind === "sheet" && mode === "upload";
  const label = fileKinds[kind];
  const [title, setTitle] = useState(""),
    [space, setSpace] = useState("我的文档"),
    [body, setBody] = useState("");
  return (
    <Panel title={`新建${label}`} size="md">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void s.action(async () => {
            const { id } = await api<{ id: string }>("/files", {
              title,
              space,
              kind,
              sample: mode === "sample",
              upload: imported && file ? await readUpload(file) : undefined,
              lines: kind === "document" ? body.split(/\r?\n/u) : [],
            });
            await s.refresh();
            s.openFile(id, { full: true });
          });
        }}
      >
        <fieldset className="file-types" aria-label="文件类型">
          {(["document", "sheet", "base"] as const).map((k) => (
            <B
              type="button"
              flat
              key={k}
              aria-pressed={kind === k}
              icon={k === "sheet" ? "spreadsheet" : k === "base" ? "grid" : "document"}
              onClick={() => {
                kindOf(k);
                choose("blank");
                upload(undefined);
              }}
            >
              {fileKinds[k]}
            </B>
          ))}
        </fieldset>
        {kind !== "document" && (
          <div className="start-file">
            <B flat type="button" aria-pressed={mode === "blank"} onClick={() => choose("blank")}>
              空白{kind === "sheet" ? "工作簿" : "数据表"}
            </B>
            <B
              flat
              type="button"
              aria-pressed={mode === "sample"}
              onClick={() => {
                choose("sample");
                if (!title.trim()) setTitle(kind === "sheet" ? "销售台账" : "迭代事项");
              }}
            >
              {kind === "sheet" ? "销售示例" : "项目示例"}
            </B>
            {kind === "sheet" && (
              <B flat type="button" icon="upload" aria-pressed={imported} onClick={() => choose("upload")}>
                导入文件
              </B>
            )}
          </div>
        )}
        {imported && (
          <label htmlFor="sc-upload">
            选择文件
            <Input
              id="sc-upload"
              type="file"
              accept=".xlsx,.xls,.ods,.csv,.tsv"
              required
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                upload(f);
                if (f) setTitle(f.name.replace(/\.[^.]+$/u, "").slice(0, 150));
              }}
            />
            <small>
              支持 Excel、CSV、TSV 和 ODS，最大 1.4
              MB。仅导入数据和支持的公式，图表、验证规则和条件格式需重新设置。原文件不会更改。
            </small>
          </label>
        )}
        <label htmlFor="sc-document-title">
          {label}标题
          <Input
            id="sc-document-title"
            required
            autoFocus
            value={title}
            maxLength={150}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="填写标题"
          />
        </label>
        <label htmlFor="sc-document-space">
          文档空间
          <Input
            id="sc-document-space"
            required
            value={space}
            maxLength={60}
            onChange={(e) => setSpace(e.target.value)}
          />
        </label>
        {kind === "document" && (
          <label htmlFor="sc-document-initial">
            正文（可选）
            <Textarea
              id="sc-document-initial"
              rows={3}
              value={body}
              maxLength={250000}
              onChange={(e) => setBody(e.target.value)}
              placeholder="可以留空，创建后直接点正文写作，也可以在这里粘贴已有内容"
            />
          </label>
        )}
        <small>仅你可以查看，创建后可按同事设置权限。</small>
        <Actions
          name={imported ? "导入电子表格" : `创建${label}`}
          disabled={!title.trim() || !space.trim() || (imported && !file)}
        />
      </form>
    </Panel>
  );
}
function filterPeople(term: string) {
  return s.data.people.filter(
    (p) => p.enabled && [p.name, p.title, p.login].join(" ").toLowerCase().includes(term.trim().toLowerCase()),
  );
}
export function Share({ doc }: { doc: Doc }) {
  const [term, setTerm] = useState("");
  const people = filterPeople(term).filter((p) => p.id !== doc.owner);
  const options = (["none", "read", "comment", "edit"] as const).map((value) => ({ value, label: roles[value] }));
  function change(p: Person, role: Role) {
    void s.action(async () => {
      await api(`/files/${doc.id}/share`, { userId: p.id, role });
      await s.document();
      s.note(`已更新 ${p.name} 的文档权限`);
    });
  }
  return (
    <Panel title="文档权限" hint="会话成员不会自动获得文档权限。">
      <div className="stack">
        <Search value={term} onChange={setTerm} placeholder="搜索同事或账号" />
        <div className="people-list">
          {people.length ? (
            people.map((p) => (
              <div key={p.id} className="list-item">
                <Avatar person={p} size={32} />
                <span className="item-copy">
                  <b>{p.name}</b>
                  <small>
                    {p.title} · @{p.login}
                  </small>
                </span>
                <Select
                  size="sm"
                  aria-label={`${p.name} 的权限`}
                  value={doc.access?.find((x) => x.userId === p.id)?.role ?? "none"}
                  options={options}
                  onValueChange={(v) => change(p, v)}
                />
              </div>
            ))
          ) : (
            <Empty title="暂时没有可选同事" icon="members" />
          )}
        </div>
        <B primary onClick={() => s.modal()}>
          完成
        </B>
      </div>
    </Panel>
  );
}
export function ManualComment({ input }: { input: Extract<Modal, { type: "comment" }> }) {
  const [body, setBody] = useState(""),
    [recipient, setRecipient] = useState("");
  const people = filterPeople("").filter((p) => p.id !== s.data.me.userId);
  return (
    <Panel title={input.range.block.startsWith("g_") ? "评论单元格" : "评论选文"}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const person = people.find((p) => p.id === recipient);
          const text = person ? `@${person.name} ${body.trim()}` : body.trim();
          void s.action(() => s.postComment({ body: text, range: input.range, recipientId: recipient || undefined }), {
            close: true,
            success: recipient ? "已评论并提醒同事" : "已添加评论",
          });
        }}
      >
        <blockquote className="selected-text">{input.range.text}</blockquote>
        <label htmlFor="sc-comment-recipient">
          提醒同事
          <Select
            id="sc-comment-recipient"
            aria-label="提醒同事"
            value={recipient}
            onValueChange={setRecipient}
            options={[
              { value: "", label: "不提醒" },
              ...people.map((p) => ({ value: p.id, label: `@${p.name} · ${p.login}`, description: p.title })),
            ]}
          />
        </label>
        <label htmlFor="sc-comment-text">
          评论内容
          <Textarea
            id="sc-comment-text"
            required
            autoFocus
            value={body}
            rows={4}
            maxLength={2500}
            onChange={(e) => setBody(e.target.value)}
            placeholder="写下你的想法…"
          />
        </label>
        {input.range.text.length > 10000 && <p className="form-error">引用文字超过一万字，请缩小选文范围。</p>}
        <Actions name="发送评论" disabled={!body.trim() || input.range.text.length > 10000} />
      </form>
    </Panel>
  );
}
export function Write({ doc }: { doc: Doc }) {
  const [text, setText] = useState(doc.title);
  const [original] = useState(doc.title);
  return (
    <Panel title="重命名文档">
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void s.action(() => s.edit({ op: "rename", title: text, expected: original }), { close: true });
        }}
      >
        <label htmlFor="sc-rename-title">
          文档标题
          <Input
            id="sc-rename-title"
            required
            value={text}
            autoFocus
            maxLength={150}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <Actions name="保存" disabled={!text.trim()} />
      </form>
    </Panel>
  );
}
function Version({ change: c, doc }: { change: Change; doc: Doc }) {
  const id = c.block.replace(/^\$(compose|format):/u, "");
  const line = doc.lines.find((l) => l.id === id);
  const revert =
    id === c.block && doc.role === "edit" && line && c.before !== null && c.after !== null && line.text === c.after;
  return (
    <article className="version">
      <div className="toolbar wrap">
        <b>v{c.version}</b>
        <span>
          <By externalName={c.externalName} id={c.userId} agent={c.agentId} kind={c.kind} identity="both" />
        </span>
        <span className="spacer" />
        <Stamp at={c.createdAt} full />
      </div>
      <div className="revision">
        {c.before !== null && <del>{c.before || "空段落"}</del>}
        {c.after !== null && <ins>{c.after || "空段落"}</ins>}
      </div>
      <div className="toolbar wrap">
        {line && (
          <B
            sm
            flat
            className="linkbtn"
            onClick={() => {
              s.modal();
              s.set({ preview: undefined, thread: undefined, block: id, attention: s.v.attention + 1 });
            }}
          >
            定位段落
          </B>
        )}
        {revert && (
          <B
            sm
            flat
            className="linkbtn"
            onClick={() =>
              s.modal({
                type: "confirm",
                message: "恢复到这次修改前的文字？本次恢复也会保存为新版本。",
                verb: "恢复文字",
                action: () => s.edit({ op: "edit", id: c.block, expected: c.after, text: c.before }),
              })
            }
          >
            恢复修改前的文字
          </B>
        )}
      </div>
    </article>
  );
}
export function Versions({ doc }: { doc: Doc }) {
  return (
    <Panel title="版本记录" hint={`当前为 v${doc.version}，显示最近 50 次修改。`} size="md">
      <div className="stack">
        {doc.changes.length ? (
          doc.changes.map((c) => <Version key={c.id} change={c} doc={doc} />)
        ) : (
          <Empty title="文档创建后暂无修改" icon="clock" />
        )}
      </div>
    </Panel>
  );
}
export function Threads({ doc }: { doc: Doc }) {
  const [resolved, toggle] = useState(false);
  const roots = doc.comments.filter((n) => !n.parentId && n.resolved === resolved);
  return (
    <Panel title="文档评论">
      <div className="stack">
        <div className="tabs">
          <B flat className={cx(!resolved && "sel")} onClick={() => toggle(false)}>
            进行中
          </B>
          <B flat className={cx(resolved && "sel")} onClick={() => toggle(true)}>
            已解决
          </B>
        </div>
        {roots.length ? (
          roots.map((n) => (
            <B flat className="list-item" key={n.id} onClick={() => focusThread(n.id)}>
              <span className="item-copy">
                <b>{n.body}</b>
                <small>{n.position ? n.quote : "原文已删除或变更"}</small>
              </span>
              <I name="chevronRight" />
            </B>
          ))
        ) : (
          <Empty title={resolved ? "没有已解决的讨论" : "暂无评论"} icon="comment">
            <small>在文档中选择一段文字即可发起讨论。</small>
          </Empty>
        )}
      </div>
    </Panel>
  );
}
