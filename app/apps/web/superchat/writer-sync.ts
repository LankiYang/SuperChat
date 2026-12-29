import { ApiError, api, errText, session as s } from "./session";
import type { Doc, Line } from "./types";

export type WriteStatus = {
  state: "saved" | "pending" | "saving" | "error" | "conflict";
  message?: string;
  latest?: string;
};
type Snapshot = Pick<Doc, "id" | "lines" | "version">;
type Conflict = { remote: Snapshot; header: string; latest: string };
const same = (a?: Line, b?: Line) =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.text === b.text &&
    a.heading === b.heading &&
    (a.level ?? 0) === (b.level ?? 0) &&
    a.list === b.list &&
    JSON.stringify(a.styles ?? []) === JSON.stringify(b.styles ?? []));
const order = (a: Line[], b: Line[]) => a.length === b.length && a.every((l, i) => l.id === b[i]?.id);
const matches = (a: Line[], b: Line[]) => a.length === b.length && a.every((l, i) => same(l, b[i]));
const byId = (rows: Line[]) => new Map(rows.map((row) => [row.id, row]));

// Resolve independent typing within a paragraph. Array.from keeps emoji pairs intact.
function mergeText(base: Line, mine: Line, theirs: Line): Line | undefined {
  if (
    base.styles ||
    mine.styles ||
    theirs.styles ||
    !same({ ...mine, text: base.text }, base) ||
    !same({ ...theirs, text: base.text }, base)
  )
    return;
  const old = Array.from(base.text);
  function delta(text: string) {
    const changed = Array.from(text);
    let start = 0,
      end = 0;
    while (start < Math.min(old.length, changed.length) && old[start] === changed[start]) start++;
    while (
      start + end < Math.min(old.length, changed.length) &&
      old[old.length - 1 - end] === changed[changed.length - 1 - end]
    )
      end++;
    return { start, stop: old.length - end, value: changed.slice(start, changed.length - end) };
  }
  const a = delta(mine.text),
    b = delta(theirs.text);
  const [first, last] = a.start < b.start ? [a, b] : [b, a];
  if (first.stop > last.start || first.start === last.start) return;
  for (const x of [last, first]) old.splice(x.start, x.stop - x.start, ...x.value);
  return { ...base, text: old.join("") };
}

type Merge = { lines: Line[] } | { header: string; latest: string };
// Independent splits and insertions can be placed between the same surviving
// original rows. Competing edits to one gap and ambiguous reorders require review.
function independentOrder(base: Line[], mine: Line[], theirs: Line[], result: Map<string, Line>) {
  const known = byId(base);
  const remaining = base.filter((row) => result.has(row.id));
  const gaps = new Map<number, Line[]>();
  for (const rows of [mine, theirs]) {
    let index = 0;
    const extra = new Map<number, Line[]>();
    for (const row of rows) {
      if (!result.has(row.id)) continue;
      if (known.has(row.id)) {
        if (remaining[index++]?.id !== row.id) return;
      } else {
        const list = extra.get(index) ?? [];
        list.push(row);
        extra.set(index, list);
      }
    }
    if (index !== remaining.length) return;
    for (const [at, items] of extra) {
      if (gaps.has(at)) return;
      gaps.set(at, items);
    }
  }
  const combined = [...(gaps.get(0) ?? [])];
  for (const [i, row] of remaining.entries()) combined.push(row, ...(gaps.get(i + 1) ?? []));
  if (combined.length && combined.length === result.size && new Set(combined.map((row) => row.id)).size === result.size)
    return combined;
}
export function mergeWriting(base: Line[], mine: Line[], theirs: Line[]): Merge {
  if (matches(base, mine)) return { lines: theirs };
  if (matches(base, theirs) || matches(mine, theirs)) return { lines: mine };
  const localOrder = !order(base, mine),
    remoteOrder = !order(base, theirs);
  const before = byId(base),
    local = byId(mine),
    remote = byId(theirs);
  const result = new Map<string, Line>();
  for (const id of new Set([...before.keys(), ...local.keys(), ...remote.keys()])) {
    const origin = before.get(id),
      a = local.get(id),
      b = remote.get(id);
    let row: Line | undefined;
    if (same(a, origin)) row = b;
    else if (same(b, origin) || same(a, b)) row = a;
    else {
      if (origin && a && b) row = mergeText(origin, a, b);
      if (!row) return { header: "同一处有新的修改", latest: b?.text ?? "原文已删除" };
    }
    if (row) result.set(id, row);
  }
  const rows =
    localOrder && remoteOrder && !order(mine, theirs)
      ? independentOrder(base, mine, theirs, result)
      : localOrder
        ? mine
        : theirs;
  if (!rows) return { header: "两边都调整了正文结构", latest: theirs.map((l) => l.text).join("\n") };
  return { lines: rows.flatMap((item) => result.get(item.id) ?? []) };
}
export function composition(base: Snapshot, local: Line[]) {
  const before = byId(base.lines);
  const updates = local.filter((l) => !same(l, before.get(l.id)));
  const ids = order(base.lines, local) ? undefined : local.map((l) => l.id);
  return !updates.length && !ids ? undefined : { op: "compose", version: base.version, updates, order: ids };
}

