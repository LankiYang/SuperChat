import { and, desc, type Executor, eq, inArray, isNull, lt, schema as t } from "@agenteschat/db";
import { type Actor, Problem, type RequestRow, type Settings, unique } from "./core";
import { filesFor } from "./documents";
import type { VisibleFile } from "./messages";
import { subject } from "./planner";

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
export const scoped = (files: VisibleFile[], settings: Settings) => {
  const allowed = settings.documentIds && new Set(settings.documentIds);
  return allowed ? files.filter((f) => allowed.has(f.id)) : files;
};
const label = (f: VisibleFile) => ({
  id: f.id,
  label: f.title,
  detail: `${f.space} · v${f.version} · ${f.id.slice(-6)}`,
});
export const choicesFor = (files: VisibleFile[]) => files.map(label);
export async function agentContext(tx: Executor, a: Actor, r: RequestRow, settings: Settings) {
  const files = scoped(await filesFor(tx, a), settings);
  const visible = new Map(files.map((f, i) => [f.id, { ...f, ref: `D${i + 1}` }]));
  const instruction = subject(r.source);
  const prompt = norm(instruction);
  const names = unique([...instruction.matchAll(/《([^》]+)》/gu)].map((m) => norm(m[1] ?? "")));
  const matches = files.filter((f) =>
    names.length ? names.includes(norm(f.title)) : norm(f.title).length > 1 && prompt.includes(norm(f.title)),
  );
  const explicit = matches.filter(
    (f) => !matches.some((longer) => longer.title.length > f.title.length && longer.title.includes(f.title)),
  );
  const selected = r.fileId ? visible.get(r.fileId) : undefined;
  if (r.fileId && !selected) throw new Problem(403, "当前无法读取所引用的文档，请核对访问权限和助手授权", "denied");
  if (names.length === 1 && selected && !names.includes(norm(selected.title)))
    throw new Problem(409, "引用与指令中的文档名不一致，请核对目标", "conflict");
  const [message] = await tx
    .select({ meta: t.messages.meta })
    .from(t.messages)
    .where(
      and(
        eq(t.messages.orgId, a.orgId),
        eq(t.messages.channelId, r.channelId),
        eq(t.messages.id, r.messageId),
        isNull(t.messages.deletedAt),
      ),
    );
  const quoteId = message?.meta.quoteId;
  const [quoted] =
    typeof quoteId === "string"
      ? await tx
          .select({ body: t.messages.body, id: t.messages.id })
          .from(t.messages)
          .where(
            and(
              eq(t.messages.orgId, a.orgId),
              eq(t.messages.channelId, r.channelId),
              eq(t.messages.id, quoteId),
              isNull(t.messages.deletedAt),
            ),
          )
      : [];
  const previous = await tx
    .select({
      source: t.scRequests.source,
      file: t.scRequests.fileId,
      status: t.scRequests.status,
      plan: t.scRequests.plan,
      at: t.scRequests.createdAt,
      messageId: t.scRequests.messageId,
    })
    .from(t.scRequests)
    .innerJoin(
      t.messages,
      and(eq(t.messages.orgId, a.orgId), eq(t.messages.id, t.scRequests.messageId), isNull(t.messages.deletedAt)),
    )
    .where(
      and(
        eq(t.scRequests.orgId, a.orgId),
        eq(t.scRequests.channelId, r.channelId),
        eq(t.scRequests.userId, a.userId),
        eq(t.scRequests.agentId, r.agentId),
        lt(t.scRequests.messageId, r.messageId),
      ),
    )
    .orderBy(desc(t.scRequests.messageId))
    .limit(64);
  // Context never crosses rooms, callers, devices or the current grant. It supplies references, not new authority.
  const history = previous.filter(
    (p) =>
      (!p.file || visible.has(p.file)) &&
      !p.plan.sources?.some((id) => !visible.has(id)) &&
      !p.plan.revertedVersion &&
      ["done", "pending", "nothing", "which"].includes(p.status),
  );
  const recent = history.find(
    (p) =>
      r.createdAt.getTime() - p.at.getTime() < 12 * 60 * 60 * 1000 &&
      p.file &&
      (["done", "pending"].includes(p.status) || (p.status === "nothing" && !!p.plan.answer)),
  )?.file;
  const fromQuote = history.find((p) => p.messageId === quoted?.id)?.file;
  const opened = r.plan.contextFileId && visible.has(r.plan.contextFileId) ? r.plan.contextFileId : undefined;
  const focus = fromQuote ?? (prompt.match(/当前|这[份篇个]|打开|右[侧边]/u) ? opened : recent) ?? opened ?? recent;
  const strong = selected?.id ?? (explicit.length === 1 ? explicit[0]?.id : undefined);
  const candidates = explicit.length
    ? explicit
    : files.filter((f) => f.id === focus || f.id === opened || f.id === recent);
  const pinned = strong ?? (candidates.some((f) => f.id === focus) ? focus : undefined);
  const ambiguous = !strong && explicit.length > 1 && !pinned;
  const known = new Set<string>();
  const reveal = (f: VisibleFile) => {
    const d = visible.get(f.id);
    if (!d) return;
    known.add(f.id);
    return {
      document: d.ref,
      title: d.title,
      kind: d.kind,
      space: d.space,
      version: d.version,
      editable: d.role === "edit" && !settings.readOnly,
    };
  };
  const sources = new Set<string>();
  // The model sees short, per-request handles. A guessed UUID never grants access.
  function lookup(ref: string) {
    return [...visible.values()].find((v) => v.ref === ref && known.has(v.id));
  }
  const current = strong ? visible.get(strong) : undefined;
  const contextFiles = current ? [current] : candidates.slice(0, 8);
  const context = {
    instruction,
    mode: r.mode,
    readOnly: settings.readOnly,
    linked: selected?.ref,
    // An untrusted locator belongs to the original attachment, never to the instruction.
    selection:
      selected && selected.id === message?.meta.fileId && typeof message.meta.selection === "string"
        ? message.meta.selection
        : undefined,
    target: current?.ref,
    recent: recent && contextFiles.some((f) => f.id === recent) ? visible.get(recent)?.ref : undefined,
    open: opened && contextFiles.some((f) => f.id === opened) ? visible.get(opened)?.ref : undefined,
    documents: contextFiles.map(reveal),
    quotedMessage: quoted?.body.slice(0, 1000),
  };
  const memory = history.find((p) => p.plan.memory?.sources.every((id) => visible.has(id)))?.plan.memory;
  const conversation = history
    .filter((p) => !memory || p.messageId > memory.through)
    .reverse()
    .map((p) => ({
      id: p.messageId,
      request: subject(p.source),
      state: p.status,
      document: p.file ? visible.get(p.file)?.title : undefined,
      reply: p.plan.answer,
      sources: unique([...(p.file ? [p.file] : []), ...(p.plan.sources ?? [])]),
    }));
  for (const id of memory?.sources ?? []) sources.add(id);
  for (const row of conversation) for (const id of row.sources) sources.add(id);
  for (const f of contextFiles) sources.add(f.id);
  return {
    context,
    memory,
    conversation,
    visible,
    known,
    sources,
    lookup,
    reveal,
    current,
    pinned,
    ambiguous,
    explicit,
    names,
    instruction,
  };
}
export type AgentContext = Awaited<ReturnType<typeof agentContext>>;

