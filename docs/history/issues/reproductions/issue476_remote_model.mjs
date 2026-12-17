// Cursor 3.34.8. Extract only model selection, never the client or a network entrypoint.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const path = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.glass.main.js";
const source = readFileSync(path,"utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
    "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b");
const begin = source.indexOf("function NOv(");
const end = source.indexOf("var luu=",begin);
assert(begin > 0 && end > begin && end - begin < 1000);
class Plain { constructor(obj) { Object.assign(this, obj); } }
const context = vm.createContext({ Lk: Plain, eE: Plain });
vm.runInContext(source.slice(begin,end), context, {timeout: 1000});
const models = {
    fixupModelConfigForCurrentFlag: config => config,
    resolveCloudMaxMode: () => false,
    resolveModelParametersForSubmission: (_id, parameters) => parameters,
};
for (const modelId of ["official", "deadbeef", "alias:test", "plugin:test/provider/id"]) {
    const config = { selectedModels: [{ modelId, parameters: [{id:"fast",value:"false"}] }] };
    const result = await context.pPi(models, {}, config);
    assert.equal(result.requestedModel.modelId, modelId);
    assert.equal(result.requestedModel.parameters[0].value, "false");
    assert.equal(result.legacyModelDetails, undefined);
}
const descriptor = source.slice(source.indexOf('Ffe=b.makeMessageType("aiserver.v1.StartBackgroundComposerFromSnapshotRequest"'),source.indexOf('Ffe=b.makeMessageType("aiserver.v1.StartBackgroundComposerFromSnapshotRequest"') + 8500);
assert(descriptor.includes('no:58,name:"requested_models"'));
assert(source.includes("modelDetails:ne,requestedModels:ee"));
assert(source.includes("usePrivateWorker:P?!0:void 0"));
assert(source.includes("a.startBackgroundComposerFromSnapshot(t.request,l)"));
console.log("4 selections retained their IDs with stubbed settings. Background RPC wiring present. No worker or upstream contacted.");
