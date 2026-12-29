import type { Database, Executor, schema as t } from "@agenteschat/db";
import { checkRecipient } from "./comments";
import { type Actor, Problem, type RequestRow, requireValue, roster, type Tool } from "./core";
import { allow, type FileRow, filesFor, fullFile } from "./documents";
import { type Hit, type Intent, namedFile, type Proposal, proposalFor, targets } from "./planner";
import type { Online } from "./rooms";
import { anchorAt, type Line, linesOf, unpack } from "./text";
import { authorized, find, update } from "./tickets";

type Plan = t.ScPlan;
export type Prepared = { r: RequestRow; a: Actor; item: Tool; prompt: Proposal; snapshot: Line[] };
type Next = Prepared | { r: RequestRow };
export async function prepare(db: Database, r: RequestRow, online: Online): Promise<Next> {
  return db.transaction(async (tx) => {
    let current = await find(tx, r.orgId, r.id, true);
    if (current.status !== "planning" || current.revision !== r.revision) return { r: current };
    const { a, item, settings } = await authorized(tx, current, online);
    const title = namedFile(r.source);
    if (!current.fileId) {
      const permitted = settings.documentIds ? new Set(settings.documentIds) : null;
      const docs = (await filesFor(tx, a, { title })).filter((f) => !permitted || permitted.has(f.id));
      if (!docs.length) throw new Problem(403, "找不到可用文档，请核对名称、文档权限和助手的授权范围", "denied");
      if (!title || docs.length > 1) {
        const choices = docs.map((f) => ({
          id: f.id,
          label: f.title,
          detail: `${f.space} · v${f.version} · ${f.id.slice(-6)}`,
        }));
        return {
          r: await update(tx, current, "which", {
            problem: title ? "有多份同名文档，请选择一份" : "请选择要修改的文档",
            plan: { choices },
          }),
        };
      }
      current = await update(tx, current, "planning", { fileId: requireValue(docs[0]).id });
    }
    const file = await fullFile(tx, a, requireValue(current.fileId));
    allow(file, a.userId, "edit");
    if (title && title !== file.title) throw new Problem(409, "引用的文档与指令中的文档名不一致，请核对", "conflict");
    if (file.kind !== "document") throw new Problem(400, "表格操作需要接入支持工具调用的助手", "nothing");
    const doc = unpack(file.state);
    try {
      const snapshot = linesOf(doc, file.order);
      const prompt = proposalFor(current.source, file.title, snapshot);
      return { r: current, a, item, prompt, snapshot };
    } finally {
      doc.destroy();
    }
  });
}
export async function verifyPerson(tx: Executor, a: Actor, file: FileRow, plan: Plan) {
  if (!plan.recipient) return;
  const id = requireValue(plan.personId, "无法找到接收人", 403);
  await checkRecipient(tx, a.orgId, file, id);
  const [person] = (await roster(tx, a.orgId)).filter((p) => p.id === id);
  if (!person || person.name !== plan.name || person.login !== plan.who)
    throw new Problem(409, "接收人资料已变化，请重新核对", "conflict");
}
export async function choosePerson(tx: Executor, a: Actor, file: FileRow, r: RequestRow, plan: Plan) {
  if (!plan.recipient) return null;
  const raw = plan.recipient;
  const matches = (await roster(tx, r.orgId)).filter((p) => p.name === raw || p.login === raw.toLowerCase());
  if (!matches.length) throw new Problem(400, "没有找到这位同事，请检查 @姓名 或 @账号", "nothing");
  if (matches.length > 1 && !plan.personId) {
    const choices = matches.map((p) => ({
      id: p.id,
      label: p.name,
      detail: [p.title, `@${p.login}`].filter(Boolean).join(" · "),
    }));
    return update(tx, r, "person", { problem: "有同名同事，请选择评论接收人", plan: { ...plan, choices } });
  }
  const person = matches.find((p) => !plan.personId || p.id === plan.personId);
  if (!person) throw new Problem(409, "选定的接收人已变化，请重新检查", "conflict");
  await checkRecipient(tx, a.orgId, file, person.id);
  plan.personId = person.id;
  plan.name = person.name;
  plan.who = person.login ?? undefined;
  return null;
}
function choiceId(hit: Hit) {
  const sum = new Bun.CryptoHasher("sha256").update(hit.line.text).digest("hex").slice(0, 20);
  return `${hit.id}:${sum}`;
}
function blockChoices(hits: Hit[], intent: Intent, lines: Line[]) {
  return hits.map((h) => {
    const left = Math.max(0, h.offset - 32);
    const right = h.offset + intent.needle.length;
    const label = `${h.line.text.slice(left, h.offset)}「${intent.needle}」${h.line.text.slice(right, right + 32)}`;
    return {
      id: choiceId(h),
      label,
      detail: `第 ${lines.indexOf(h.line) + 1} 段 · 第 ${h.offset + 1} 字`,
    };
  });
}
export async function preview(
  db: Database,
  ctx: Prepared,
  intent: Intent,
  online: Online,
  forceAsk: boolean,
  usage?: Plan["usage"],
) {
  return db.transaction(async (tx) => {
    const r = await find(tx, ctx.r.orgId, ctx.r.id, true);
    if (r.status !== "planning" || r.revision !== ctx.r.revision) return r;
    const { a, settings } = await authorized(tx, r, online);
    const file = await fullFile(tx, a, requireValue(r.fileId), true);
    allow(file, a.userId, "edit");
    if (file.title !== ctx.prompt.title) throw new Problem(409, "文档名称已改变，请重新核对", "conflict");
    if (file.kind !== "document") throw new Problem(400, "表格操作需要接入支持工具调用的助手", "nothing");
    const doc = unpack(file.state);
    try {
      const plan: Plan = { ...intent, usage, title: file.title, personId: r.plan.personId, headline: r.plan.headline };
      const lines = linesOf(doc, file.order);
      const hits = targets(lines, intent);
      if (!hits.length) throw new Problem(409, "找不到指令中的原文，可能已被修改。请核对最新文档。", "conflict");
      if (hits.length > 50) throw new Problem(400, "命中位置过多，请补充目标句中的其他词语", "nothing");
      if (!plan.headline && hits.length > 1)
        return update(tx, r, "block", {
          plan: { ...plan, choices: blockChoices(hits, intent, lines) },
          problem: "多处原文符合条件，请指定只改哪一处",
        });
      const hit = plan.headline ? hits.find((h) => choiceId(h) === plan.headline) : hits[0];
      if (!hit || !ctx.snapshot.some((l) => l.id === hit.line.id && l.text === hit.line.text))
        throw new Problem(409, "分析时目标原文已发生变化，请重新检查", "conflict");
      plan.headline = choiceId(hit);
      plan.line = hit.line.text;
      plan.where = String(hit.offset);
      plan.block = hit.line.id;
      plan.before = anchorAt(doc, hit.line.id, hit.offset, intent.needle);
      const waiting = await choosePerson(tx, a, file, r, plan);
      if (waiting) return waiting;
      const mode = r.mode === "ask" || settings.mode === "ask" || forceAsk ? "ask" : "auto";
      return update(tx, r, mode === "ask" ? "pending" : "running", { plan, mode, identity: settings.identity });
    } finally {
      doc.destroy();
    }
  });
}
