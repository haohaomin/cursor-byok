const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const vscode = require('vscode');

const root = path.resolve(__dirname, '../../native-fixture');
const workspace = path.join(root, 'workspace');
const resultPath = path.join(root, 'result.json');
const result = { startedAt: new Date().toISOString(), platform: process.platform, cases: [] };
const save = () => fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const command = (suffix, arg) => vscode.commands.executeCommand(`cursor.ndjsonIngest.${suffix}`, arg);

async function check(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    result.cases.push({ name, passed: true, elapsedMs: Date.now() - start, detail });
    save();
  } catch (error) {
    result.cases.push({ name, passed: false, elapsedMs: Date.now() - start, error: String(error.stack || error) });
    save();
    throw error;
  }
}

function post(url, sessionId, body = '{"probe":"issue123"}') {
  const target = new URL(url);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname));
  const headers = { 'Content-Type': 'application/x-ndjson' };
  if (sessionId !== undefined) headers['X-Debug-Session-Id'] = sessionId;
  return new Promise((resolve, reject) => {
    const req = http.request(target, { method: 'POST', headers }, res => {
      const parts = [];
      res.on('data', part => parts.push(part));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString() }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('HTTP probe timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

exports.run = async function () {
  fs.mkdirSync(root, { recursive: true });
  save();
  let occupied;
  let activated = false;
  let first;
  let current;
  const sidA = 'byok-issue123-a';
  const sidB = 'byok-issue123-b';
  const timer = setTimeout(() => {
    result.timeout = true;
    save();
    process.exit(1);
  }, 70000);
  try {
    await check('isolated-workspace-and-built-in-identity', async () => {
      assert.equal(vscode.workspace.workspaceFolders.length, 1);
      assert.equal(path.resolve(vscode.workspace.workspaceFolders[0].uri.fsPath).toLowerCase(), workspace.toLowerCase());
      assert.equal(vscode.workspace.isTrusted, true);
      const ext = vscode.extensions.getExtension('anysphere.cursor-ndjson-ingest');
      assert.ok(ext);
      const source = fs.readFileSync(path.join(ext.extensionPath, 'dist/main.js'));
      result.cursor = { version: vscode.version, extensionPath: ext.extensionPath, extensionVersion: ext.packageJSON.version, extensionSha256: crypto.createHash('sha256').update(source).digest('hex') };
      await ext.activate();
      activated = true;
      return result.cursor;
    });
    await check('start-and-lazy-log-creation', async () => {
      first = await command('start', { sessionId: sidA, surface: 'classic' });
      assert.equal(typeof first, 'object');
      assert.equal(first.logPath, path.join(workspace, '.cursor', `debug-${sidA}.log`));
      const url = new URL(first.externalUrl);
      assert.ok(Number(url.port) >= 7242 && Number(url.port) <= 7942);
      assert.equal(fs.existsSync(first.logPath), false);
      current = first;
      return first;
    });
    await check('http-204-and-exact-log-content', async () => {
      assert.deepEqual(await post(first.externalUrl, sidA, '{"session":"A","n":1}'), { status: 204, body: '' });
      assert.equal(fs.readFileSync(first.logPath, 'utf8'), '{"session":"A","n":1}\n');
    });
    await check('reuse-server-and-isolate-two-session-files', async () => {
      const second = await command('start', { sessionId: sidB, surface: 'classic' });
      assert.equal(second.externalUrl, first.externalUrl);
      assert.notEqual(second.logPath, first.logPath);
      assert.equal(fs.existsSync(second.logPath), false);
      assert.equal((await post(second.externalUrl, sidB, '{"session":"B","n":2}\n')).status, 204);
      assert.equal(fs.readFileSync(second.logPath, 'utf8'), '{"session":"B","n":2}\n');
      assert.equal(fs.readFileSync(first.logPath, 'utf8'), '{"session":"A","n":1}\n');
      return second;
    });
    await check('reject-missing-invalid-session-and-wrong-route', async () => {
      assert.deepEqual(await post(first.externalUrl), { status: 400, body: 'missing-session-id' });
      assert.deepEqual(await post(first.externalUrl, '../escape'), { status: 400, body: 'invalid-session-id' });
      assert.equal((await post(first.externalUrl + '-wrong', sidA)).status, 404);
      assert.equal(fs.readFileSync(first.logPath, 'utf8'), '{"session":"A","n":1}\n');
    });
    await check('concurrent-append-remains-valid-ndjson', async () => {
      const replies = await Promise.all(Array.from({ length: 12 }, (_, n) => post(first.externalUrl, sidA, JSON.stringify({ session: 'A', n: n + 10 }))));
      assert.ok(replies.every(reply => reply.status === 204));
      const lines = fs.readFileSync(first.logPath, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(lines.length, 13);
      assert.deepEqual(lines.map(line => line.n).sort((a, b) => a - b), [1, ...Array.from({ length: 12 }, (_, i) => i + 10)]);
    });
    await check('stop-refuses-http', async () => {
      await command('stop');
      await assert.rejects(post(first.externalUrl, sidA), error => error.code === 'ECONNREFUSED');
    });
    await check('pinned-occupied-port-is-explicit-error', async () => {
      occupied = http.createServer((_req, res) => { res.writeHead(503); res.end('owned-port-blocker'); });
      await new Promise((resolve, reject) => { occupied.once('error', reject); occupied.listen(0, '127.0.0.1', resolve); });
      const port = occupied.address().port;
      await vscode.workspace.getConfiguration('ndjson').update('port', port, vscode.ConfigurationTarget.Workspace);
      await delay(800);
      const reply = await command('start', { sessionId: sidA, surface: 'classic' });
      assert.equal(typeof reply, 'string');
      assert.match(reply, /already in use/i);
      return { port, reply };
    });
    await check('restore-auto-port-and-write-after-failure', async () => {
      await new Promise(resolve => occupied.close(resolve));
      occupied = undefined;
      await vscode.workspace.getConfiguration('ndjson').update('port', 0, vscode.ConfigurationTarget.Workspace);
      await delay(800);
      current = await command('start', { sessionId: sidA, surface: 'classic' });
      assert.equal(typeof current, 'object');
      assert.equal((await post(current.externalUrl, sidA, '{"recovered":true}')).status, 204);
      assert.ok(fs.readFileSync(current.logPath, 'utf8').endsWith('{"recovered":true}\n'));
      return current;
    });
    await check('reassign-port-and-keep-ingest-path', async () => {
      const previous = current;
      const reassigned = await command('reassignPort', 'classic');
      assert.equal(typeof reassigned, 'object');
      assert.notEqual(new URL(reassigned.externalUrl).port, new URL(previous.externalUrl).port);
      assert.equal(new URL(reassigned.externalUrl).pathname, new URL(previous.externalUrl).pathname);
      current = await command('start', { sessionId: sidA, surface: 'classic' });
      assert.equal(current.externalUrl, reassigned.externalUrl);
      assert.equal((await post(current.externalUrl, sidA, '{"reassigned":true}')).status, 204);
      await assert.rejects(post(previous.externalUrl, sidA), error => error.code === 'ECONNREFUSED');
      return current;
    });
    result.passed = true;
  } catch (error) {
    result.passed = false;
    result.error = String(error.stack || error);
    throw error;
  } finally {
    clearTimeout(timer);
    if (activated) {
      try { await command('stop'); result.stopped = true; } catch (error) { result.stopError = String(error); }
    }
    if (occupied) await new Promise(resolve => occupied.close(resolve));
    if (current && result.stopped) {
      try { await post(current.externalUrl, sidA); result.portClosed = false; }
      catch (error) { result.portClosed = error.code === 'ECONNREFUSED'; }
    }
    result.finishedAt = new Date().toISOString();
    save();
  }
};
