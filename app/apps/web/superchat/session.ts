import { useSyncExternalStore } from "react";
import { address, documentRoute } from "./doc-links";
import type {
  AgentCursor,
  Decision,
  Doc,
  Draft,
  Me,
  Message,
  Modal,
  Notice,
  Page,
  Palette,
  Peer,
  Room,
  Section,
  State,
  Task,
  Theme,
  Tool,
} from "./types";
import { palettes } from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}
export async function api<T = unknown>(path: string, data?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: data === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: data === undefined ? {} : { "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(path === "/admin/model" ? 38000 : 18000),
    });
  } catch {
    throw new ApiError("暂时连不上服务器，请检查网络后重试", 0);
  }
  const payload = await response.json().catch(() => ({ error: "服务响应异常，请稍后重试" }));
  if (!response.ok) throw new ApiError(payload.error || "请求失败，请重试", response.status, payload.code);
  return payload as T;
}
type View = {
  stage: "loading" | "guest" | "password" | "ready" | "error";
  me?: Me;
  state?: State;
  online: boolean;
  error?: string;
  toast?: string;
  section: Section;
  room?: string;
  messages: Message[];
  more: boolean;
  loading: boolean;
  roomError?: string;
  list: boolean;
  fileId?: string;
  file?: Doc;
  thread?: string;
  block?: string;
  preview?: string;
  full: boolean;
  fileError?: string;
  showResolved: boolean;
  modal?: Modal;
  busy: boolean;
  theme: Theme;
  color: Palette;
  peers: Peer[];
  agentCursor?: AgentCursor;
  target?: { id: string };
  drafts: Record<string, Draft>;
  attention: number;
};
function local(key: string) {
  try {
    return localStorage.getItem(`sc.${key}`);
  } catch {
    return null;
  }
}
function firstView(): View {
  const color = local("palette");
  return {
    stage: "loading",
    online: false,
    section: "chat",
    list: false,
    messages: [],
    more: false,
    loading: false,
    full: false,
    showResolved: false,
    busy: false,
    theme: local("theme") === "dark" ? "dark" : "light",
    color: palettes.find((key) => key === color) ?? "leaf",
    peers: [],
    drafts: {},
    attention: 0,
  };
}
export const errText = (err: unknown) => (err instanceof ApiError ? err.message : "操作未完成，请稍后重试");
export const narrow = () => matchMedia("(max-width: 860px)").matches;
export const phone = () => matchMedia("(max-width: 700px)").matches;
class Session {
  v = firstView();
  on = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.on.add(fn);
    return () => this.on.delete(fn);
  };
  snapshot = () => this.v;
  set(next: Partial<View>) {
    this.v = { ...this.v, ...next };
    for (const render of this.on) render();
  }
  private ws?: WebSocket;
  private retry?: number;
  private timer?: number;
  private messageTimer?: number;
  private toastTimer?: number;
  private beat?: number;
  private cursorTimer?: number;
  private sentPreview?: string;
  private generation = 0;
  private sequence = 0;
  private chatSeq = 0;
  private fileSeq = 0;
  private dirtyState = false;
  private updating = false;
  private dirtyRoom = false;
  private dirtyFile = false;
  private seen = "";
  private autoPreview?: string;
  private mounted = false;
  private recentCursor = 0;
  writer?: {
    readonly dirty: boolean;
    flush: () => Promise<boolean>;
    selectedText: () => string | undefined;
    clearSelection: () => void;
  };

  // Save visible text before navigating or asking an assistant to read it.
  afterWriting = (work: () => void) => {
    const writer = this.writer;
    if (!writer?.dirty) {
      work();
      return;
    }
    void writer.flush().then((ok) => {
      if (writer !== this.writer) return;
      if (ok && !writer.dirty) work();
      else this.note("正文尚未保存，请先处理文档中的提示");
    });
  };

  get data() {
    if (!this.v.state) throw new Error("请先登录超信");
    return this.v.state;
  }
  get current() {
    return this.data.rooms.find((r) => r.id === this.v.room);
  }
  get draft(): Draft {
    return this.v.drafts[this.v.room ?? ""] ?? { text: "" };
  }
  person = (who?: string) => this.v.state?.people.find((p) => p.id === who);
  name = (who?: string) => this.person(who)?.name ?? "已停用的同事";
  tool = (id?: string) => this.v.state?.tools.find((t) => t.id === id);
  job = (id?: string) => this.v.messages.find((m) => m.request?.id === id)?.request;
  modal = (modal?: Modal) => {
    const show = () => this.set({ modal, error: undefined, toast: undefined });
    if (modal && ["comment", "askFile", "write", "history", "share", "links"].includes(modal.type))
      this.afterWriting(show);
    else show();
  };
  note = (toast: string) => {
    clearTimeout(this.toastTimer);
    this.set({ toast });
    this.toastTimer = window.setTimeout(() => this.set({ toast: undefined }), 3800);
  };
  palette = (theme: Theme, color: Palette) => {
    this.set({ theme, color });
    try {
      localStorage.setItem("sc.theme", theme);
      localStorage.setItem("sc.palette", color);
    } catch {
      /* optional preference */
    }
  };
  async action<T>(work: () => Promise<T>, options: { close?: boolean; success?: string } = {}) {
    if (this.v.busy) return;
    const stamp = this.generation;
    this.set({ busy: true, error: undefined });
    try {
      const result = await work();
      if (stamp !== this.generation) return;
      if (options.close) this.modal();
      if (options.success) this.note(options.success);
      return result;
    } catch (err) {
      if (stamp !== this.generation) return;
      if (this.lost(err)) return;
      if (this.v.modal || this.v.stage !== "ready") this.set({ error: errText(err) });
      else this.note(errText(err));
    } finally {
      if (stamp === this.generation) this.set({ busy: false });
    }
  }
  private lost(err: unknown) {
    if (err instanceof ApiError && err.status === 401 && this.v.stage !== "guest") {
      this.reset(this.v.stage === "ready" ? "登录已失效，请重新登录" : undefined);
      return true;
    }
    return false;
  }
  reset(error?: string) {
    this.writer = undefined;
    this.generation++;
    this.sequence++;
    this.fileSeq++;
    this.chatSeq++;
    this.seen = "";
    this.sentPreview = undefined;
    this.autoPreview = undefined;
    this.stop();
    this.v = { ...firstView(), stage: "guest", error };
    for (const fn of this.on) fn();
  }
  private stop() {
    clearTimeout(this.cursorTimer);
    clearTimeout(this.retry);
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.messageTimer);
    clearInterval(this.beat);
    clearTimeout(this.toastTimer);
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
  }
  private startSocket() {
    if (this.ws || this.v.stage !== "ready") return;
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/live`);
    this.ws = socket;
    let alive = Date.now();
    socket.onopen = () => {
      clearInterval(this.beat);
      this.beat = window.setInterval(() => {
        if (Date.now() - alive > 45000) {
          socket.close();
          return;
        }
        if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ping"}');
      }, 15000);
    };
    socket.onmessage = (e) => {
      if (socket !== this.ws) return;
      alive = Date.now();
      const s = JSON.parse(e.data);
      if (s.type === "ready") {
        this.set({ online: true });
        this.cursor();
        this.schedule(true, true);
      } else if (s.type === "presence" && this.v.fileId === s.file) {
        this.set({ peers: s.people.filter((p: Peer) => p.id !== this.v.me?.userId) });
      } else if (s.type === "invalidate") {
        if (s.cursor && s.file === this.v.fileId && this.v.file) {
          clearTimeout(this.cursorTimer);
          this.set({ agentCursor: s.cursor });
          this.cursorTimer = window.setTimeout(() => this.set({ agentCursor: undefined }), 3200);
        }
        this.schedule(
          s.room === this.v.room || s.scope === "file" || s.scope === "tools",
          !!this.v.fileId && s.file === this.v.fileId,
        );
      }
    };
    socket.onclose = (e) => {
      if (socket !== this.ws) return;
      this.ws = undefined;
      clearInterval(this.beat);
      if (e.code === 4003) {
        this.reset("登录已失效，请重新登录");
        return;
      }
      this.set({ online: false, peers: [], agentCursor: undefined });
      this.retry = window.setTimeout(() => {
        void this.refresh();
        this.startSocket();
      }, 2400);
    };
  }
  cursor(block?: string, offset?: number) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    if (block && Date.now() - this.recentCursor < 90) return;
    this.recentCursor = Date.now();
    this.ws.send(JSON.stringify({ type: "presence", file: this.v.file ? this.v.fileId : null, block, offset }));
  }
  mount() {
    if (this.mounted) return;
    this.mounted = true;
    window.addEventListener("popstate", () => {
      if (this.v.stage !== "ready") return;
      const id = documentRoute();
      const open = () => {
        if (id) this.visit(id);
        else if (this.v.fileId) this.clearFile();
      };
      const writer = this.writer;
      if (!writer?.dirty) {
        open();
        return;
      }
      void writer.flush().then((ok) => {
        if (writer !== this.writer) return;
        if (ok && !writer.dirty) open();
        else {
          address(this.v.fileId, true);
          this.note("正文尚未保存，已留在当前文档");
        }
      });
    });
    void this.refresh();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        this.schedule(true, true);
        this.startSocket();
      }
    });
    window.addEventListener("offline", () => {
      if (this.v.stage !== "ready") return;
      this.stop();
      this.set({ online: false, peers: [], agentCursor: undefined, toast: undefined, target: undefined });
    });
    window.addEventListener("online", () => {
      this.schedule(true, true);
      this.startSocket();
    });
    window.addEventListener("pagehide", () => this.ws?.close());
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) {
        this.schedule(true, true);
        this.startSocket();
      }
    });
    window.setInterval(() => {
      if (this.v.stage === "ready" && !document.hidden) this.schedule(true, true);
    }, 45000);
  }
  schedule(room = false, file = false) {
    if (this.v.stage !== "ready") return;
    this.dirtyState = true;
    this.dirtyRoom ||= room;
    this.dirtyFile ||= file;
    if (this.timer || this.updating) return;
    this.timer = window.setTimeout(async () => {
      this.timer = undefined;
      const refresh = this.dirtyState,
        r = this.dirtyRoom,
        f = this.dirtyFile;
      this.dirtyState = this.dirtyRoom = this.dirtyFile = false;
      this.updating = true;
      try {
        await Promise.all([
          refresh && this.refresh(),
          r && this.v.room && this.messages(),
          f && this.v.fileId && this.document(),
        ]);
      } finally {
        this.updating = false;
        if (this.dirtyState) this.schedule();
      }
    }, 85);
  }
  private visit(id: string) {
    this.autoPreview = undefined;
    this.set({ section: "docs", list: false, modal: undefined });
    if (!this.v.state?.files.some((f) => f.id === id)) {
      this.fileSeq++;
      this.set({
        file: undefined,
        fileId: id,
        fileError: "无法访问此文档，请联系文档所有者确认权限",
        full: true,
        peers: [],
        agentCursor: undefined,
      });
      return;
    }
    this.openFile(id, { full: true });
  }
  async refresh() {
    const seq = ++this.sequence;
    try {
      const data = await api<State>("/state");
      if (seq !== this.sequence) return;
      if (data.me.mustChange) {
        this.set({ stage: "password", me: data.me, state: undefined });
        return;
      }
      if (this.v.me && data.me.userId !== this.v.me.userId) {
        this.reset("账号已切换，请重新登录");
        return;
      }
      const fresh = this.v.stage !== "ready";
      const vanished = !!this.v.room && !data.rooms.some((r) => r.id === this.v.room);
      this.set({ stage: "ready", state: data, me: data.me });
      if (this.v.fileId && !this.v.fileError && !data.files.some((f) => f.id === this.v.fileId)) {
        this.clearFile();
        this.modal();
        this.note("文档权限已变更，无法继续访问");
      }
      const link = fresh ? documentRoute() : undefined;
      if (link) this.visit(link);
      if (fresh || vanished || (!this.v.room && data.rooms.length)) {
        this.startSocket();
        const room = data.rooms[0];
        this.set({ room: room?.id, messages: [], list: !room, loading: !!room });
        if (room) {
          if (fresh && !link) this.autoPreview = room.id;
          await this.messages();
        }
      }
      if (fresh) this.startSocket();
    } catch (e) {
      if (seq !== this.sequence || this.lost(e)) return;
      if (this.v.stage !== "ready") this.set({ stage: "error", error: errText(e) });
      else if (this.v.online) this.note(errText(e));
    }
  }
  async login(login: string, password: string) {
    await this.action(async () => {
      await api("/login", { login, password });
      await this.refresh();
    });
  }
  logout = async () => {
    if (this.writer?.dirty && !(await this.writer.flush())) return;
    await this.action(async () => {
      await api("/logout", {});
      this.reset();
    });
  };
  async messages() {
    const id = this.v.room;
    if (!id) return;
    const seq = ++this.chatSeq;
    try {
      const endpoint = `/rooms/${id}/messages`;
      const stale = () => seq !== this.chatSeq || id !== this.v.room;
      let page = await api<Page>(`${endpoint}?limit=100`);
      if (stale()) return;
      const previous = this.v.messages.at(-1)?.id;
      // A missed page is possible after a network interruption. Fetch back
      // until we overlap the previous feed. Very long gaps keep pagination.
      while (
        previous &&
        page.more &&
        page.messages[0] &&
        page.messages[0].id > previous &&
        page.messages.length < 1000
      ) {
        const chunk = await api<Page>(`${endpoint}?limit=100&before=${page.messages[0].id}`);
        if (stale()) return;
        page = { messages: [...chunk.messages, ...page.messages], more: chunk.more };
        if (!chunk.messages.length) break;
      }
      const first = page.messages[0]?.id;
      const old = this.v.messages;
      const index = old.findIndex((m) => m.id === first);
      const prefix = index > 0 ? old.slice(0, index) : [];
      // Attachments and assistant cards in previously loaded pages can lose
      // permissions or change status. Keep ordinary text local.
      const mutable = prefix.filter((m) => m.file || m.request);
      const updates = new Map<string, Message>();
      for (let i = 0; i < mutable.length; i += 100) {
        const ids = mutable.slice(i, i + 100).map((m) => m.id);
        const chunk = await api<Page>(`${endpoint}?ids=${ids.join(",")}`);
        if (stale()) return;
        for (const message of chunk.messages) updates.set(message.id, message);
      }
      const retained = prefix.flatMap((m) => (m.file || m.request ? (updates.get(m.id) ?? []) : m));
      const messages = [...retained, ...page.messages];
      const more = index > 0 ? this.v.more : page.more;
      this.set({ messages, more, loading: false, roomError: undefined });
      const last = messages.at(-1);
      const firstVisit = this.autoPreview === id;
      this.autoPreview = undefined;
      if (
        firstVisit &&
        this.v.section === "chat" &&
        !this.v.fileId &&
        !narrow() &&
        last?.request?.fileId &&
        !last.request.plan?.answer &&
        last.request.mine
      ) {
        this.openFile(last.request.fileId, {
          preview: last.request.status === "pending" ? last.request.id : undefined,
          thread: last.request.thread,
        });
      }
      if (this.sentPreview) {
        const sent = this.job(this.sentPreview);
        if (
          sent?.status !== "planning" &&
          sent?.status !== "running" &&
          sent?.status !== "writing" &&
          sent?.status !== "notifying"
        ) {
          this.sentPreview = undefined;
          if (
            sent?.mine &&
            sent.fileId &&
            !sent.plan?.answer &&
            (sent.status === "pending" || sent.status === "done") &&
            this.v.section === "chat" &&
            !this.v.modal &&
            !narrow() &&
            (!this.v.fileId ||
              (this.v.fileId === sent.fileId && !this.v.preview && (sent.status === "pending" || !!sent.plan?.grid)))
          ) {
            this.openFile(sent.fileId, {
              preview: sent.status === "pending" ? sent.id : undefined,
              thread: sent.thread,
              block: sent.plan?.block,
            });
          }
        }
      }
      if (!this.v.list && this.v.section === "chat" && !document.hidden) void this.read();
    } catch (err) {
      if (seq !== this.chatSeq || this.lost(err)) return;
      this.set({ loading: false, roomError: errText(err) });
    }
  }
  async read() {
    const r = this.current,
      last = this.v.messages.at(-1);
    if (!r || !last || this.seen === last.id || !r.unread || (this.v.file && narrow())) return;
    this.seen = last.id;
    try {
      await api(`/rooms/${r.id}/read`, { messageId: last.id });
      this.schedule();
    } catch {
      this.seen = "";
    }
  }
  async earlier() {
    const room = this.v.room,
      before = this.v.messages[0]?.id;
    if (!before || !room || !this.v.more) return;
    const page = await api<Page>(`/rooms/${room}/messages?before=${before}&limit=100`);
    if (room !== this.v.room || this.v.messages[0]?.id !== before) return;
    this.set({ messages: [...page.messages, ...this.v.messages], more: page.more });
  }
  async jump(id: string) {
    const room = this.v.room;
    while (this.v.more && !this.v.messages.some((m) => m.id === id) && this.v.room === room) await this.earlier();
    if (this.v.room !== room) return;
    if (!this.v.messages.some((m) => m.id === id)) {
      this.note("原消息不可用");
      return;
    }
    this.set({ target: { id } });
    clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => this.set({ target: undefined }), 2200);
  }
  section = (section: Section) => {
    this.afterWriting(() => {
      this.clearFile();
      this.set({ section, list: section === "chat" && phone(), modal: undefined });
      if (section === "chat" && !phone()) void this.read();
    });
  };
  async openRoom(room: string, target?: string) {
    if (this.writer?.dirty && !(await this.writer.flush())) return;
    this.autoPreview = undefined;
    this.sentPreview = undefined;
    this.clearFile();
    this.set({
      section: "chat",
      room,
      loading: true,
      roomError: undefined,
      messages: [],
      list: false,
      modal: undefined,
      target: undefined,
    });
    await this.messages();
    if (target) await this.jump(target);
  }
  async createRoom(data: { assistantId: string } | { members: string[]; name?: string }) {
    const generation = this.generation;
    const { id, room } = await api<{ id: string; room?: Room }>("/rooms", data);
    if (generation !== this.generation || this.v.stage !== "ready") return;
    if (!room) {
      await this.refresh();
      if (generation === this.generation && this.v.state?.rooms.some((r) => r.id === id)) await this.openRoom(id);
      return;
    }
    // A workspace read sent before the new room committed must not undo the navigation.
    this.sequence++;
    const rooms = [room, ...this.data.rooms.filter((r) => r.id !== room.id)];
    this.set({ state: { ...this.data, rooms } });
    this.schedule();
    await this.openRoom(room.id);
  }
  async document() {
    const id = this.v.fileId;
    if (!id) return;
    const seq = ++this.fileSeq;
    try {
      const doc = await api<Doc>(`/files/${id}`);
      if (this.fileSeq !== seq || id !== this.v.fileId) return;
      const fresh = this.v.file?.id !== id;
      // A just-created file may not have reached the workspace list yet.
      // Only navigate after this particular document has passed authorization.
      if (fresh && this.v.section === "docs" && !this.v.preview) {
        if (doc.kind === "document") address(id);
        else address();
      }
      this.set({ file: doc, fileError: undefined });
      if (fresh) this.cursor();
    } catch (e) {
      if (this.fileSeq !== seq || this.lost(e)) return;
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        this.clearFile();
        this.modal();
        this.note(errText(e));
        return;
      }
      if (this.v.file && this.writer) this.note(errText(e));
      else this.set({ fileError: errText(e) });
    }
  }
  openFile = (id: string, options: { thread?: string; preview?: string; block?: string; full?: boolean } = {}) => {
    if (this.writer?.dirty) {
      this.afterWriting(() => this.openFile(id, options));
      return;
    }
    if (this.v.section !== "docs" && documentRoute()) address();
    const same = id === this.v.file?.id;
    this.set({
      fileId: id,
      file: same ? this.v.file : undefined,
      thread: options.thread,
      block: options.block,
      preview: options.preview,
      showResolved: !!options.thread,
      modal: undefined,
      peers: same ? this.v.peers : [],
      agentCursor: same ? this.v.agentCursor : undefined,
      fileError: undefined,
      full: options.full ?? this.v.section !== "chat",
      attention: this.v.attention + 1,
    });
    void this.document();
  };
  closeFile = () => this.afterWriting(() => this.clearFile());
  private clearFile() {
    address();
    this.writer = undefined;
    this.fileSeq++;
    this.sentPreview = undefined;
    this.set({
      fileId: undefined,
      file: undefined,
      thread: undefined,
      preview: undefined,
      block: undefined,
      peers: [],
      agentCursor: undefined,
      full: false,
      fileError: undefined,
    });
    this.cursor();
  }
  async edit(data: unknown, stay = false) {
    if (this.writer?.dirty && !(await this.writer.flush())) return;
    const id = this.v.fileId;
    if (!id) return;
    const result = await api<{ block: string }>(`/files/${id}/edit`, data);
    this.schedule(true);
    await this.document();
    if (!stay && this.v.fileId === id) this.set({ block: result.block, attention: this.v.attention + 1 });
  }
  async postComment(data: unknown, thread?: string) {
    const file = this.v.fileId;
    if (!file) return;
    const result = await api<{ id: string }>(`/files/${file}/comments`, data);
    if (!thread && this.v.fileId === file) this.writer?.clearSelection();
    await this.document();
    if (this.v.fileId === file) this.set({ thread: thread ?? result.id, attention: this.v.attention + 1 });
  }
  async notice(item: Notice) {
    if (item.kind === "denied") {
      this.note("你已无权查看这条提醒的原文");
    } else if (item.room) await this.openRoom(item.room, item.messageId);
    else if (item.file) this.openFile(item.file, { thread: item.thread, full: false });
    if (!item.read) {
      await api(`/notifications/${item.id}/read`, {});
      this.schedule();
    }
  }
  draftChange = (patch: Partial<Draft>) => {
    if (this.v.room)
      this.set({ drafts: { ...this.v.drafts, [this.v.room]: { ...this.draft, clientId: undefined, ...patch } } });
  };
  async send() {
    if (this.writer?.dirty && !(await this.writer.flush())) return;
    const room = this.v.room,
      draft = this.draft,
      text = draft.text.trim();
    if (!room || !text || this.v.busy) return;
    const clientId = draft.clientId ?? crypto.randomUUID();
    this.draftChange({ clientId });
    const input = {
      channelId: room,
      text,
      clientId,
      quoteId: draft.quote?.id,
      fileId: draft.fileId,
      contextFileId: this.v.file?.id,
      assistantId: draft.assistantId,
    };
    await this.action(async () => {
      const sent = await api<{ requestId?: string }>("/messages", input);
      if (this.v.room === room) this.sentPreview = sent.requestId;
      if (this.v.drafts[room]?.clientId === clientId) this.set({ drafts: { ...this.v.drafts, [room]: { text: "" } } });
      if (this.v.room === room) {
        await this.messages();
        this.schedule();
      }
    });
  }
  async askFile(fileId: string, assistantId: string, text: string, clientId: string, selection?: string) {
    if (this.writer?.dirty && !(await this.writer.flush())) return;
    const stamp = this.generation;
    const { id } = await api<{ id: string }>("/rooms", { assistantId });
    if (stamp !== this.generation || this.v.fileId !== fileId) return;
    const sent = await api<{ requestId?: string }>("/messages", {
      channelId: id,
      fileId,
      text,
      assistantId,
      clientId,
      selection,
    });
    if (stamp !== this.generation) return;
    await this.refresh();
    if (stamp !== this.generation || this.v.fileId !== fileId) return;
    await this.openRoom(id);
    this.sentPreview = sent.requestId;
    if (!narrow() && this.v.room === id) this.openFile(fileId);
    await this.messages();
    this.schedule();
  }
  confirmRevert(job: Task) {
    this.modal({
      type: "confirm",
      verb: "撤销这次修改",
      message: job.plan?.grid
        ? "整份表格将恢复到本次修改前。版本记录、评论和通知会保留。"
        : "整批正文将恢复到修改前，并保留版本记录。已发出的评论和通知会保留。",
      action: async () => {
        await api(`/requests/${job.id}`, { op: "revert", revision: job.revision });
        await this.messages();
        this.schedule(true, true);
        this.note(job.plan?.grid ? "已恢复表格，版本记录已保留" : "已恢复正文，版本记录已保留");
      },
    });
  }
  request(job: Task, op: Decision, choice?: string) {
    return this.action(async () => {
      if (this.writer?.dirty && !(await this.writer.flush())) return;
      await api(`/requests/${job.id}`, { op, choice, revision: job.revision });
      if (this.v.modal?.type === "details") this.modal();
      if (op === "choose" || op === "recheck") this.sentPreview = job.id;
      if (this.v.preview === job.id && op === "approve" && job.plan?.grid)
        this.set({ block: job.plan.block, thread: undefined, attention: this.v.attention + 1 });
      else if (this.v.preview === job.id && (op === "decline" || op === "stop" || op === "approve"))
        this.set({ preview: undefined });
      await this.messages();
      if (op === "approve" && job.plan?.grid && this.v.fileId === job.fileId) await this.document();
      this.schedule(true, true);
    });
  }
  async settings(tool: Tool, patch: Partial<Tool>) {
    await api(`/tools/${tool.id}/settings`, patch);
    await this.refresh();
  }
}
export const session = new Session();
export const useView = () => useSyncExternalStore(session.subscribe, session.snapshot);
