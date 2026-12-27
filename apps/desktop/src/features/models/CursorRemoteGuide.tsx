import { useState } from "react";
import { api } from "../../shared/api";
import { Modal } from "../../shared/ui/Modal";
import { useMessage } from "../../shared/ui/message";
import styles from "./CursorRemoteGuide.module.scss";

const remoteSettings = '{\n  "cursorAgentHost.remoteInferenceRoute": "always"\n}';
const remoteHttpSettings = '{\n  "http.useLocalProxyConfiguration": false\n}';

export function CursorRemoteGuide({ open, onClose, returnFocus }: { open: boolean; onClose: () => void; returnFocus?: () => HTMLElement | null }) {
  const message = useMessage();
  const [copying, setCopying] = useState(false);
  const manualCopyHint = t("无法复制，请手动选中并复制下方的 Agent 路由配置。");
  const copy = async () => {
    setCopying(true);
    try {
      // Match the native helper's desktop signals without changing its contract.
      const desktop = "__TAURI_INTERNALS__" in window
        || window.location.protocol === "tauri:"
        || window.location.hostname === "tauri.localhost";
      if (desktop) {
        await api.copyCursorText(remoteSettings);
      } else if (typeof navigator.clipboard?.writeText === "function") {
        await navigator.clipboard.writeText(remoteSettings);
      } else {
        message(manualCopyHint);
        return;
      }
      message(t("Agent 路由配置已复制"));
    } catch {
      message(manualCopyHint);
    } finally {
      setCopying(false);
    }
  };

  return <Modal open={open} title={t("在 Remote SSH 和 WSL 中使用 BYOK")} closeLabel={t("关闭")} onClose={onClose} returnFocus={returnFocus} onSubmit={() => void copy()} submitLabel={t("复制 Agent 路由配置")} submitDisabled={copying}>
    <div className={styles.guide}>
      <p>{t("先在本机开启 Cursor 接管，用所选 BYOK 模型发一条短消息。若本机能回复，SSH 或 WSL 窗口却一直重连，请按以下步骤检查 Agent 路由。")}</p>
      <ol>
        <li>{t("在 Cursor 3.21.16 或更新版本中连接 SSH 主机或打开 WSL 项目。")}</li>
        <li>{t("在编辑器设置中选择当前 SSH 主机或 WSL 发行版的远程设置。记下 cursorAgentHost.remoteInferenceRoute 的原值，再改为 always。也可将下方配置项合入远程 settings.json，保留其他设置。")}</li>
      </ol>
      <pre className={styles.config} tabIndex={0} aria-label={t("远程 settings.json 配置示例")}>{remoteSettings}</pre>
      <ol start={3}>
        <li>{t("执行 Developer: Reload Window。新建 Agent 对话，用同一模型读取远程临时文件并运行一条无副作用的 Shell 命令。恢复原值后也要重载窗口。")}</li>
      </ol>
      <p>{t("WSL 2 使用 NAT 时，127.0.0.1 指向 WSL 自己。always 让 Agent 的模型请求经过本机 Cursor，文件和终端工具仍在远端运行。Private Inference 会忽略此选项。")}</p>
      <p>{t("仍在重连时，按发送时间查看本机 BYOK 调用记录。没有记录则检查 Agent Host 日志中的 AgentService remote egress，有记录则核对模型和上游响应。")}</p>
      <p>{t("如果远程 HTTP MCP 或扩展连接 127.0.0.1 失败，可在该主机的远程设置中关闭本机代理配置，避免远端进程把本机代理地址当作自己的回环地址。此项只影响远程窗口，不会关闭本机 BYOK 接管。")}</p>
      <pre className={styles.config} tabIndex={0} aria-label={t("远程 HTTP MCP 或扩展的可选 settings.json 配置")}>{remoteHttpSettings}</pre>
      <p>{t("重载窗口后若仍连不上，请检查远端生效的 http.proxy 和扩展宿主的 HTTPS_PROXY、HTTP_PROXY。关闭本机代理配置后，这些地址仍可能生效。请仅在远端移除失效地址或改用远端可达的代理，保留本机 BYOK 设置。")}</p>
    </div>
  </Modal>;
}
