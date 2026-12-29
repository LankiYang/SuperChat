import { useState } from "react";
import { api, session as s, useView } from "./session";
import { Actions, B, I, Input, Panel } from "./ui";

export function ModelSettings() {
  const { busy } = useView();
  // Pin this dialog to what the administrator saw when opening it. Another session may change the key.
  const [{ model, modelRevision: revision }] = useState(() => ({
    model: s.data.model,
    modelRevision: s.data.modelRevision,
  }));
  const [removing, confirm] = useState(false);
  const [id, setId] = useState(model ?? "deepseek-v4.1-flash-1017");
  async function change(input: { action: "connect"; apiKey?: string; model: string } | { action: "disconnect" }) {
    const confirmation = await s.action(
      async () => {
        const result = await api<{ model: string | null; inputTokens?: number; outputTokens?: number }>(
          "/admin/model",
          { ...input, revision },
        );
        await s.refresh();
        if (input.action === "disconnect") return "已断开百炼，官方助手恢复本地规则";
        else {
          const used = (result.inputTokens ?? 0) + (result.outputTokens ?? 0);
          return used ? `已接通百炼，本次验证使用 ${used} 个 Token` : "已验证并接通百炼";
        }
      },
      { close: true },
    );
    if (confirmation) s.note(confirmation);
  }

  if (removing)
    return (
      <Panel title="断开百炼连接？">
        <div className="stack">
          <p>
            超信将移除本企业保存的密钥。后续新指令使用本地规则，已生成的审批建议仍可查看。百炼账号中的 API Key
            仍然有效。
          </p>
          <div className="dialogbuttons">
            <B onClick={() => confirm(false)}>返回</B>
            <B loading={busy} className="red-action" onClick={() => change({ action: "disconnect" })}>
              确认断开
            </B>
          </div>
        </div>
      </Panel>
    );
  return (
    <Panel title={model ? "管理 API Key" : "接入 API Key"} hint="配置企业官方助手">
      <form
        className="stack model-settings"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem("apiKey");
          if (!(field instanceof HTMLInputElement) || busy) return;
          const apiKey = field.value.trim();
          field.value = "";
          void change({ action: "connect", model: id.trim(), ...(apiKey ? { apiKey } : {}) });
        }}
      >
        <div className="toolbar model-banner">
          <I name="sparkle" size={20} />
          <span className="item-copy">
            <b>阿里云百炼</b>
            <small>北京地域 · 按量付费</small>
          </span>
          <span className={model ? "statetag success" : "statetag"}>{model ? "已连接" : "未连接"}</span>
        </div>
        <label htmlFor="sc-model-id">
          模型 ID
          <Input
            id="sc-model-id"
            value={id}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={100}
            required
            onChange={(e) => setId(e.currentTarget.value)}
          />
        </label>
        <label htmlFor="sc-api-key">
          API Key
          <Input
            id="sc-api-key"
            name="apiKey"
            type="password"
            autoComplete="new-password"
            autoCapitalize="none"
            spellCheck={false}
            required={!model}
            maxLength={323}
            placeholder={model ? "已安全保存，留空继续使用" : "粘贴百炼 API Key"}
          />
        </label>
        <div className="model-info">
          <I name="lock" size={16} />
          <p>
            密钥由服务端加密保存。验证会用一条虚构指令调用模型，可能产生少量费用。启用后，助手按需将指令、引用、近期对话和授权文档内容发送至百炼。一个任务可能多次调用模型。
          </p>
        </div>
        {model && (
          <B flat className="linkbtn" type="button" onClick={() => confirm(true)}>
            断开连接，改用本地规则
          </B>
        )}
        <Actions name={busy ? "正在验证" : "验证并启用"} disabled={!id.trim()} />
      </form>
    </Panel>
  );
}
