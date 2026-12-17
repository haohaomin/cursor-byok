// Cursor 3.34.8 Agent Host. Execute the shipped Await result conversion with in-memory dependencies.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const source = fs.readFileSync('/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/9972.js', 'utf8');
assert.equal(createHash('sha256').update(source).digest('hex'),
  '5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c');

function section(left, right) {
  const start = source.indexOf(left);
  const end = source.indexOf(right, start);
  assert(start >= 0 && end > start && end - start < 1200);
  return source.slice(start, end);
}

const length = section('function Kte(e)', 'function Jte(e)');
const read = section('async function mne(', 'const fne=');
const optional = section('c=async(t,o)=>t?mne(', '[p,m]=n.withCancel()').slice(0, -1);
const status = section('switch(ane(n),v.result.case){case"complete"', 'case"notFound":');
class Record {
  constructor(fields) { Object.assign(this, fields); }
}
const convert = vm.runInNewContext([
  length, read, 'let pne=0;', '(async (e,v)=>{',
  'const s={toolCallId:"observe"},y="child",b=false,o=Date.now(),n={},' + optional + ';',
  status, '}})',
].join('\n'), {
  Sd: {}, Tte: { Buffer }, Td: { a2: Record }, jr: id => id, ane: () => {},
  Ite: { mK: Record, uo: Record, nU: Record, Hr: Record },
});

const samples = [
  [new Error('unavailable'), 0],
  [{ fileSize: 123456n, output: {}, truncated: true }, 123456],
  [{ fileSize: 123456n, output: { case: 'content', value: 'slice' }, rangeApplied: true }, 123456],
  [{ fileSize: 123456n, output: {}, outputBlobId: new Uint8Array([1]) }, 123456],
  [{ fileSize: 0n, output: { case: 'content', value: '中😀' } }, 3],
  [{ fileSize: -1n, output: { case: 'data', value: Buffer.from('中😀') } }, 3],
];
const path = '/client/child.jsonl';
for (const state of ['complete', 'stillRunning']) {
  for (const [sample, expected] of samples) {
    let reads = 0;
    const client = { get: () => ({
      async execute(_, args) {
        reads++;
        assert.equal(args.path, path);
        assert.equal(args.toolCallId, 'observe');
        if (sample instanceof Error) throw sample;
        return { result: { case: 'success', value: sample } };
      },
    }) };
    const wire = { result: { case: state, value: { agentId: 'alias', transcriptPath: path } } };
    const result = (await convert(client, wire)).result.value.awaitResult;
    assert.equal(reads, 1);
    assert.equal(result.case, state);
    assert.equal(result.value.taskId, 'child');
    assert.equal(result.value.outputFilePath, path);
    assert.equal(result.value.outputLength, BigInt(expected));
  }
  console.log(state, samples.length, 'passed');
}
