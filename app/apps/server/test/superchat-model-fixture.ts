import type { ModelNetwork } from "../src/superchat/bailian";

// Exercise the same provider, streaming decoder, gateway and encrypted database as a configured server.
// The test runner supplies this transport directly. The application has no switch to enable it.
type Step = { name: string; args: Record<string, unknown> } | { answer: string };
export type Invocation = {
  instruction: string;
  target?: string;
  recent?: string;
  open?: string;
  documents?: { document: string; title: string }[];
  round: number;
  result: string;
  available: string[];
};
export function modelFixture(decide?: (call: Invocation) => Step | undefined) {
  const calls: { auth: string; url: string; model: string; text: string; redirect?: string }[] = [];
  let fail = false,
    invalid = false;
  const network: ModelNetwork = {
    resolveHost: async () => ["8.8.8.8"],
    fetch: (async (url: string | Request | URL, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const { model, messages, tools } = JSON.parse(String(init?.body));
      const text = messages.at(-1).content as string;
      calls.push({ auth, url: String(url), model, text, redirect: init?.redirect });
      if (fail || model === "refused-model")
        return Response.json({ error: { message: `rejected ${auth}` } }, { status: 401 });
      const current = JSON.parse(messages.find((m: { role: string }) => m.role === "user").content);
      const round = messages.filter((m: { role: string }) => m.role === "tool").length;
      const call: Invocation = {
        ...current,
        round,
        result: text,
        available: tools?.map((t: { function: { name: string } }) => t.function.name) ?? [],
      };
      const choice: Step =
        current.title === "连接测试"
          ? { name: "check_connection", args: { status: invalid ? "结果错误" : "定稿" } }
          : (decide?.(call) ??
            (round === 0
              ? { name: "read_document", args: { document: current.target } }
              : round === 1
                ? {
                    name: "draft_changes",
                    args: { document: current.target, edits: [{ op: "edit", block: 1, find: "10%", text: "16%" }] },
                  }
                : { name: "submit_changes", args: { quote: "16%", note: "请确认排期" } }));
      const delta =
        "answer" in choice
          ? { content: choice.answer }
          : {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${round}`,
                  type: "function",
                  function: { name: choice.name, arguments: JSON.stringify(choice.args) },
                },
              ],
            };
      const chunks = [
        { choices: [{ index: 0, delta: { role: "assistant", ...delta } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "answer" in choice ? "stop" : "tool_calls" }] },
        {
          choices: [],
          usage: {
            prompt_tokens: 53,
            prompt_tokens_details: { cached_tokens: 12 },
            completion_tokens: 21,
            total_tokens: 74,
          },
        },
      ];
      const data = chunks.map((fragment) => `data: ${JSON.stringify({ id: "qa", model, ...fragment })}\n\n`);
      return new Response(`${data.join("")}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch,
  };
  return {
    calls,
    network,
    refuse: (v: boolean) => {
      fail = v;
    },
    invalid: (v: boolean) => {
      invalid = v;
    },
  };
}
