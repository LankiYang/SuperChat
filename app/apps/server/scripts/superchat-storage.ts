import { strict as assert } from "node:assert";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

// Exercise the actual run/stop entrypoint. This program only ever creates
// synthetic accounts in a fresh private folder, including the restored copy.
const { values } = parseArgs({ args: Bun.argv.slice(2), options: { source: { type: "string" } } });
if (!values.source) throw new Error("Supply the build's --source ZIP");
const source = resolve(values.source);
assert.ok(await Bun.file(source).exists());
const input = resolve(import.meta.dir, "superchat.ts");
const base = await mkdtemp(join(tmpdir(), "superchat-check-"));
const original = join(base, "独立测试 1");
const restored = join(base, "独立测试 2");
async function unusedPort() {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const v = s.port;
  await s.stop(true);
  if (!v) throw new Error("No local test port");
  return v;
}
function run(data: string, args: string[]) {
  return Bun.spawn([process.execPath, "--no-env-file", input, "--data", data, "--source", source, ...args], {
    stdout: "ignore",
    stderr: "inherit",
    stdin: "ignore",
  });
}
async function visit(data: string, first: boolean, verify: (origin: string) => Promise<void>) {
  const port = await unusedPort();
  const origin = `http://127.0.0.1:${port}`;
  const proc = run(data, ["--port", String(port), ...(first ? ["--init", "--sample"] : [])]);
  const health = async () => {
    const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (!response?.ok) return false;
    return ((await response.json()) as { service?: string }).service === "SuperChat";
  };
  try {
    for (let i = 0; i < 1200; i++) {
      if (proc.exitCode !== null) throw new Error("Temporary service stopped");
      if (await health()) break;
      await Bun.sleep(120);
    }
    assert.ok(await health(), "Temporary service not ready");
    await verify(origin);
  } finally {
    if (proc.exitCode === null) {
      const stop = run(data, ["--stop"]);
      const code = await stop.exited;
      if (code !== 0) proc.kill();
      assert.equal(code, 0, "Shutdown command");
    }
    assert.equal(await proc.exited, 0, "Database closed");
  }
}
async function client(data: string, origin: string, login: string) {
  const credentials = await readFile(join(data, "首次登录.txt"), "utf8");
  const password = credentials
    .split(/\r?\n/)
    .find((row) => row.includes(`账号 ${login}  密码 `))
    ?.split("  密码 ")[1];
  assert.ok(password);
  let cookie = "";
  const request = (path: string, body?: unknown) =>
    fetch(`${origin}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  async function api<T>(path: string, body?: unknown) {
    const res = await request(path, body);
    assert.ok(res.ok, `${path} HTTP ${res.status}`);
    return (await res.json()) as T;
  }
  assert.equal((await request("/source")).status, 401);
  const authorized = await request("/login", { login, password });
  assert.ok(authorized.ok, `sign in ${login}`);
  cookie = authorized.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  await authorized.arrayBuffer();
  return { api, request };
}
type Card = { id: string; fileId: string; status: string; revision: number; thread?: string; version?: number };
type Snapshot = {
  version: number;
  comments: { id: string; position: { text: string } }[];
  changes: { requestId: string }[];
  lines: { text: string }[];
};
type State = { rooms: { id: string; name: string }[]; inbox: { id: string; thread: string; read: boolean }[] };
let room = "",
  file = "",
  job = "",
  thread = "",
  notice = "",
  sheet = "",
  baseId = "";
type WorkbookSnapshot = {
  version: number;
  kind: string;
  book: {
    sheets: Array<{
      cells: Record<string, { input: string; text: string; number?: number }>;
      board?: { groupBy: string };
    }>;
  };
};
async function approval(origin: string) {
  const { api, request } = await client(original, origin, "chen");
  const archive = await request("/source");
  assert.equal(archive.headers.get("content-type"), "application/zip");
  const digest = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) throw new Error("Missing response stream");
    const hash = new Bun.CryptoHasher("sha256");
    for await (const buffer of stream) hash.update(buffer);
    return hash.digest("hex");
  };
  assert.equal(await digest(archive.body), await digest(Bun.file(source).stream()));
  console.log("PASS login required, downloaded ZIP is byte-for-byte identical");
  const state = await api<State>("/state");
  room = state.rooms.find((r) => r.name === "产品研发群")?.id ?? "";
  const feed = () => api<{ messages: { request?: Card }[] }>(`/rooms/${room}/messages`);
  const pending = (await feed()).messages.at(-1)?.request;
  assert.ok(pending?.status === "pending");
  job = pending.id;
  file = pending.fileId;
  await api(`/requests/${job}`, { op: "approve", revision: pending.revision });
  for (let i = 0; i < 120; i++) {
    const done = (await feed()).messages.at(-1)?.request;
    if (done?.status === "done" && done.thread) {
      thread = done.thread;
      break;
    }
    await Bun.sleep(150);
  }
  assert.ok(thread);
  const peer = await client(original, origin, "li");
  const delivered = await peer.api<State>("/state");
  assert.equal(delivered.inbox.length, 1);
  notice = delivered.inbox[0]?.id ?? "";
  assert.ok(notice);
  console.log("PASS disk-backed approval and one delivery");
  sheet = (await api<{ id: string }>("/files", { kind: "sheet", sample: true, title: "存储回归销售明细" })).id;
  baseId = (await api<{ id: string }>("/files", { kind: "base", sample: true, title: "存储回归项目记录" })).id;
  await api(`/files/${sheet}/edit`, {
    op: "grid",
    version: 1,
    change: { type: "write", sheet: "销售明细", edits: [{ cell: "C2", values: [[17], [11]] }] },
  });
  await api(`/files/${baseId}/edit`, {
    op: "grid",
    version: 1,
    change: { type: "write", sheet: "事项", edits: [{ cell: "A2", values: [["评审需求"]] }] },
  });
  console.log("PASS saved spreadsheet and linked records");
}
async function check(data: string, origin: string) {
  const peer = await client(data, origin, "li");
  const state = await peer.api<State>("/state");
  assert.equal(state.inbox.length, 1);
  assert.equal(state.inbox[0]?.read, false);
  assert.equal(state.inbox[0]?.id, notice);
  assert.equal(state.inbox[0]?.thread, thread);
  const doc = await peer.api<Snapshot>(`/files/${file}`);
  assert.equal(doc.version, 2);
  assert.equal(doc.comments.length, 1);
  assert.equal(doc.changes.length, 1);
  assert.equal(doc.comments[0]?.id, thread);
  assert.equal(doc.comments[0]?.position.text, "15%");
  assert.equal(doc.changes[0]?.requestId, job);
  assert.ok(doc.lines.some((l) => l.text.includes("充值返利为 15%")));
  assert.ok(doc.lines.some((l) => l.text.includes("邀请返利为 10%")));
  const observer = await client(data, origin, "zhou");
  assert.equal((await observer.request(`/files/${file}`)).status, 403);
  const owner = await client(data, origin, "chen");
  const card = (await owner.api<{ messages: { request?: Card }[] }>(`/rooms/${room}/messages`)).messages.at(
    -1,
  )?.request;
  assert.equal(card?.status, "done");
  assert.equal(card?.version, 2);
  assert.equal(card?.id, job);
  assert.equal(card?.thread, thread);
  const ledger = await owner.api<WorkbookSnapshot>(`/files/${sheet}`);
  const tasks = await owner.api<WorkbookSnapshot>(`/files/${baseId}`);
  assert.equal(ledger.kind, "sheet");
  assert.equal(ledger.version, 2);
  assert.equal(ledger.book.sheets[0]?.cells.E2?.input, "=C2*D2");
  assert.equal(ledger.book.sheets[0]?.cells.E2?.number, 5440);
  assert.equal(ledger.book.sheets[0]?.cells.E3?.number, 7480);
  assert.equal(tasks.kind, "base");
  assert.equal(tasks.version, 2);
  assert.equal(tasks.book.sheets[0]?.board?.groupBy, "C");
  assert.equal(tasks.book.sheets[0]?.cells.E3?.text, "评审需求");
  assert.equal((await observer.request(`/files/${baseId}`)).status, 403);
  assert.equal((await peer.request(`/files/${sheet}/workbook`)).status, 403);
  console.log("PASS recovered formula values, board groups, stable links and private workbook access");
}
try {
  await visit(original, true, approval);
  await cp(original, restored, { recursive: true, errorOnExist: true, force: false });
  await visit(original, false, (origin) => check(original, origin));
  console.log("PASS stop, restart, login, version, notification and access");
  await visit(restored, false, (origin) => check(restored, origin));
  console.log("PASS restore into a new location retains request, anchor and access without double delivery");
} finally {
  await rm(base, { recursive: true, force: true });
}
