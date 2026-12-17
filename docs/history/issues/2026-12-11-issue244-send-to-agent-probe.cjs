// Read-only probe of the installed bundle. Does not start Cursor or send messages.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const bundle = '/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js';
const source = fs.readFileSync(bundle, 'utf8');
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const sha256 = digest(source);
assert.equal(sha256, '73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9');
const functions = {};
for (const name of ['M3n', 'Bwa', 'xAu', 'Uwa', 'LAu', 'H3n']) {
  const start = source.indexOf(`function ${name}(`);
  assert(start >= 0);
  const end = source.indexOf('function ', start + 1);
  assert(end > start);
  functions[name] = { offset_utf16: start, source: source.slice(start, end) };
}

// These are actual descriptor factories from the installed protobuf module.
const descriptorStart = source.indexOf('Zao=f.makeMessageType("agent.v1.SendToAgentArgs"');
const descriptorEnd = source.indexOf('slo=f.makeMessageType(', descriptorStart);
assert(descriptorStart >= 0 && descriptorEnd > descriptorStart);
const descriptorSource = source.slice(descriptorStart, descriptorEnd).replace(/,$/, '');
const types = new Map();
const descriptorContext = {
  f: {
    makeMessageType(name, fields) {
      const descriptor = { name, fields };
      types.set(name, descriptor);
      return descriptor;
    },
    makeEnum(name, values) {
      const descriptor = { name, values };
      types.set(name, descriptor);
      return descriptor;
    },
    getEnumType: value => value,
  },
};
vm.runInNewContext(descriptorSource, descriptorContext);
const descriptors = [...types.values()].map(type => type.fields
  ? { name: type.name, fields: type.fields().map(field => ({ ...field, T: field.T?.name ?? field.T })) }
  : { name: type.name, values: type.values });
assert.equal(descriptors.length, 7);
assert.deepEqual(Array.from(descriptors.find(t => t.name === 'agent.v1.SendToAgentArgs').fields, f => f.no), [1, 2, 3, 4, 5, 6, 7]);
assert(source.includes('{no:74,name:"send_to_agent_tool_call",kind:"message",T:rlo,oneof:"tool"}'));

function messageFields(name) {
  const start = source.indexOf(`"agent.v1.${name}",()=>[`);
  assert(start >= 0);
  const end = source.indexOf('])', start);
  assert(end > start);
  const text = source.slice(start, end + 2);
  return { offset_utf16: start, sha256: digest(text), fields: [...text.matchAll(/name:"([a-z_]+)"/g)].map(m => m[1]) };
}
const exec = Object.fromEntries(['ExecServerMessage', 'ExecClientMessage'].map(name => [name, messageFields(name)]));
for (const descriptor of Object.values(exec)) {
  assert(descriptor.fields.some(name => name.startsWith('subagent_')));
  assert(!descriptor.fields.some(name => name.includes('send_to_agent')));
}

