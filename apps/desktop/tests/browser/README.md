# 插件账号管理浏览器回归

使用真实 React 页面和合成管理 HTTP 响应，不连接真实账号或本地管理服务。
测试覆盖打开刷新、局部失败、手动恢复、排队、重新打开、迟到快照、页面缓存和关闭。
文档可见性通过合成 `visibilitychange` 验证；不代表原生桌面最小化或锁屏验收。

在 `apps/desktop` 启动 `npm run dev -- --port 1426 --host 127.0.0.1`，然后使用 Playwright CLI：

```sh
playwright-cli --session plugin-manager open 'http://127.0.0.1:1426/__byok-api__/tests/browser/plugin-manager.html#/plugins'
playwright-cli --session plugin-manager run-code --filename tests/browser/plugin-manager.check.js
playwright-cli --session plugin-manager close
```

成功时结果包含 `passed: true` 和九组场景。测试等待真实的五秒快照周期，总耗时约半分钟。
测试页面和脚本仅由 Vite 开发服务器访问，不是生产构建入口。
