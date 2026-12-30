import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
const source = readFileSync(new URL('../plugins/static-i18n-plugin.ts', import.meta.url), 'utf8');
const first = 'function mergeMessageRecords(';
const last = '\nfunction mergeLocaleMessages(';
assert.equal(source.split(first).length, 2);
assert.equal(source.split(last).length, 2);
const start = source.indexOf(first), end = source.indexOf(last, start);
assert.ok(end > start);
const actual = stripTypeScriptTypes(source.slice(start, end));
const home = 'features/home/HomePage.tsx';
const chart = 'features/home/charts/ChartTitle.tsx';
const ref = (file, line, column) => ({ file, line, column });
const record = (id, location) => ({ id, source: id === '0001' ? '文档标题' : '示例标题', kind: 'text', placeholders: [], ref: location });
const fixture = [record('0002', ref(home,20,7)),record('0002', ref(chart,12,9)),record('0001', ref('docs/Title.tsx',1,1)),record('0002', ref(chart,12,2)),record('0002', ref(chart,10,4))];
const child = `const f = new Function(${JSON.stringify(actual+'\nreturn mergeMessageRecords;')})();\nconst fixture = ${JSON.stringify(fixture)}; const chart=${JSON.stringify(chart)}, home=${JSON.stringify(home)};\nconsole.log(JSON.stringify({locale:new Intl.Collator().resolvedOptions().locale, ordinaryCollation: Math.sign(chart.localeCompare(home)), catalog:f(fixture), reversed:f([...fixture].reverse())}));`;
const run = locale => JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',child],{ encoding:'utf8', env:{...process.env,LANG:locale,LC_ALL:locale,LC_CTYPE:locale,LANGUAGE:''} }));
// Control only calls that omit their locale; explicit locale comparisons still use real ICU.
// The reversed implicit order is synthetic, so this core oracle needs no installed OS locale.
const nativeCompare=String.prototype.localeCompare;
function withDefaultOrder(direction, fn) {
 String.prototype.localeCompare=function(other, locales, options) {
  if (locales !== undefined) return nativeCompare.call(this, other, locales, options);
  return direction * nativeCompare.call(this, other, 'en-US', options);
 };
 try { return fn(); } finally { String.prototype.localeCompare=nativeCompare; }
}
const render=new Function(actual+'\nreturn mergeMessageRecords;')();
const controlled=direction=>withDefaultOrder(direction,()=>({catalog:render(fixture),reversed:render([...fixture].reverse())}));
const forward=controlled(1), reversed=controlled(-1);
const expected=[ref(chart,10,4),ref(chart,12,2),ref(chart,12,9),ref(home,20,7)];
test('controlled implicit comparators differ without changing explicit en-US comparison',()=>{
 const pair=direction=>withDefaultOrder(direction,()=>[Math.sign(chart.localeCompare(home)),Math.sign(chart.localeCompare(home,'en-US'))]);
 assert.deepEqual(pair(1),[-1,-1]);
 assert.deepEqual(pair(-1),[1,-1]);
 assert.equal(String.prototype.localeCompare,nativeCompare);
});
test('actual generated refs are independent of the controlled default comparator',()=>{
 assert.deepEqual(forward.catalog,reversed.catalog);
 assert.deepEqual(forward.catalog.entries['0002'].refs,expected);
});
function assertCatalogControls(x) {
 assert.deepEqual(x.catalog,x.reversed);
 assert.deepEqual(Object.keys(x.catalog.entries),['0001','0002']);
 assert.deepEqual(x.catalog.entries['0002'].refs.filter(r=>r.file===chart),[ref(chart,10,4),ref(chart,12,2),ref(chart,12,9)]);
 assert.equal(x.catalog.entries['0001'].source,'文档标题');
 assert.equal(x.catalog.entries['0002'].source,'示例标题');
}
test('catalog IDs and same-path line/column ordering remain deterministic',()=>{
 for(const x of [forward,reversed]) assertCatalogControls(x);
});
test('real en-US and cs-CZ child defaults produce identical refs where supported',t=>{
 const en=run('en_US.UTF-8'), cs=run('cs_CZ.UTF-8');
 if (!/^en(?:-|$)/.test(en.locale) || !/^cs(?:-|$)/.test(cs.locale) || en.ordinaryCollation!==-1 || cs.ordinaryCollation!==1) {
  t.skip(`Host defaults not independently selectable: ${en.locale}/${en.ordinaryCollation}, ${cs.locale}/${cs.ordinaryCollation}`);
  return;
 }
 assert.deepEqual(en.catalog,cs.catalog);
 for(const x of [en,cs]) { assert.deepEqual(x.catalog.entries['0002'].refs,expected); assertCatalogControls(x); }
});
