import { noPlatformCredentials } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import { and, type Database, type Executor, eq, isNull, schema as t } from "@agenteschat/db";
import {
  caches,
  createCredential,
  createLocalKeyWrapper,
  createModelGateway,
  decryptCredential,
  deleteCredential,
  invalidateDefaults,
  type ResolveHost,
} from "@agenteschat/engine";
import { createCustomProvider, customModelId, parseCustomModel } from "@agenteschat/providers";
import { z } from "zod";
import { type Actor, actorFor, audit, Problem, requireValue, supervisor, type Tool } from "./core";
import { gatewayPlanner, modelProblem } from "./models";
import type { Propose } from "./planner";

const endpoint = { style: "openai", baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1" } as const;
const modelId = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^(?!sk-)[a-z0-9][a-z0-9_.-]*$/i, "请填写百炼模型 ID，密钥请填在 API Key 一栏");
const revision = z.string().datetime();
export const modelChange = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("connect"),
      revision,
      model: modelId,
      apiKey: z
        .string()
        .trim()
        .regex(/^sk-(?!sp-)[a-zA-Z0-9_.-]{12,320}$/, "请使用百炼北京地域的按量付费 API Key")
        .optional(),
    })
    .strict(),
  z.object({ action: z.literal("disconnect"), revision }).strict(),
]);
type Change = z.infer<typeof modelChange>;
export type ModelNetwork = { fetch?: typeof fetch; resolveHost?: ResolveHost };

// A browser cannot direct this credential to an arbitrary endpoint or a redirect.
// The SDK uses only the chat endpoint. No model discovery, background checks or implicit provider retries.
function chatProvider(send: typeof fetch) {
  const call = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (
      url !== `${endpoint.baseURL}/chat/completions` ||
      init.method?.toUpperCase() !== "POST" ||
      typeof init.body !== "string"
    )
      throw new Error("Invalid model endpoint");
    const body = JSON.parse(init.body);
    const headers = new Headers(init.headers);
    headers.delete("openai-organization");
    headers.delete("openai-project");
    // Model-private reasoning stays inside the provider protocol for the active tool loop only.
    // Key probes and background conversation summaries don't need a reasoning pass.
    if (body.model.startsWith("deepseek-v4"))
      body.enable_thinking = !!body.tools?.some((tool: { function: { name: string } }) =>
        ["draft_changes", "draft_sheet", "draft_board"].includes(tool.function.name),
      );
    return send(url, { ...init, body: JSON.stringify(body), headers, redirect: "error" });
  }) as typeof fetch;
  const { id, stream } = createCustomProvider({ fetch: call, maxRetries: 0 });
  return { id, stream };
}

async function official(db: Executor, orgId: string, lock = false) {
  const q = db
    .select({ id: t.agents.id, model: t.agents.model, key: t.agents.credentialId, stamp: t.agents.updatedAt })
    .from(t.agents)
    .innerJoin(t.scAssistants, and(eq(t.scAssistants.orgId, t.agents.orgId), eq(t.scAssistants.agentId, t.agents.id)))
    .where(and(eq(t.agents.orgId, orgId), eq(t.scAssistants.kind, "official"), isNull(t.scAssistants.owner)));
  const [row] = await (lock ? q.for("update") : q);
  return requireValue(row, "官方助手尚未初始化");
}
type Official = Awaited<ReturnType<typeof official>>;
function active(row: Official) {
  if (row.model === "auto" && !row.key) return null;
  const parsed = parseCustomModel(row.model);
  if (!parsed || parsed.credentialId !== row.key || !modelId.safeParse(parsed.model).success)
    throw new Problem(503, "官方模型配置不完整，请联系管理员");
  return parsed.model;
}
function checkRevision(row: Official, expected: string) {
  if (row.stamp.toISOString() !== expected) throw new Problem(409, "模型设置已更改，请重新打开设置后再试");
}

const probe = {
  title: "连接测试",
  instruction: "把测试状态从“草稿”改成“定稿”",
  paragraphs: ["测试状态为草稿。"],
};

