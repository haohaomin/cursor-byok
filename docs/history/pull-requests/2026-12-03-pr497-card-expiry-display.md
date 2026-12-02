# PR #497：账号列表显示已知重置卡到期时间

日期：2026-12-03；基线 `96fa5ac1a040a01a166b5be13bea339ccb923aa9`。来源为 [上游 PR #497](https://github.com/leookun/cursor-byok/pull/497)，复核 head 仍为 `a4199525ab82802d4ed2ac47c2e655bfed04b765`。按当前 API 2 独立实现这一展示范围，未采用整包账号选择方案。[PR #99](https://github.com/haohaomin/cursor-byok/pull/99) 已合入（`d1be108e`）；最终提交 `615c4387` 的分支跨平台 CI 全部通过，主线 CI 也全部通过，已随 v1.2.40 发布；20 项资产、7 份签名和三个更新清单实际核验通过，见 [发布证据](../releases/2026-12-03-v1.2.40-evidence.json)。

## 行为与边界

账号刷新原先只读取额度，列表没有重置卡到期时间。现在成功读取额度后，再读取可选的卡片详情，保存可用卡中最早的已知未来到期时间，列表显示“已知最近到期”。未知、无效、已到期或已消费卡不参与日期选择；文字明确不能涵盖没有日期的卡。

卡片数量继续使用额度接口的 `available_count`，不根据本机时间扣减，也不以卡片列表的数量覆盖。详情请求失败时仍保存有效额度，并清除旧的到期日期；取消会继续传播。额度鉴权失败不会继续请求详情。成功消费后的刷新复用已有的一次卡片列表请求，没有新增重复查询，仍要求业务结果 `code = reset`。

```text
server/plugins/build-in/codex-auth/
├── resources.ts               # 额度刷新、可选卡片日期与指标投影
├── reset_card_expiry_test.ts   # 日期、失败、取消、鉴权和消费查询回归
└── plugin.json                # 内置插件版本 0.1.12，触发已有安装更新
server/src/plugin/
├── sdk/resource.ts            # 指标的可选 nextExpiryAtMs 契约
├── descriptor.rs              # 原生整数日期解码及公开投影
└── registry/                  # 真实 Worker、保存重读和公开数据的测试夹具
apps/desktop/src/
├── shared/api.ts              # 管理 HTTP 数据类型
├── features/plugins/          # 仅在指标提供日期时显示本地化时间
└── i18n/                      # 中文、英文、葡萄牙语和俄语文案
```

```text
刷新账号 → /usage → 鉴权失败即返回
                 → 额度成功 → 可选卡片 GET → 取已知未来日期
                                          → 失败则仅保留新额度
  → Worker 返回资源补丁 → 宿主持久化 → 公开指标 → 账号列表
```

日期使用独立可选字段，不给任意第三方计数指标套用重置卡语义。原生字段为整数毫秒；补充回归还复现了小数毫秒不能通过整数解码的问题，解析时统一成有效 Date 的整数毫秒。

## 验证

| 检查 | 结果与范围 |
| --- | --- |
| 首轮行为回归基线 | 2 passed / 3 failed，复现刷新/消费缺少日期及取消详情请求路径缺失 |
| 小数毫秒回归基线 | 0 passed / 1 failed |
| Codex 插件 | 47 passed / 0 failed，合成接口响应 |
| 宿主插件 | 86 passed / 0 failed；真实 Deno Worker、写盘重读及公开投影，外部接口仍为合成响应 |
| 本地工作区 | 52 个结果组（含 3 个零测试 doc-test），817 passed / 0 failed / 34 ignored；宿主专项与其有重叠，不能相加 |
| Rust 检查 | workspace/all-targets Clippy、格式和差异检查通过 |
| 前端与桌面 | 23 项状态测试、类型/翻译/生产构建、macOS debug 无打包构建通过 |
| 浏览器 | 实际 React + 合成管理数据；820×558 下中英文正确，无横向溢出；空日期及无关计数无到期文字；ISO 时间一致 |

首次前端检查发现新翻译使用了错误的目录键，改为扫描生成的 ID 后重跑通过。桌面构建沿用本机 `sqlx-macros.strip="none"` 工具链覆盖。日志摘要和 SHA-256 见 [结构化证据](2026-12-03-pr497-card-expiry-display-evidence.json)。浏览器与开发服务已停止，临时日志和截图保留。

尚未验证真实 ChatGPT 账号、真实卡片消费或原生桌面窗口；没有修改正式插件数据和 Cursor 安装。#497 的持久化账号偏好、自动切换及真实账号验收仍未完成。

最终分支 CI [46933648704](https://github.com/haohaomin/cursor-byok/actions/runs/46933648704) 的工作区为 815 passed / 0 failed / 34 ignored；宿主组 86 项另行通过。Linux all-targets 与本机 workspace/doc-test 组数不同，分别记录，不合并计数。合入前没有审查线程或外部提交的 review，完成了本地源码审查，不能称为外部审查批准。主线检查 [46934260764](https://github.com/haohaomin/cursor-byok/actions/runs/46934260764) 已全部通过：工作区 815 passed / 0 failed / 34 ignored，宿主组另行 86 项通过。
