import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// One direct real-store test: use the same isolated Vite SSR loader / all-fake
// read methods as alias-config-metrics-snapshots.test.mjs. No network or real API.
test("detailed-mode writes synchronously exclude another call and retain read/failure ownership", async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  let unexpectedFetches = 0;
  let server;
  let api;
  let originalApi;
  const writes = [];
  const reads = [];
  const tasks = [];
  const hold = (slots, value) => new Promise((resolve,reject) => slots.push({value,resolve,reject}));
  const track = task => { tasks.push(task); return task; };
  try {
    globalThis.window = { location: new URL("http://127.0.0.1/") };
    globalThis.fetch = () => { unexpectedFetches += 1; throw new Error("Unexpected actual fetch in synthetic unit fixture"); };
    server = await createServer({
      configFile:false,
      root:fileURLToPath(new URL("../",import.meta.url)),
      optimizeDeps:{noDiscovery:true,include:[]},
      server:{middlewareMode:true,hmr:false,ws:false,watch:null},
      appType:"custom",
    });
    ({api} = await server.ssrLoadModule("/src/shared/api.ts"));
    const {appStore} = await server.ssrLoadModule("/src/shared/store/appStore.ts");
    originalApi = {...api};
    const initial = appStore.getSnapshot();
    Object.assign(api,{
      models:async()=>[],
      channels:async()=>({channels:[],selection:{mode:"all"}}),
      aliases:async()=>[],
      aliasSettings:async()=>({rate_limit_seconds:60,transient_seconds:30,
        authorization_seconds:600,connect_timeout_seconds:10,first_token_timeout_seconds:60}),
      aliasMetrics:async()=>[],
      calls:async()=>[],
      overview:async()=>initial.overview,
      observability:async()=>({detailed:true}),
      ports:async()=>initial.ports,
      tokenPricing:async()=>({global:initial.pricing,models:[]}),
      cursorHarness:async()=>null,
      pluginRuntime:async()=>({state:"ready"}),
      plugins:async()=>[],
      setObservability: value=>hold(writes,value),
    });
    await appStore.refresh();
    assert.equal(appStore.getSnapshot().detailed,true);
    api.observability=()=>hold(reads,"observability");

    // Hold a read begun before a successful write. Start two calls with no
    // intervening await/render; the guard must arbitrate synchronously.
    const older=track(appStore.refresh());
    assert.equal(reads.length,1);
    const first=track(appStore.updateDetailed(false));
    const duplicate=track(appStore.updateDetailed(false));
    assert.deepEqual(writes.map(w=>w.value),[false],"same-tick duplicate reached the mocked API");
    assert.equal(appStore.getSnapshot().detailed,true,"no optimistic confirmation");
    assert.equal(appStore.getSnapshot().detailedSaving,true,"pending state is store-owned");
    writes[0].resolve({detailed:false});
    await Promise.all([first,duplicate]);
    assert.equal(appStore.getSnapshot().detailed,false);
    assert.equal(appStore.getSnapshot().detailedSaving,false);
    reads[0].resolve({detailed:true});
    await older;
    assert.equal(appStore.getSnapshot().detailed,false,"older read cannot undo the confirmed change");
    assert.equal(appStore.getSnapshot().detailedSaving,false);

    // A failed write must release the guard and not invalidate a valid
    // already-running read (which can describe an independent change).
    const valid=track(appStore.refresh());
    assert.equal(reads.length,2);
    const failed=track(appStore.updateDetailed(true));
    const failedDuplicate=track(appStore.updateDetailed(true));
    assert.deepEqual(writes.map(w=>w.value),[false,true]);
    assert.equal(appStore.getSnapshot().detailedSaving,true);
    writes[1].reject(new Error("Synthetic detailed write failed"));
    await Promise.all([failed,failedDuplicate]);
    assert.equal(appStore.getSnapshot().detailed,false,"rejected receipt is not a confirmation");
    assert.equal(appStore.getSnapshot().detailedSaving,false,"failed write must unlock");
    assert.equal(appStore.getSnapshot().error,"Synthetic detailed write failed");
    reads[1].resolve({detailed:true});
    await valid;
    assert.equal(appStore.getSnapshot().detailed,true,"a failed save cannot retire the good GET");

    // An explicit later opposite operation must be accepted exactly once.
    const next=track(appStore.updateDetailed(false));
    assert.deepEqual(writes.map(w=>w.value),[false,true,false]);
    assert.equal(appStore.getSnapshot().detailedSaving,true);
    writes[2].resolve({detailed:false});
    await next;
    assert.equal(appStore.getSnapshot().detailed,false);
    assert.equal(appStore.getSnapshot().detailedSaving,false);
  } finally {
    // If the old base accepts a duplicate, cleanup still resolves all mock
    // promises so the intended equality assertion fails, never hangs.
    for(const read of reads) read.resolve({detailed:false});
    for(const write of writes) write.resolve({detailed:write.value});
    await Promise.allSettled(tasks);
    if(originalApi) Object.assign(api,originalApi);
    globalThis.fetch = originalFetch;
    if(originalWindow===undefined) delete globalThis.window;
    else globalThis.window=originalWindow;
    await server?.close();
    assert.equal(unexpectedFetches, 0, "No actual network calls");
  }
});
