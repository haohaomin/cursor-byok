# #476 Remote Control 真实工作机复测

## 结论

真实海外工作机已经完成 My Machines Worker 注册，随后按临时测试清理流程停止并删除了 Worker。当前 Cursor 账户方案不允许创建 Cloud Agent 任务。Remote Control 的两条验收链路都没有被执行，因此 #476 继续保持未解决。

这次复测证明了工作机配对和登录路径可以走通，不能证明远程任务会把模型请求送入本机 BYOK 路由，也不能证明远程任务会保留所选模型 ID。

## 环境与基线

- 仓库基线：`5fe57eaba`（本地 `main`，与 `origin/main` 对齐）
- 工作机：`oci-phoenix-2c12g`，Oracle Linux Server 9.8，Linux ARM64，2 vCPU，约 10 GiB 内存
- 工作区：`/home/opc/cursor-byok-remote-control`
- 工作区远程仓库：`https://github.com/haohaomin/cursor-byok.git`
- Cursor CLI：`2026.12.29-c9d2c23`
- CLI 登录：已完成，账户地址仅用于远端认证，记录中不保存完整地址或令牌

## 实测步骤

1. 在远端安装官方 Cursor CLI，确认 `agent worker` 命令可用。
2. 创建独立的 Git 工作区并从个人仓库浅克隆。没有修改远端已有服务和已有工作目录。
3. 首次启动 Worker 时，Cursor 返回 `Cloud agents aren't supported in Privacy Mode (Legacy)`。按用户授权在 Cursor 账户的 Privacy 设置中切换为 `Privacy Mode (no training)`。网页随后显示该模式为 Active。
4. 重新启动：

   ```text
   agent worker --worker-dir /home/opc/cursor-byok-remote-control \
     --label purpose=issue-476 --idle-release-timeout 0 start --verbose
   ```

5. 远端日志确认：

   - `Private worker started`
   - Worker ID：`72dbdf21-6401-4a89-af9e-b062b70cc1dd`
   - 工作目录：`/home/opc/cursor-byok-remote-control`
   - bridge：`api2direct.cursor.sh`，使用隐私模式桥接
   - Worker 在清理前持续收到心跳，没有收到任务或结束事件

6. 打开 Cursor 的工作机入口 `https://cursor.com/agents#workerId=72dbdf21-6401-4a89-af9e-b062b70cc1dd`。页面显示“升级以使用云端智能体”，发送按钮为禁用状态，账户方案为 `Free`。

## 未完成的验收

由于账户方案阻塞，以下请求没有发出：

- 从配对工作机续答已有会话
- 新建工作机任务
- 对照模型选择、模型 ID 与工作机标记
- 核对远端任务是否产生本机 `BidiAppend`、`Run` 或 `RunSSE`
- 核对本机 BYOK 供应商调用记录与远程任务请求 ID

本次没有改生产代码，也没有把本地模拟服务、隔离回放或 Worker 在线状态写成 #476 已修复。

## 下一步

需要账户具备可创建 Cloud Agent 的方案后，重新安装并登录 Worker，再分别执行已有会话续答和新建工作机任务，记录请求 ID、模型 ID、Worker ID、本机 BYOK 调用和供应商响应摘要。账户升级属于外部账户操作，不在本仓库修复范围内。

## 临时环境清理

复测结束后已停止 Worker，并删除远端临时工作区、Cursor CLI 二进制与版本目录、登录凭据、Worker 状态、临时项目索引、安装缓存和 SSH 作业日志。原有 `~/.cursor/cli-config.json` 与既有项目目录保留，远端原有服务未停止，系统内存配置未改动。
