# 插件清理取消后的删除锁

日期：2026-12-02。基线为 v1.2.36（`5c546f3`）。这是 [PR #90](https://github.com/haohaomin/cursor-byok/pull/90) 写盘取消修复的同类边界续查；关联上游 [PR #497](https://github.com/leookun/cursor-byok/pull/497) 固定 head `a4199525ab82802d4ed2ac47c2e655bfed04b765` 的存储审查，不声称直接采用其删除实现。

## 已复现与修复

`PluginDataStore::clear` 在异步调用栈持锁，实际目录删除由 Tokio 的阻塞任务执行。取消调用 future 会释放锁，但已经排队的删除仍会继续，允许后续同插件写入与旧删除交叠。

确定性回归在单线程阻塞池排队真实 `clear`，取消调用后检查排他锁。基线 **0 passed / 1 failed**，失败为 `cancelled clear released the lock before directory removal`；没有用定时碰撞假装复现用户真实数据丢失。

```text
server/src/plugin/data.rs  # 插件文件读写及目录删除的排他锁

修复前：异步调用持锁 → 排队删除 → 取消调用 / 放锁 → 删除和新写入可能交叠
修复后：移交 owned guard 给删除任务 → 取消调用
          → 删除完成或失败 / 放锁 → 后续读取、重建和清理
```

改动限定在 `clear`：阻塞删除任务持有锁直到结束。目录不存在仍为幂等成功；错误继续返回原路径信息；没有更改私有凭据格式、读写接口或重置产品流程。

## 验证边界

新增取消清理、之后重建配置保留、删除失败释放锁、缺失目录重复清理测试；宿主插件全组（真实 Deno Worker、临时文件和临时库）为 **79 passed / 0 failed / 0 ignored**。工作区 Clippy 与格式检查结果见结构化证据。未修改正式插件数据或 Cursor 安装；不扩大真实 OAuth 账号验收结论。

PR、最终 CI、合并及发布状态将在通过后补齐。[验证证据](2026-12-02-plugin-clear-cancellation-evidence.json)。
