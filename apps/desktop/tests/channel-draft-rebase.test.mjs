import assert from 'node:assert/strict';
import { test } from 'node:test';
import { channelConnectionOf, channelDraftBase, rebaseChannelDraft } from '../src/features/models/channels/channelDraftRebase.ts';

const channel = {
  id: 'channel_00000000-0000-4000-8000-0000000000a1', created_at_ms: 1, updated_at_ms: 1, sort_order: 0, model_hashes: [],
  name: 'Baseline', type: 'openai', base_url: 'https://first.fixture.invalid', use_full_url: false,
  api_key: 'fictional-a', openai_endpoint: '/v1/responses', custom_headers_enabled: true,
  custom_headers: { 'x-fixture-a': 'a', 'x-fixture-b': 'b' },
};
const changedConnection = {
  type: 'anthropic', base_url: 'https://second.fixture.invalid', use_full_url: false,
  api_key: 'fictional-b', openai_endpoint: '', custom_headers_enabled: false, custom_headers: { 'x-fixture-z': 'z' },
};
const base = () => channelDraftBase(channel);
const draft = (config = {}, headers = JSON.stringify(channel.custom_headers)) => ({ config: { ...channel, ...config }, headers });
const remote = (config = {}) => ({ ...channel, ...config, updated_at_ms: 2 });
const equivalent = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const expectedConnection = (result, expected) => {
  const effective=channelConnectionOf(result.draft.config);
  try { const raw=JSON.parse(result.draft.headers); if(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.values(raw).every(v=>typeof v==='string')) effective.custom_headers=raw; } catch {}
  assert.equal(equivalent(effective,channelConnectionOf(expected)),true);
};
const noConflict = (r) => assert.deepEqual(r.conflicts, []);

test('local name merges an untouched remote connection without modifying either input', () => {
  const b=base(),d=draft({name:'Local'}),r=remote(changedConnection);
  const snapshots=[b,d,r].map(x=>JSON.stringify(x));
  const x=rebaseChannelDraft(b,d,r);noConflict(x);
  assert.equal(x.draft.config.name,'Local');expectedConnection(x,r);
  assert.equal(equivalent(JSON.parse(x.draft.headers), changedConnection.custom_headers),true);
  assert.equal([b,d,r].every((v,i)=>JSON.stringify(v)===snapshots[i]),true);
});
test('local connection bundle merges the latest untouched name',()=>{
  const x=rebaseChannelDraft(base(),draft(changedConnection,JSON.stringify(changedConnection.custom_headers)),remote({name:'Remote'}));
  noConflict(x);assert.equal(x.draft.config.name,'Remote');expectedConnection(x,changedConnection);
});
test('two edits that converge are not a conflict, including Header key order',()=>{
  const local=draft({name:'Same'},'{"x-fixture-b":"b","x-fixture-a":"a"}');
  const x=rebaseChannelDraft(base(),local,remote({name:'Same',custom_headers:{'x-fixture-b':'b','x-fixture-a':'a'}}));
  noConflict(x);assert.equal(x.base.name,'Same');assert.equal(x.draft.headers,local.headers);
});
test('clean draft takes accepted remote groups and ignores directory metadata as edits',()=>{
  const b=base(),d=draft();const changed=remote({name:'Remote',...changedConnection});
  const x=rebaseChannelDraft(b,d,changed);noConflict(x);assert.equal(x.draft.config.name,'Remote');expectedConnection(x,changed);
  const metadata=remote({sort_order:4,model_hashes:['synthetic-member']});const y=rebaseChannelDraft(b,d,metadata);noConflict(y);assert.equal(y.draft===d,true);
});
test('divergent name conflict remains across repeated reads while an untouched bundle is adopted',()=>{
  const r=remote({name:'Remote',...changedConnection});const x=rebaseChannelDraft(base(),draft({name:'Local'}),r);
  assert.deepEqual(x.conflicts,['name']);assert.equal(x.draft.config.name,'Local');expectedConnection(x,r);
  const y=rebaseChannelDraft(x.base,x.draft,r);assert.deepEqual(y.conflicts,['name']);assert.equal(y.base.name,'Baseline');
});
test('different edits to URL and credential are one connection conflict, never a hybrid',()=>{
  const d=draft({base_url:'https://local.fixture.invalid'}), r=remote({api_key:'fictional-remote'});
  const x=rebaseChannelDraft(base(),d,r);assert.deepEqual(x.conflicts,['connection']);expectedConnection(x,d.config);assert.equal(x.draft.headers===d.headers,true);
});
test('format-only Header edits do not prevent adoption and unchanged map keeps formatting',()=>{
  const d=draft({},'{\n "x-fixture-b":"b", "x-fixture-a":"a"\n}');
  const x=rebaseChannelDraft(base(),d,remote({api_key:'fictional-remote'}));noConflict(x);assert.equal(x.draft.headers===d.headers,true);
  const y=rebaseChannelDraft(base(),d,remote({custom_headers:{'x-fixture-z':'z'}}));noConflict(y);assert.equal(equivalent(JSON.parse(y.draft.headers),{'x-fixture-z':'z'}),true);
});
test('disabled malformed local Header text remains a real local edit',()=>{
  const d=draft({custom_headers_enabled:false},'{ fictional invalid }');
  const unchanged=rebaseChannelDraft(base(),d,remote());noConflict(unchanged);assert.equal(unchanged.draft.headers===d.headers,true);
  const x=rebaseChannelDraft(base(),d,remote({custom_headers:{'x-fixture-z':'z'}}));assert.deepEqual(x.conflicts,['connection']);assert.equal(x.draft.headers===d.headers,true);expectedConnection(x,d.config);
});
test('absent or same-ID recreated target is retired without adopting a replacement',()=>{
  const b=base(),d=draft({name:'Local'});
  for(const r of [undefined,remote({created_at_ms:901}),remote({id:'channel_00000000-0000-4000-8000-0000000000b1'})]){
    const x=rebaseChannelDraft(b,d,r);assert.deepEqual(x.conflicts,['target']);assert.equal(x.base===b,true);assert.equal(x.draft===d,true);
  }
});
test('a new confirmed receipt is the base for a later nonoverlapping edit',()=>{
  const receipt=remote({name:'Saved'});const later={config:{...receipt,name:'Later'},headers:JSON.stringify(receipt.custom_headers)};
  const latest={...receipt,...changedConnection,updated_at_ms:3};const x=rebaseChannelDraft(channelDraftBase(receipt),later,latest);noConflict(x);assert.equal(x.draft.config.name,'Later');expectedConnection(x,latest);
});
