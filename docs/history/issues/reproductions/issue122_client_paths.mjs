// Isolate Cursor 3.34.8's executor path module. No app startup, account or real file writes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

const input = process.argv[2] ?? '/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-exec/dist/main.js'
const source = readFileSync(input, 'utf8')
assert.equal(createHash('sha256').update(source).digest('hex'),
  'daa80be2a1a5ba89895b7041fa9d3ee8077021891d5b3a53fdba5ca9c856c873')
const start = source.indexOf('68388(e,t,r){')
const end = source.indexOf('},65716(e,t,r)', start)
assert(start > 0 && end > start)
const moduleSource = source.slice(start, end + 1)

function pathModule(platform) {
  const api = {}
  const libs = {
    51455: {},
    48161: { homedir: () => '/home/demo' },
    76760: platform === 'win32' ? path.win32 : path.posix,
    73136: { fileURLToPath: url => fileURLToPath(url, { windows: platform === 'win32' }) },
  }
  const loader = id => libs[id]
  loader.d = (obj, getters) => {
    if (Array.isArray(getters)) return
    for (const [key, get] of Object.entries(getters)) Object.defineProperty(obj, key, { get })
  }
  runInNewContext('({' + moduleSource + '})[68388]({},api,loader)', {
    process: { platform }, api, loader,
  }, { timeout: 1000 })
  return api
}

for (const platform of ['linux', 'win32']) {
  const windows = platform === 'win32'
  const client = pathModule(platform)
  const root = windows ? 'C:\\my project' : '/home/my project'
  const expected = windows ? 'C:\\my project\\design\\合集 1\\icon.png' : '/home/my project/design/合集 1/icon.png'
  const uriPath = (windows ? '/C:/my%20project' : '/home/my%20project') + '/design/%E5%90%88%E9%9B%86%201/icon.png'
  const before = client.o1('vscode-remote://ssh-remote+host' + uriPath, root)
  assert.notEqual(before, expected)
  assert.match(before, /vscode-remote:/)
  assert.equal(client.o1('file://' + uriPath, root), expected)
  assert.equal(client.o1(expected, root), expected)
  assert.equal(client.BJ(expected, root), true)
  assert.equal(client.BJ(expected, root + '-other'), false)
  console.log({ platform, before, expected })
}
