# Virtual list measured bottom growth regression

This isolated fixture imports the actual `VirtualListEngine`, uses fictional rows, and does not start an HTTP server or contact a backend. It requires the existing desktop build dependencies and a local Playwright + Chromium installation.

From `apps/desktop`, build the dedicated test entry (choose a disposable output directory):

```sh
node --input-type=module -e 'import {build} from "vite"; import react from "@vitejs/plugin-react"; import {resolve} from "node:path"; await build({configFile:false,base:"/__byok-api__/",plugins:[react()],build:{outDir:"/tmp/virtual-list-bottom-growth-dist",emptyOutDir:true,minify:false,rollupOptions:{input:resolve("tests/browser/virtual-list-bottom-growth-v1.html")}}})'
node tests/browser/virtual-list-bottom-growth-v1-runner.cjs tests/browser/virtual-list-bottom-growth-v1.check.js /tmp/virtual-list-bottom-growth-dist
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` when using an existing custom Chromium executable. The runner enables the browser sandbox and serves only generated local assets via request interception. Exit 0 means complete green, exit 1 means the exact qualified old-max clamp reproduced, and exit 2 means unmet prerequisites or an inconclusive test.

The three scenes are an interior anchor control, bottom growth, and growth after increasing the viewport height. No actual scroll position in a user session or native desktop behavior is tested.
