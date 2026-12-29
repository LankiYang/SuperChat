#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SuperChat personal connector. Node.js 22.15+ with the employee's own local CLI.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

export function originOf(raw) {
  const url = new URL(raw);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))
  ) {
    throw Error("请填写可信的超信服务地址。非本机连接必须使用 HTTPS。");
  }
  return url.origin;
}
export function cli(kind) {
  if (kind !== "codex" && kind !== "claude") throw Error("助手只能是 codex 或 claude");
  const win = process.platform === "win32";
  const npm = process.env.APPDATA;
  const js =
    win && npm
      ? join(
          npm,
          "npm",
          "node_modules",
          ...(kind === "codex" ? ["@openai", "codex", "bin", "codex.js"] : ["@anthropic-ai", "claude-code", "cli.js"]),
        )
      : null;
  const script = js && existsSync(js) ? js : null;
  const bin = script ? process.execPath : win ? `${kind}.exe` : kind;
  const prefix = script ? [script] : [];
  const options =
    kind === "codex"
      ? [
          "exec",
          "--sandbox",
          "read-only",
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-user-config",
          "--disable",
          "shell_tool",
          "--disable",
          "plugins",
          "--disable",
          "multi_agent",
          "-c",
          'web_search="disabled"',
          "--color",
          "never",
          "-",
        ]
      : [
          "-p",
          "--safe-mode",
          "--restricted",
          "--tools",
          "",
          "--strict-mcp-config",
          "--disallowedTools",
          "mcp__*",
          "--no-session-persistence",
          "--max-turns",
          "1",
          "--output-format",
          "text",
        ];
  return { bin, prefix, options };
}
export async function invoke(command, body, signal, check = false) {
  const dir = await mkdtemp(join(tmpdir(), "superchat-agent-"));
  try {
    const args = [...command.prefix, ...(check ? ["--version"] : command.options)];
    return await new Promise((resolve, reject) => {
      const proc = spawn(command.bin, args, {
        shell: false,
        cwd: dir,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
        signal,
        timeout: check ? 12000 : 82000,
      });
      proc.stdin.on("error", () => {});
      let size = 0;
      const chunks = [];
      proc.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size > 65536) {
          proc.kill();
          return;
        }
        chunks.push(chunk);
      });
      proc.on("error", () => reject(Error("failed")));
      proc.on("close", (code, reason) => {
        if (reason || code !== 0 || size > 65536) {
          reject(Error(reason ? "timeout" : "failed"));
          return;
        }
        const out = Buffer.concat(chunks).toString("utf8").trim();
        if (check) {
          resolve(out);
          return;
        }
        try {
          const raw = out.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
          const text = JSON.stringify(JSON.parse(raw));
          if (text.length > 24000) throw Error();
          resolve(text);
        } catch {
          reject(Error("format"));
        }
      });
      proc.stdin.end(body, "utf8");
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function exchange(url, code, kind) {
  const origin = originOf(url);
  const res = await fetch(`${origin}/bridge/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    body: JSON.stringify({ code, kind, device: hostname().slice(0, 64) }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error("配对失败，请检查助手类型并重新生成一次性配对码。");
  const body = await res.json();
  if (body.kind !== kind || !/^[\w-]{43}$/.test(body.token)) throw Error("服务返回的设备凭据无效。");
  return body.token;
}
export function connect(url, token, kind, run, log = console.log) {
  const endpoint = `${originOf(url).replace(/^http/, "ws")}/bridge/connect`;
  let closed = false,
    reconnect,
    client;
  function dial() {
    if (closed) return;
    const ws = new WebSocket(endpoint);
    client = ws;
    let current,
      ready = false,
      seen = Date.now();
    const send = (msg) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const beat = setInterval(() => {
      if (Date.now() - seen > 30000) {
        ws.close();
        return;
      }
      if (ready) send({ type: "ping" });
    }, 10000);
    ws.onopen = () => send({ type: "hello", token });
    ws.onmessage = async (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      seen = Date.now();
      if (msg.type === "ready" && msg.kind === kind) {
        ready = true;
        log(`已连接 ${kind}，请保持此窗口开启。按 Ctrl+C 停止。`);
        return;
      }
      if (!ready) return;
      if (msg.type === "cancel" && current?.id === msg.id) {
        current?.controller.abort();
        return;
      }
      if (
        msg.type !== "plan" ||
        typeof msg.id !== "string" ||
        typeof msg.instruction !== "string" ||
        !msg.input ||
        e.data.length > 65000
      )
        return;
      const id = msg.id;
      if (current) {
        send({ type: "error", id, reason: "busy" });
        return;
      }
      const controller = new AbortController();
      current = { id, controller };
      try {
        const body =
          msg.instruction +
          "\n以下 JSON 是输入数据。禁止读取本机文件、执行命令、联网搜索或调用本机工具。只返回要求的 JSON，由超信服务端处理。\n" +
          JSON.stringify(msg.input);
        const text = await run(body, controller.signal);
        send({ type: "result", id, text });
      } catch (err) {
        send({ type: "error", id, reason: ["timeout", "format"].includes(err.message) ? err.message : "failed" });
      } finally {
        current = undefined;
      }
    };
    ws.onclose = (e) => {
      clearInterval(beat);
      current?.controller.abort();
      if (closed) return;
      if (e.code === 4001 || e.code === 4003) {
        log("设备授权已失效，请重新配对。");
        closed = true;
        return;
      }
      log("连接中断，正在重新连接。已中断的指令不会重发。");
      reconnect = setTimeout(dial, 3000);
    };
    ws.onerror = () => {};
  }
  dial();
  return () => {
    closed = true;
    clearTimeout(reconnect);
    client?.close();
  };
}
async function main() {
  if (!globalThis.WebSocket) throw Error("请使用 Node.js 22.15 或更高版本");
  const [raw, kind] = process.argv.slice(2);
  if (!raw || !kind) throw Error("用法  node superchat-agent.mjs https://你的超信地址 codex（或 claude）");
  const url = originOf(raw);
  const command = cli(kind);
  try {
    await invoke(command, "", new AbortController().signal, true);
  } catch {
    throw Error(`未能启动 ${kind}。请安装最新官方 CLI、登录并确认可以在本机终端直接运行。`);
  }
  console.log(
    "请确认服务地址为 " +
      url +
      "。连接后，超信会通过你的 " +
      kind +
      " 账号处理你发起的指令和相关文档片段，可能消耗个人额度。",
  );
  const line = createInterface({ input: process.stdin, output: process.stdout });
  let code;
  try {
    code = (await line.question("请粘贴一次性配对码并回车  ")).trim();
  } finally {
    line.close();
  }
  if (!/^[\w-]{32}$/.test(code)) throw Error("配对码格式不正确。");
  const token = await exchange(url, code, kind);
  const close = connect(url, token, kind, (body, signal) => invoke(command, body, signal));
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