// Keep the ProseMirror view alive across invalidations. Only one write can be pending per view.
// If a response is lost the next read is merged against the same base before sending anything again.
export class WriterSync {
  private timer?: number;
  private sending?: Promise<boolean>;
  private changed = false;
  private disposed = false;
  private newer?: Snapshot;
  private conflict?: Conflict;
  private composing = false;
  private retry = false;
  private started = 0;
  constructor(
    private base: Snapshot,
    private read: () => Line[],
    private install: (rows: Line[]) => void,
    private status: (value: WriteStatus) => void,
    readonly selectedText: () => string | undefined,
  ) {}
  get dirty() {
    return this.changed || !!this.sending || this.composing;
  }
  get version() {
    return this.base.version;
  }
  composition(active: boolean) {
    this.composing = active;
    if (active) clearTimeout(this.timer);
    else {
      if (!this.sending) this.receive();
      if (this.changed) this.schedule();
    }
  }
  private schedule() {
    clearTimeout(this.timer);
    if (this.disposed || this.conflict || this.composing || this.sending) return;
    if (!this.started) this.started = Date.now();
    this.timer = window.setTimeout(
      () => void this.flush(),
      Math.min(550, Math.max(0, this.started + 2600 - Date.now())),
    );
  }
  change() {
    this.changed = true;
    if (!this.conflict) this.status({ state: "pending" });
    this.schedule();
  }
  remote(snapshot: Snapshot) {
    if (this.disposed || snapshot.id !== this.base.id || snapshot.version <= this.base.version) return;
    if (!this.newer || snapshot.version > this.newer.version) this.newer = snapshot;
    if (!this.sending && !this.composing) this.receive();
  }
  private receive() {
    const remote = this.newer;
    if (!remote || this.disposed || this.composing) return;
    this.newer = undefined;
    if (remote.version <= this.base.version) return;
    const current = this.read();
    const merge = mergeWriting(this.base.lines, current, remote.lines);
    if (!("lines" in merge)) {
      this.conflict = { remote, ...merge };
      this.status({ state: "conflict", message: merge.header, latest: merge.latest });
      return;
    }
    this.conflict = undefined;
    this.base = remote;
    if (!matches(current, merge.lines)) this.install(merge.lines);
    this.changed = !matches(remote.lines, merge.lines);
    this.status({ state: this.changed ? "pending" : "saved" });
    if (this.changed) this.schedule();
  }
  discard() {
    const latest = this.newer ?? this.conflict?.remote ?? this.base;
    this.base = latest;
    this.newer = undefined;
    this.conflict = undefined;
    this.changed = false;
    this.retry = false;
    this.install(latest.lines);
    this.status({ state: "saved" });
  }
  reconnect() {
    if (this.retry && this.changed) void this.flush();
  }
  flush = (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.disposed || this.composing || this.conflict) return Promise.resolve(false);
    if (this.sending) return this.sending;
    if (!this.changed) return Promise.resolve(true);
    this.started = 0;
    this.sending = this.drain().finally(() => {
      this.sending = undefined;
      if (!this.disposed && !this.composing) this.receive();
    });
    return this.sending;
  };
  private async drain(): Promise<boolean> {
    let attempts = 0;
    const url = `/files/${this.base.id}`;
    while (this.changed && !this.disposed && !this.conflict && !this.composing) {
      const lines = this.read();
      const limit =
        lines.length > 500
          ? "正文最多支持 500 段，请拆成多篇文档"
          : lines.some((l) => l.text.length > 10000)
            ? "单段最多支持一万字，请用回车拆开"
            : lines.some((l) => (l.styles?.length ?? 0) > 1000)
              ? "文字格式过多，请用回车拆开或简化格式"
              : undefined;
      if (limit) {
        this.status({ state: "error", message: limit });
        return false;
      }
      const payload = composition(this.base, lines);
      if (!payload) {
        this.changed = false;
        this.status({ state: "saved" });
        return true;
      }
      this.status({ state: "saving" });
      try {
        const { version } = await api<{ version: number }>(`${url}/edit`, payload);
        if (this.disposed) return false;
        this.base = { id: this.base.id, version, lines };
        this.retry = false;
        this.changed = !matches(lines, this.read());
        this.receive();
        s.schedule(false, true);
        if (!this.conflict && !this.changed) this.status({ state: "saved" });
        attempts = 0;
      } catch (e) {
        if (this.disposed) return false;
        if (e instanceof ApiError && e.status === 409 && attempts++ < 2) {
          try {
            const file = await api<Doc>(url);
            if (this.disposed) return false;
            if (file.role !== "edit") {
              void s.document();
              return false;
            }
            if (file.version > this.base.version) {
              this.remote(file);
              this.receive();
              s.schedule(false, true);
              continue;
            }
          } catch {
            this.retry = true;
          }
        }
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) void s.document();
        this.retry = e instanceof ApiError && (e.status === 0 || e.status >= 500);
        this.status({ state: "error", message: errText(e) });
        return false;
      }
    }
    return !this.changed && !this.disposed && !this.conflict && !this.composing;
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