function rank(text: string, q: string) {
  if (!q) return 1;
  const s = norm(text);
  if (s === q) return 1000;
  if (s.includes(q)) return 100;
  if (q.includes(s) && s.length > 1) return 60;
  let n = 0;
  for (let i = 1; i < q.length; i++) if (s.includes(q.slice(i - 1, i + 1))) n++;
  return n;
}
export async function searchDocuments(tx: Executor, a: Actor, context: AgentContext, query: string) {
  const q = norm(query);
  const ids = [...context.visible.keys()];
  const excerpts = new Map<string, string>();
  if (q && ids.length) {
    for (let start = 0; start < ids.length; start += 500) {
      const docs = await tx
        .select({ id: t.artifacts.id, excerpt: t.artifacts.excerpt })
        .from(t.artifacts)
        .where(
          and(
            eq(t.artifacts.orgId, a.orgId),
            inArray(t.artifacts.id, ids.slice(start, start + 500)),
            isNull(t.artifacts.deletedAt),
          ),
        );
      for (const d of docs) excerpts.set(d.id, d.excerpt ?? "");
    }
  }
  // Match the local index. Search results contain metadata only; reading text is a separate tool.
  return [...context.visible.values()]
    .map((f) => {
      const title = rank(f.title, q);
      const hit = rank(excerpts.get(f.id) ?? "", q);
      return { f, score: q ? title * 10 + hit : 1, match: title > 0 ? "标题" : "正文" };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
}
