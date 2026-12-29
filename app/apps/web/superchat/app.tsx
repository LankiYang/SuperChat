import "@agenteschat/ui/styles.css";
import "./styles/01-base.css";
import "./styles/02-chat.css";
import "./styles/03-doc.css";
import "./styles/05-sizes.css";
import "./styles/07-color.css";
import "./styles/application.css";
import "./styles/workspace.css";
import { useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { Account } from "./account";
import { Chat, Chats } from "./chat";
import { DocumentPanel } from "./document";
import { Modals } from "./modals";
import { Documents, Inbox, Rail, Tools } from "./screens";
import { session as s, useView } from "./session";
import { brandIcon, cx, IB } from "./ui";
import "./styles/dialogs.css";
import "./styles/agent.css";
import "./styles/markdown.css";
import "./styles/workbook.css";
import "./styles/leaf.css";
import "./styles/assistants.css";
import "./styles/writer.css";
import "./styles/sharing.css";

function Workspace() {
  const v = useView();
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing) return;
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        if (!s.v.modal) {
          e.preventDefault();
          s.modal({ type: "search" });
        }
      }
      if (
        e.key === "Escape" &&
        !s.v.modal &&
        s.v.fileId &&
        !(e.target instanceof HTMLElement && e.target.isContentEditable) &&
        !(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)
      )
        s.closeFile();
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  const chat = v.section === "chat";
  useEffect(() => {
    document.title = v.file?.title && v.section === "docs" ? `${v.file.title} · 超信` : "超信 SuperChat";
    return () => {
      document.title = "超信 SuperChat";
    };
  }, [v.file?.title, v.section]);
  return (
    <div
      className={cx(
        "app",
        chat && "chat-view",
        v.list && chat && "list-view",
        v.fileId && "hasfile readfile",
        v.full && "full",
      )}
    >
      <Rail />
      {chat && <Chats />}
      <main className="workspace">
        {chat ? <Chat /> : v.section === "docs" ? <Documents /> : v.section === "tools" ? <Tools /> : <Inbox />}
        {v.fileId && <DocumentPanel key={v.fileId} />}
      </main>
      <Rail mobile />
      <Modals />
      {v.toast && (
        <aside className="toast" role="status">
          {v.toast}
          <IB label="关闭提示" icon="close" onClick={() => s.set({ toast: undefined })} />
        </aside>
      )}
    </div>
  );
}

function App() {
  const v = useView();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = v.theme;
    root.dataset.color = v.color;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = brandIcon(v.color);
    const chrome = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (chrome) chrome.content = getComputedStyle(root).getPropertyValue("--side").trim();
  }, [v.theme, v.color]);
  return v.stage === "ready" && v.state ? <Workspace /> : <Account />;
}
const root = document.getElementById("root");
if (!root) throw new Error("找不到超信应用容器");
createRoot(root).render(<App />);
s.mount();
