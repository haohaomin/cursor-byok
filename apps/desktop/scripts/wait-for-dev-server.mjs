import { realpathSync } from 'node:fs';
import { get } from 'node:http';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const healthPath = '/__byok-api__/healthz';

export function healthTarget(address = '127.0.0.1:3000') {
  const parts = /^(?:\[([^\]]+)\]|([\d.]+)):(\d+)$/.exec(address);
  const host = parts?.[1] ?? parts?.[2];
  const port = Number(parts?.[3]);
  if (!host || isIP(host) !== (parts[1] ? 6 : 4) || port > 65535) {
    throw new Error('CURSOR_LISTEN_ADDR must be an IP socket address, e.g. 127.0.0.1:3000 or [::1]:3000');
  }
  if (port === 0) throw new Error('dev:web readiness needs a fixed port, not port 0 assigned by the OS');
  if (host === '0.0.0.0') return { host: '127.0.0.1', port };
  // Detect every spelling of the IPv6 wildcard, without losing a real
  // link-local scope. A scoped address cannot be represented by a URL.
  if (parts[1] && new URL('http://[' + host.split('%')[0] + ']').hostname === '[::]') {
    return { host: '::1', port };
  }
  return { host, port };
}

function isReady(target) {
  return new Promise(done => {
    const req = get({ ...target, path: healthPath, agent: false, signal: AbortSignal.timeout(2000) }, res => {
      res.resume();
      done(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('error', () => done(false));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const target = healthTarget(process.env.CURSOR_LISTEN_ADDR);
    while (!await isReady(target)) await delay(250);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
