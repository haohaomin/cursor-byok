# Scroll-end snapshot after an independently pre-grown row shrinks

This isolated fixture imports actual ScrollArea and VirtualListEngine components. It begins with a stable 100px row and matching estimate, then shrinks that row to 40px without any growth operation. It verifies that the physical bottom anchor and scrollbar state match the new height after the 140ms scroll-end timer, and that the ordinary API still honors an explicit declared height. Only fictional data is used.

From `apps/desktop`, using the existing build dependencies and local Playwright + Chromium:

```sh
node --input-type=module -e 'import {build} from "vite"; import react from "@vitejs/plugin-react"; import {resolve} from "node:path"; await build({configFile:false,base:"/__byok-api__/",plugins:[react()],build:{outDir:"/tmp/virtual-list-pre-grown-shrink-dist",emptyOutDir:true,minify:false,rollupOptions:{input:resolve("tests/browser/virtual-list-pre-grown-shrink-v3.html")}}})'
node tests/browser/virtual-list-pre-grown-shrink-v3-runner.cjs tests/browser/virtual-list-pre-grown-shrink-v3.check.js /tmp/virtual-list-pre-grown-shrink-dist
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` when using an existing custom executable. The runner serves generated assets through local interception without a network server and enables browser sandboxing. Exit 0 means all controls are green, exit 1 qualifies the persistent stale previous-height state (with correct DOM geometry), and exit 2 is inconclusive or fails the strict guards.
