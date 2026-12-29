import type { schema as t } from "@agenteschat/db";
import type { ContentBlock, ModelMessage, ToolSpec } from "@agenteschat/providers";
import type { AgentContext } from "./agent-context";
import {
  compactConversation,
  compactPrompt,
  compactSteps,
  type Exchange,
  historyData,
  tokens,
  transcript,
} from "./compaction";
import { type Actor, Problem, type RequestRow, type Tool } from "./core";
import { invalid } from "./patch";
import type { AgentTurn, Usage } from "./planner";

export type Call = Extract<ContentBlock, { type: "tool_use" }>;
export type Action = { reply?: unknown; finish?: RequestRow };
export type Runtime = {
  run: t.ScRun;
  memory?: t.ScMemory;
  usage?: Usage;
};
export function runtime(item: Tool): Runtime {
  // Application-side working window, independent of how much larger the provider window is.
  // Reserve room for completion and for the next observation.
  const budget = item.kind === "official" ? 24576 : 14500;
  return { run: { turns: 0, calls: 0, compactions: 0, tokens: 0, budget } };
}
type Loop = {
  a: Actor;
  item: Tool;
  turn: AgentTurn;
  signal: AbortSignal;
  ctx: AgentContext;
  state: Runtime;
  prepare: () => Promise<{ system: string; tools: ToolSpec[]; draft: boolean }>;
  checkpoint: () => unknown;
  dispatch: (call: Call) => Promise<Action>;
  progress: (message: string) => Promise<void>;
  canAnswer: (text: string) => boolean;
  finish: (text: string) => Promise<RequestRow>;
};
function useTokens(prev: Usage | undefined, delta: Usage | undefined) {
  if (!delta) return prev;
  return {
    model: delta.model,
    input: (prev?.input ?? 0) + delta.input,
    output: (prev?.output ?? 0) + delta.output,
    cached: (prev?.cached ?? 0) + delta.cached,
  };
}
const textOf = (blocks: ContentBlock[]) =>
  blocks
    .map((x) => (x.type === "text" ? x.text : ""))
    .join("")
    .trim();
const correction = "请核对真实工具结果。目前未写入。草稿无误请提交，否则明确说明未执行。";
function ensureActive(signal: AbortSignal) {
  if (signal.aborted) throw new Problem(503, "任务已停止或超时，本轮未写入");
}

