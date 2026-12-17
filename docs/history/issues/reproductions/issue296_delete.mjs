// Shipped Delete executor unchanged; temporary disk files, simulated permissions and decoder.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const bundle = '/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js';
const bytes = await fs.readFile(bundle);
const sha = value => createHash('sha256').update(value).digest('hex');
assert.equal(sha(bytes), 'daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873');
const source = bytes.toString('utf8');
const start = source.indexOf('class Hy{constructor(e,t,r,n,s,o)');
const end = source.indexOf('var Vy=', start);
assert(start >= 0 && end > start);
const executor = source.slice(start, end);
const limitSource = source.match(/55510\(e,t,r\)\{[^}]+\}/)?.[0];
assert(limitSource);
const limit = Number(limitSource.match(/"Z",0,(\d+)/)?.[1]);
assert.equal(limit, 50 * 1024 * 1024);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'byok-delete-contract-'));
const results = [];
try {
  for (const scenario of [
    { name: 'empty', text: '' },
    { name: 'unicode-crlf', text: '中文\r\nsecond line\r\n' },
    { name: 'over-one-mib', text: 'x'.repeat(1024 * 1024 + 1) },
    { name: 'read-failure', text: 'unreadable fixture', readFails: true },
    { name: 'above-limit', size: limit + 1 },
    { name: 'rejected', text: 'keep me', reject: true },
  ]) {
    const target = path.join(root, scenario.name);
    await fs.writeFile(target, scenario.text ?? '');
    if (scenario.size) await fs.truncate(target, scenario.size);
    const size = (await fs.stat(target)).size;
    let reads = 0;
    const tracked = [];
    class Wire { constructor(value) { Object.assign(this, value); } }
    const context = vm.createContext({
      process: { platform: process.platform },
      ce: { ...fs, unlink: async value => {
        assert.equal(value, target, 'delete only this isolated fixture');
        await fs.unlink(value);
      } },
      k: path, mm: { BJ: (a, b) => a === b, tI: path.relative },
      gm: { my: 'empty path', o1: value => value },
      Ly: { w: async () => undefined }, jy: {}, $y: { S: { Delete: 'delete' } },
      Gy: { U: error => error.code, g: error => error.message },
      qy: new Proxy({}, { get: () => Wire }), Fy: { Z: limit },
      w: { VI: () => ({}) }, zy: () => {}, Wy: state => { if (state.hasError) throw state.error; },
      Uy: ({ encoding, bom, lineEnding }) => ({ encoding, bom, lineEnding }),
      // Decoder dependency is simulated. The shipped decoder was inspected separately;
      // this probe verifies Delete control flow, not encoding detection or decoding.
      fm: { tL: async value => {
        reads++;
        if (scenario.readFails) throw new Error('simulated decoder failure');
        return { text: (await fs.readFile(value, 'utf8')).replaceAll('\r\n', '\n'), encoding: 'utf8', bom: false, lineEnding: scenario.name === 'unicode-crlf' ? 'CRLF' : 'LF' };
      } },
    });
    const Delete = vm.runInContext(`(() => { ${executor}; return Hy; })()`, context);
    const instance = new Delete(
      { requestApproval: async () => ({ approved: !scenario.reject }) },
      { trackChange: async (...args) => { tracked.push(args); } },
      { shouldBlockWrite: async () => undefined }, root,
    );
    const result = await instance.execute({ withName: () => ({}), signal: new AbortController().signal }, { path: target, toolCallId: 'isolated-delete' });
    if (scenario.reject) {
      assert.equal(result.result.case, 'rejected');
      assert.equal(reads, 0);
      assert.equal(await fs.readFile(target, 'utf8'), scenario.text);
    } else {
      assert.equal(result.result.case, 'success');
      assert.equal(result.result.value.fileSize, BigInt(size));
      const expected = scenario.readFails || scenario.size ? '' : scenario.text.replaceAll('\r\n', '\n');
      assert.equal(result.result.value.prevContent, expected);
      assert.equal(reads, scenario.size ? 0 : 1);
      assert.equal(tracked.length, scenario.readFails || scenario.size ? 0 : 1);
      await assert.rejects(fs.stat(target), { code: 'ENOENT' });
    }
    results.push({ name: scenario.name, size, result: result.result.case, returnedTextLength: result.result.value.prevContent?.length, reads, tracked: tracked.length });
  }
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ version: '3.34.8', bundleSha256: sha(bytes), executorSha256: sha(executor), sourceUtf16Range: [start, end], sourceByteRange: [Buffer.byteLength(source.slice(0, start)), Buffer.byteLength(source.slice(0, end))], limitBytes: limit, limitSource, scope: 'unchanged shipped executor; real temporary disk; simulated permissions, decoder and tracker; no UI or application data', results }, null, 2));
