# RangeMap allocation browser regression

This fixture measures constructor activity in the actual virtual list with 2,000 fictional rows. It does not measure latency or run the application, use accounts or make API requests.

From `apps/desktop`, build the test-only entry using the existing production Vite configuration (the separate output directory and disabled minification preserve the test's instrumentation method names):

```sh
node --input-type=module -e 'import {build} from "vite"; import {resolve} from "node:path"; await build({root:process.cwd(),configFile:resolve("vite.config.ts"),mode:"production",build:{outDir:resolve("output/range-allocation-fixture"),emptyOutDir:true,minify:false,rollupOptions:{input:resolve("tests/browser/virtual-range-map-allocation-v1-2.html")}}})'
```

Use an isolated loopback-only static test server. Map `/__byok-api__/__fixture_bootstrap__` to the generated fixture HTML and serve the actual generated JS/CSS asset URLs from that output directory only. Reject all other paths, non-GET requests and external requests. Do not launch the application or the Vite development/HMR client. Open the real generated neutral page in an isolated Chromium context with network gating enabled, then run `virtual-range-map-allocation-v1-2.check.js` using the existing browser-check callback convention. Require both the callback and the outer browser request/error ledger to be clean. The same build and callback are used on both revisions.

The regression requires zero post-mount RangeMap constructions, with the original scroll/measurement/reset geometry and exactly one used object identity preserved. The pure data structure contract can also be run as `node --test tests/range-map-contract.test.mjs`.