// ReAct: every next decision is made against the real observations of the previous tool batch.
// Model output is inert. Only a registered server-side tool can produce a terminal action.
export async function agentLoop(options: Loop): Promise<RequestRow> {
  const { a, item, turn, signal, ctx, state, progress, prepare, dispatch, finish } = options;
  const { run } = state;
  let conversation = ctx.conversation;
  state.memory = ctx.memory;
  let exchanges: Exchange[] = [];
  let summary: string | undefined;
  let measured = 0;
  let corrected = false;
  let overflowRetry = false;
  const errors = new Map<string, number>();

  async function invoke(system: string, messages: ModelMessage[], tools: ToolSpec[]) {
    ensureActive(signal);
    const result = await turn(a, item, { system, messages, tools, signal });
    ensureActive(signal);
    state.usage = useTokens(state.usage, result.usage);
    return result;
  }
  async function summarize(material: string) {
    await progress("正在压缩较早的上下文");
    const result = await invoke(compactPrompt, [{ role: "user", content: material }], []);
    const text = textOf(result.content);
    if (!text || result.content.some((b) => b.type === "tool_use"))
      throw new Problem(400, "无法生成有效的上下文摘要，已停止且未写入", "nothing");
    run.compactions++;
    return text.slice(0, 2800);
  }
  async function compactHistory(force = false) {
    const { memory, conversation: kept } = await compactConversation(conversation, state.memory, summarize, force);
    if (memory !== state.memory) {
      state.memory = memory;
      conversation = kept;
      await progress("已压缩早期对话 · 保留最近消息");
      return true;
    }
    return false;
  }
  async function compress(force: boolean) {
    if (exchanges.length) {
      const compacted = await compactSteps(exchanges, summary, force ? 0 : Math.floor(run.budget * 0.28), summarize);
      summary = compacted.summary;
      exchanges = compacted.exchanges;
      measured = 0;
      await progress("已压缩工具结果 · 保留任务和草稿");
    } else if (!(await compactHistory(true))) {
      throw new Problem(413, "单次输入超过可用上下文，未写入。请缩短消息或引用的内容", "nothing");
    }
  }
  function project(): ModelMessage[] {
    const data = {
      ...ctx.context,
      earlierConversation: state.memory?.summary,
      conversation: historyData(conversation),
      taskProgress: summary,
      checkpoint: summary ? options.checkpoint() : undefined,
    };
    return [{ role: "user", content: JSON.stringify(data) }, ...transcript(exchanges)];
  }
  await compactHistory();
  while (run.turns < 20) {
    ensureActive(signal);
    const { system, tools, draft } = await prepare();
    const messages = project();
    const estimated = tokens({ system, tools, messages });
    run.tokens = Math.max(measured, estimated);
    if (run.compactions > 10) throw new Problem(413, "任务超出本轮上下文预算，已停止且未写入", "nothing");
    const nearLimit = run.tokens > run.budget || (item.kind !== "official" && JSON.stringify(messages).length > 52000);
    if (nearLimit && (exchanges.length || conversation.length)) {
      await compress(false);
      continue;
    }
    let result: Awaited<ReturnType<AgentTurn>>;
    try {
      result = await invoke(system, messages, tools);
      run.turns++;
      overflowRetry = false;
    } catch (err) {
      // One recovery attempt, never replay a tool or a committed write.
      if (!(err instanceof Problem) || err.code !== "overflow" || overflowRetry) throw err;
      overflowRetry = true;
      await compress(true);
      continue;
    }
    const actions = result.content.filter((x): x is Call => x.type === "tool_use");
    const answer = textOf(result.content);
    const response: ModelMessage = { role: "assistant", content: result.content.length ? result.content : "…" };
    if (!actions.length) {
      if (answer && options.canAnswer(answer)) return finish(answer);
      if (corrected) {
        await progress("本轮未获得有效的执行回执");
        break;
      }
      corrected = true;
      await progress(draft ? "草稿未提交，正在重新核对" : "正在核对执行结果");
      const retry = draft
        ? "服务器状态：仅有未提交草稿，你刚才的文字没有执行操作。请立即从工具列表中调用 submit_changes 完成核对提交。若有问题，调用工具修正或 ask_user 澄清，不能回复普通文字。"
        : correction;
      exchanges.push({ response, observations: { role: "user", content: retry } });
      continue;
    }
    corrected = false;
    const ids = new Set<string>();
    const results: ContentBlock[] = [];
    for (const action of actions) {
      ensureActive(signal);
      if (!action.id || ids.has(action.id))
        throw new Problem(400, "模型返回的工具调用编号重复或缺失，本轮未写入", "nothing");
      ids.add(action.id);
      if (++run.calls > 36) throw new Problem(400, "本轮调用次数已达到上限，没有写入，请缩小任务范围", "nothing");
      try {
        if (!tools.some((s) => s.name === action.name)) invalid("当前不能调用该工具，提交前需要核对草稿");
        run.tools ??= [];
        run.tools.push(action.name);
        if (
          actions.length > 1 &&
          !["search_documents", "read_document", "find_in_document", "read_sheet"].includes(action.name)
        )
          invalid("请先查看上一步结果，再单独调用该工具");
        const outcome = await dispatch(action);
        if (outcome.finish) return outcome.finish;
        results.push({ type: "tool_result", toolUseId: action.id, content: JSON.stringify(outcome.reply) });
      } catch (e) {
        if (!(e instanceof Problem) || e.code !== "tool") throw e;
        const reason = `${action.name}:${e.message}`;
        const repeats = (errors.get(reason) ?? 0) + 1;
        errors.set(reason, repeats);
        if (repeats >= 3)
          throw new Problem(400, `工具连续三次遇到相同问题，已停止重试，未写入。${e.message}`, "nothing");
        await progress("工具校验未通过，正在修正");
        results.push({ type: "tool_result", toolUseId: action.id, isError: true, content: e.message });
      }
    }
    const observations: ModelMessage = { role: "user", content: results };
    exchanges.push({ response, observations });
    measured = result.usage ? result.usage.input + result.usage.output + tokens(observations) : 0;
  }
  throw new Problem(400, "本轮未能完成核对，没有写入。请缩小范围或补充目标后重试。", "nothing");
}