export function bailian(db: Database, config: Config, net: ModelNetwork = {}) {
  const wrapper = createLocalKeyWrapper(config.AGENTES_SECRET);
  const gateway = createModelGateway({
    db,
    keyWrappers: [wrapper],
    providers: { custom: chatProvider(net.fetch ?? fetch) },
    platformCredentials: noPlatformCredentials,
  });
  const changing = new Set<string>();
  async function state(a: Actor) {
    const row = await official(db, a.orgId);
    const model = active(row);
    return {
      model,
      modelSource: model ? "bailian" : "local",
      ...(a.admin ? { modelRevision: row.stamp.toISOString() } : {}),
    };
  }

  async function select(a: Actor, tool: Tool): Promise<Propose | undefined> {
    const row = await official(db, a.orgId);
    if (tool.agentId !== row.id || tool.orgId !== a.orgId || tool.kind !== "official" || tool.owner)
      throw new Problem(403, "助手归属不匹配");
    if (!active(row)) return;
    const propose = gatewayPlanner(db, gateway, row.model, true);
    const single: Propose = async (actor, item, input, signal, record) => {
      const idea = await propose(actor, item, input, signal, record);
      checkRevision(await official(db, a.orgId), row.stamp.toISOString());
      return idea;
    };
    const turn = requireValue(propose.turn);
    single.turn = async (actor, item, req) => {
      checkRevision(await official(db, a.orgId), row.stamp.toISOString());
      const result = await turn(actor, item, req);
      checkRevision(await official(db, a.orgId), row.stamp.toISOString());
      return result;
    };
    return single;
  }

  async function verify(a: Actor, agentId: string, model: string, apiKey: string, signal: AbortSignal) {
    try {
      const response = await gateway.complete({
        orgId: a.orgId,
        agentId,
        personId: a.userId,
        kind: "summary",
        model,
        server: { endpoint, apiKey, model, prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
        system: "超信工具调用验证。只调用一次 check_connection，把测试指令要求的新状态传给 status，不输出正文。",
        tools: [
          {
            name: "check_connection",
            description: "检查结构化工具参数。仅供连接测试，不写入文档。",
            inputSchema: {
              type: "object",
              properties: { status: { type: "string", description: "替换后的状态词" } },
              required: ["status"],
              additionalProperties: false,
            },
          },
        ],
        messages: [{ role: "user", content: JSON.stringify(probe) }],
        maxTokens: 512,
        signal,
      });
      const calls = response.content.filter((block) => block.type === "tool_use");
      const probeCall = calls[0];
      if (calls.length !== 1 || probeCall?.name !== "check_connection" || probeCall.input.status !== "定稿")
        throw new Problem(400, "模型未通过工具调用测试，请使用支持 Function Calling 的模型。原有设置已保留");
      return response.usage;
    } catch (e) {
      if (signal.aborted) throw new Problem(503, "连接测试已取消或超时，原有设置已保留");
      throw modelProblem(e);
    }
  }

  async function change(a: Actor, input: Change, abort: AbortSignal) {
    supervisor(a);
    const { orgId, userId } = a;
    if (changing.has(orgId)) throw new Problem(409, "模型设置正在验证，请勿重复提交");
    changing.add(orgId);
    const signal = AbortSignal.any([abort, AbortSignal.timeout(30000)]);
    try {
      const old = await official(db, orgId);
      checkRevision(old, input.revision);
      active(old);
      if (signal.aborted) throw new Problem(503, "操作已取消，原有设置已保留");
      const key =
        input.action === "connect"
          ? (input.apiKey ?? (old.key ? (await decryptCredential(db, [wrapper], orgId, old.key))?.apiKey : undefined))
          : undefined;
      if (input.action === "connect" && !key) throw new Problem(400, "请先填写百炼 API Key");
      if (input.action === "disconnect" && !old.key) throw new Problem(409, "当前没有已连接的百炼密钥");
      // The probe receives no organization context, file contents or member data. Nothing is persisted on refusal
      // apart from the gateway's accounting for any tokens the service already generated.
      const usage = input.action === "connect" && key ? await verify(a, old.id, input.model, key, signal) : undefined;
      await db.transaction(async (tx) => {
        supervisor(await actorFor(tx, userId, orgId, true));
        const current = await official(tx, orgId, true);
        checkRevision(current, input.revision);
        let credentialId: string | null = null;
        let model = "auto";
        if (input.action === "connect" && key) {
          const credential = await createCredential(
            tx,
            wrapper,
            userId,
            orgId,
            {
              provider: "custom",
              label: "超信助手 · 阿里云百炼",
              apiKey: key,
              endpoint: { ...endpoint, models: [{ id: input.model }] },
            },
            { net: { allowPrivate: false, resolveHost: net.resolveHost } },
          );
          credentialId = credential.id;
          model = customModelId(credential.id, input.model);
        }
        if (signal.aborted) throw new Problem(503, "设置超时或已取消，原有设置已保留");
        await tx
          .update(t.agents)
          .set({ credentialId, model, updatedAt: new Date(Math.max(Date.now(), current.stamp.getTime() + 1)) })
          .where(and(eq(t.agents.orgId, orgId), eq(t.agents.id, old.id)));
        if (old.key && old.key !== credentialId) await deleteCredential(tx, userId, orgId, old.key);
        await audit(tx, a, `model.${input.action}`, "agent", old.id, {
          provider: "bailian",
          model: input.action === "connect" ? input.model : null,
        });
      });
      caches.agents.delete(`${orgId}:${old.id}`);
      invalidateDefaults(orgId);
      return {
        ...(await state(a)),
        ...(usage
          ? {
              inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
              outputTokens: usage.outputTokens,
            }
          : {}),
      };
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem(503, "无法保存模型设置，请检查服务配置或稍后重试");
    } finally {
      changing.delete(orgId);
    }
  }
  return { change, select, state };
}
