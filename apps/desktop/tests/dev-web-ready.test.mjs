import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { healthTarget } from '../scripts/wait-for-dev-server.mjs';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../scripts/wait-for-dev-server.mjs', import.meta.url));
const health = '/__byok-api__/healthz';

test('dev:web waits for the configured IPv4/IPv6 listener, using loopback for wildcard binds', () => {
  for (const [value, host, port] of [
    [undefined, '127.0.0.1', 3000], ['127.0.0.1:3000', '127.0.0.1', 3000],
    ['127.0.0.2:31415', '127.0.0.2', 31415], ['0.0.0.0:31999', '127.0.0.1', 31999],
    ['[::1]:31234', '::1', 31234], ['[0:0:0:0:0:0:0:0]:31337', '::1', 31337],
    ['[fe80::1%3]:30400', 'fe80::1%3', 30400],
  ]) assert.deepEqual(healthTarget(value), { host, port });
  for (const value of ['', 'localhost:3000', '127.0.0.1', '127.0.0.1:65536', '127.0.0.1:0']) {
    assert.throws(() => healthTarget(value));
  }
});

test('dev:web uses the real readiness helper and waits for a healthy response on the selected port', async t => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.match(pkg.scripts['dev:web'], /node scripts\/wait-for-dev-server\.mjs && vite/);
  const hits = [];
  const server = createServer((req, res) => {
    hits.push([req.method, req.url]);
    res.writeHead(hits.length === 1 ? 503 : 204).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  await run(process.execPath, [cli], {
    timeout: 8000, env: { ...process.env, CURSOR_LISTEN_ADDR: '127.0.0.1:' + port },
  });
  assert.ok(hits.length >= 2);
  assert.ok(hits.every(([method, path]) => method === 'GET' && path === health));
});