const recipientEnum = types.get('agent.v1.SendToAgentRecipient.Kind').values;
const enumValues = name => {
  const start = source.indexOf(`"agent.v1.${name}",[`);
  assert(start >= 0);
  const text = source.slice(start, source.indexOf('])', start));
  return Object.fromEntries([...text.matchAll(/no:(\d+),name:"[A-Z_]+",localName:"([A-Z_]+)"/g)].map(m => [m[2], Number(m[1])]));
};
const yU = enumValues('SubagentExecutionEnvironment');
const OJ = enumValues('SubagentBackgroundReason');
assert.equal(typeof yU.CLOUD, 'number');
assert.equal(typeof OJ.QUEUED_FOLLOW_UP, 'number');
assert(source.includes('Gwa="Agent follow-up",Vwa="parent",$wa="mainBot",qwa="progress"'));
const Box = class { constructor(value) { Object.assign(this, value); } };
const context = {
  vhi: Object.fromEntries(recipientEnum.map(v => [v.localName, v.no])),
  yU, OJ, W0e: Box, lNe: Box, aV: Box, H0e: Box, eTt: Box,
  Vwa: 'parent', $wa: 'mainBot', qwa: 'progress', Gwa: 'Agent follow-up',
};
const native = vm.runInNewContext(Object.values(functions).map(f => f.source).join('\n') + ';({ LAu, H3n, Bwa })', context);
function card(args = {}, result = { case: 'success', value: { workerBcId: 'worker-1', deliveredAs: 'queued' } }) {
  return {
    toolCallId: 'call-1',
    tool: { case: 'sendToAgentToolCall', value: { args: { agentId: 'worker-1', message: 'continue work', title: 'Follow up', ...args }, result: { result } } },
    clone() { const copy = structuredClone({ toolCallId: this.toolCallId, tool: this.tool }); return copy; },
  };
}
const cases = [];
function run(name, input, options, check) {
  const before = JSON.stringify(input);
  const output = native.LAu(input, options);
  check(output);
  assert.equal(JSON.stringify(input), before, 'native projection must not mutate the input');
  cases.push({ name, result: 'passed', projected_case: output.toolCall.tool.case, coordinator_worker: output.coordinatorWorker, targets_parent: output.targetsParent ?? false });
}
function task(output, agentId) {
  assert.equal(output.coordinatorWorker, true);
  assert.equal(output.toolCall.tool.case, 'taskToolCall');
  const value = output.toolCall.tool.value;
  assert.equal(value.args.environment, yU.CLOUD);
  assert.equal(value.args.agentId, agentId);
  assert.equal(value.args.prompt, 'continue work');
  assert.equal(value.result.result.value.isBackground, true);
  assert.equal(value.result.result.value.backgroundReason, OJ.QUEUED_FOLLOW_UP);
}
const unchanged = output => {
  assert.equal(output.coordinatorWorker, false);
  assert.equal(output.toolCall.tool.case, 'sendToAgentToolCall');
};
run('spawned_child_queued_followup', card(), { isSpawnedChild: id => id === 'worker-1' }, output => task(output, 'worker-1'));
run('foreign_agent_is_not_child_task', card(), { isSpawnedChild: () => false }, unchanged);
run('parent_alias', card({ agentId: 'parent' }), {}, output => { task(output, undefined); assert.equal(output.targetsParent, true); });
run('explicit_parent_id', card({ agentId: 'parent-1' }), { parentAgentId: ' parent-1 ' }, output => { task(output, undefined); assert.equal(output.targetsParent, true); });
run('result_worker_id_when_args_empty', card({ agentId: '' }), {}, output => task(output, 'worker-1'));
for (const deliveredAs of ['queued', 'progress']) {
  const input = card({}, { case: 'success', value: { workerBcId: 'mainBot', deliveredAs } });
  run(`main_bot_${deliveredAs}`, input, {}, unchanged);
  assert.equal(native.Bwa(input.tool.value), deliveredAs !== 'progress');
}
const session = card({}, { case: 'success', value: { workerBcId: 'worker-1', recipient: { kind: context.vhi.PROJECT_SESSION, id: 'session-1' } } });
run('project_session_is_message_not_child_task', session, {}, unchanged);
assert.equal(native.H3n({ toolCall: session }).message, 'continue work');
assert.equal(native.H3n({ toolCall: card() }), undefined);
run('delivery_error_remains_error', card({}, { case: 'error', value: { error: 'recipient not found' } }), {}, output => {
  assert.equal(output.toolCall.tool.value.result.result.case, 'error');
  assert.equal(output.toolCall.tool.value.result.result.value.error, 'recipient not found');
});

const hostPath = '/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js';
const host = fs.readFileSync(hostPath, 'utf8');
const hostSha = digest(host);
assert.equal(hostSha, '5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c');
const hostRoleEntry = '{name:"SendToAgent",protoCase:"sendToAgentToolCall",bookkeeping:!1,roles:["coordinator","worker"],capability:"agents"}';
assert(host.includes(hostRoleEntry));
const gateStart = host.indexOf('function(e,t){return!(!0===e.featureFlags?.cloudCoordinatorToolsEnabled');
const gateEnd = host.indexOf('}(e,"default")', gateStart) + 1;
assert(gateStart >= 0 && gateEnd > gateStart);
const gateSource = host.slice(gateStart, gateEnd);
const gate = vm.runInNewContext(`(${gateSource})`);
const taskGateCases = [];
for (const coordinator of [false, true]) {
  for (const coordinatorTask of [false, true]) {
    const permitted = gate({ featureFlags: { cloudCoordinatorToolsEnabled: coordinator, cloudCoordinatorTaskEnabled: coordinatorTask } }, 'default');
    assert.equal(permitted, !coordinator || coordinatorTask);
    taskGateCases.push({ coordinator, coordinator_task: coordinatorTask, task_permitted: permitted, result: 'passed' });
  }
}
const evidence = {
  host_module: { path: hostPath, sha256: hostSha, role_entry_offset_utf16: host.indexOf(hostRoleEntry), roles: ['coordinator', 'worker'], capability: 'agents', scope: 'Static role metadata only; no delivery handler or authorization execution verified.' },
  task_gate: { offset_utf16: gateStart, sha256: digest(gateSource), scope: 'Native Task admission predicate only; all other factory conditions and nested depth limits are outside these four cases.', cases: taskGateCases },
  client_version: JSON.parse(fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/package.json')).version,
  bundle, bundle_sha256: sha256,
  scope: 'Installed descriptor factories, six native projection functions and the Task admission predicate, run in an isolated VM with stub protobuf constructors. No UI, network, cloud delivery or app execution.',
  descriptor_offset_utf16: descriptorStart, descriptor_sha256: digest(descriptorSource), descriptors,
  tool_call_field: 74, exec_descriptors: exec,
  functions: Object.fromEntries(Object.entries(functions).map(([name, value]) => [name, { offset_utf16: value.offset_utf16, sha256: digest(value.source) }])),
  cases,
};
const output = process.argv[2] ?? '/tmp/issue244-send-to-agent-evidence.json';
fs.writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ passed: cases.length, task_gate_passed: taskGateCases.length, descriptors: descriptors.length, output }));
