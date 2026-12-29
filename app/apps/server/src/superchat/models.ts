import { envPlatformCredentials } from "@agenteschat/adapters";
import type { Config } from "@agenteschat/config";
import { and, type Database, eq, schema as t } from "@agenteschat/db";
import { createModelGateway, type ModelGateway } from "@agenteschat/engine";
import {
  createModelProviders,
  MODEL_CATALOG,
  type ModelProvider,
  ProviderError,
  parseCustomModel,
} from "@agenteschat/providers";
import { Problem, requireValue } from "./core";
import { type AgentTurn, jsonProposal, type Propose, plannerPrompt } from "./planner";

// The operator explicitly selects a server model. Merely installing a CLI or exporting a key doesn't enable it.
export function officialModel(
  db: Database,
  config: Config,
  model: string,
  providers?: Record<string, ModelProvider>,
): Propose {
  const provider = Object.hasOwn(MODEL_CATALOG, model) ? MODEL_CATALOG[model]?.provider : undefined;
  if (provider !== "openai" && provider !== "anthropic")
    throw new Error("请选择底座模型目录中的 OpenAI 或 Anthropic 模型");
  const keys = {
    openai: { apiKey: config.PLATFORM_OPENAI_API_KEY },
    anthropic: { apiKey: config.PLATFORM_ANTHROPIC_API_KEY, workspaceId: config.PLATFORM_ANTHROPIC_WORKSPACE_ID },
  };
  if (!keys[provider].apiKey) throw new Error("请先设置官方助手所选模型的平台密钥");
  const gateway = createModelGateway({
    db,
    keyWrappers: [],
    providers: providers ?? createModelProviders(),
    platformCredentials: envPlatformCredentials(keys),
  });
  return gatewayPlanner(db, gateway, model);
}

// Never pass a provider's raw error, request headers or response body to a chat or log.
export function modelProblem(err: unknown) {
  if (err instanceof Problem) return err;
  if (err instanceof ProviderError) {
    if (
      err.status === 413 ||
      ((err.status === 400 || err.status === 422) &&
        /context_length_exceeded|maximum context length|context window|context.*too long|input.*(?:too long|token limit)|上下文.*(?:超出|过长)/iu.test(
          `${err.said ?? ""} ${err.message}`,
        ))
    )
      return new Problem(413, "本轮上下文超过模型限制", "overflow");
    if (err.status === 401 || err.status === 403)
      return new Problem(400, "模型服务拒绝了请求。请核对 API Key、地域和模型授权。");
    if (err.status === 400 || err.status === 404) return new Problem(400, "模型请求无效。请核对模型 ID 是否可用。");
    if (err.status === 429 || err.status === 402)
      return new Problem(503, "模型服务限流或额度不足，请稍后再试或检查额度。");
  }
  return new Problem(503, "官方模型未成功返回，已停止处理。请检查网络、额度和服务设置。");
}

export function gatewayPlanner(db: Database, gateway: ModelGateway, model: string, ownKeyOnly = false): Propose {
  const turn: AgentTurn = async (a, tool, { system, messages, tools, signal }) => {
    if (tool.kind !== "official" || tool.orgId !== a.orgId || tool.owner) throw new Problem(403, "助手归属不匹配");
    const [agent] = await db
      .select()
      .from(t.agents)
      .where(and(eq(t.agents.orgId, a.orgId), eq(t.agents.id, tool.agentId)));
    const [org] = await db
      .select({ context: t.organizations.context })
      .from(t.organizations)
      .where(eq(t.organizations.id, a.orgId));
    if (ownKeyOnly && (agent?.model !== model || !agent.credentialId))
      throw new Problem(409, "官方模型设置已更改，请重新发送");
    try {
      const result = await gateway.stream({
        ownKeyOnly,
        orgId: a.orgId,
        agentId: tool.agentId,
        agent: { ...requireValue(agent), model, ...(!ownKeyOnly ? { credentialId: null } : {}) },
        personId: a.userId,
        system: [
          org?.context === "超信企业内部协作。只依据发起人的明确指令拟定单处修改，涉及其他人的操作先核对身份。"
            ? undefined
            : org?.context,
          system,
        ]
          .filter(Boolean)
          .join("\n"),
        messages,
        tools: tools.length ? tools : undefined,
        maxTokens: tools.length ? 8192 : 1600,
        signal,
        onDelta: () => {},
      });
      const name = parseCustomModel(model)?.model;
      const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = result.usage;
      return {
        content: result.content,
        usage: {
          model: name ? `阿里云百炼 / ${name}` : model,
          input: inputTokens + cacheReadTokens + cacheWriteTokens,
          output: outputTokens,
          cached: cacheReadTokens + cacheWriteTokens,
        },
      };
    } catch (err) {
      throw modelProblem(err);
    }
  };
  const single: Propose = async (a, tool, prompt, signal, record) => {
    const result = await turn(a, tool, {
      system: plannerPrompt,
      messages: [{ role: "user", content: JSON.stringify(prompt) }],
      tools: [],
      signal,
    });
    if (result.usage) record?.(result.usage);
    return jsonProposal(result.content.map((b) => (b.type === "text" ? b.text : "")).join(""));
  };
  return Object.assign(single, { turn });
}
