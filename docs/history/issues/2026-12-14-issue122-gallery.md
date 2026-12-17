# #122 对话图片和批量下载

[#122 的补充需求](https://github.com/leookun/cursor-byok/issues/122#issuecomment-4618453988)中，[指定目录](2026-12-14-issue122-image-directory.md)由 Cursor 在工作区写入时使用。开发版另在 BYOK 调用详情增加了同一对话的原图浏览和 ZIP 下载。Cursor 自带的单图卡片保持原样。使用步骤见[官方生图](../../official-images.md)。

## 数据流

```text
系统设置 → 新 Agent 请求读取保留原图开关，默认关闭
  → 逐项审批 → 官方生图 → Cursor 写入工作区
  → 写入成功且工具结果被接受
      ├─ 对话结果与检查点沿用预览
      └─ 已开启保留 → SQLite 存入原图 → 调用详情 → 对话图片 → 单张浏览或 ZIP
```

```text
server/
├── migrations/0021_add_generated_images.sql  # 按对话建索引，图片 ID 不复用
└── src/
    ├── cursor/conversation/output.rs         # 结果被接受后才尝试保存副本
    ├── store/generated_images.rs            # 按对话写入、列举和读取
    ├── store/storage.rs                     # 清理详细记录或全部数据时删除副本
    └── control/service/gallery.rs            # 从调用定位对话，提供原图和 ZIP
apps/desktop/src/features/
├── settings/ImageGenerationSettingsCard.tsx  # 选择目录与是否保留原图
└── calls/ConversationImages.tsx               # 展示当前对话的图片和下载入口
```

- 只收录官方生图成功结果。参考图、普通文件读取、失败写入均不入库。副本写入失败记录警告，工作区写入结果保持成功。
- 管理端以调用所属对话约束每次图片读取。App API 不提供这组路由。ZIP 固定下载开始时的图片 ID 列表，按入库顺序逐张写临时文件，归档完成后才开始传输。组装中若原图被清理则返回错误。
- 关闭保留开关只影响后续请求。清理详细记录或全部统计数据会删除服务端的原图副本，工作区文件保留。

## 本地验证

- 服务端生图、存储和管理接口专项 19 项通过。覆盖开关、拒绝写入、跨对话隔离、ZIP 内容和清理。工作区包含忽略项共 1286 项通过，失败和忽略均为 0。前端检查含 33 项测试通过，Clippy 通过。
- Chrome 连接隔离的服务端和临时数据库。两张 PNG 通过按钮、方向键和双向拖动循环，宽度依次为 1200、320、1200、320、1200 像素。单张对话禁用翻页，空对话显示说明。下载的 ZIP 解压后只有本对话的两张图片，逐字节一致。开关刷新后保持。
- 此次使用模拟官方服务及测试图片。真实账号、Cursor 文件审批、多图交互和 Tauri 内下载尚未验收，保持部分完成。
