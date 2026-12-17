// Run only the installed Cursor 3.34.8 fence parser and its header callback.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const directory = process.argv[2] ?? '/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench'
function extract(file, digest, from, to) {
  const source = readFileSync(directory + '/' + file, 'utf8')
  assert.equal(createHash('sha256').update(source).digest('hex'), digest)
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  assert(start >= 0 && end > start && end - start < 5000)
  return source.slice(start, end)
}

const parser = extract('workbench.anysphere-ui.js',
  '35a0cd411b63c9a93ceaab17e2e781971f517d4ff4ecb64f3063351a96da640d',
  'function jL(t){const e=t.trim();', 'var X4i=q({"parse-fence-header.ts"')
const view = extract('workbench.glass.main.js',
  'a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b',
  'function q$_({codeProps:', 'var z$_=D({"ComposerTranscriptCodeBlock.react.js"')
const selection = extract('workbench.glass.main.js',
  'a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b',
  'function SAn(t){if(t?.startLine', 'function Lz_(t)')
const hooks = {
  V$_: () => [0, () => {}], $$_: () => ({}), j$_: () => {}, W$_: fn => fn,
  aRh: (_, props) => props, fHl: 'CodeBlock',
}
const { parse, render, select } = runInNewContext(parser + view + selection + ';({parse: K4i, render: q$_, select: SAn})', hooks, { timeout: 1000 })

function click(header) {
  const parsed = parse(header)
  const calls = []
  const result = render({
    codeProps: { ...parsed, children: 'return 0;' },
    onOpenFile: (path, range) => {
      const lines = select(range)
      assert.equal(lines.startColumn, 1)
      assert.equal(lines.endColumn, Number.MAX_SAFE_INTEGER)
      calls.push([path, lines.startLineNumber, lines.endLineNumber])
    },
  })
  result.children.onHeaderClick?.()
  console.log(header, calls)
  return calls
}

for (const file of ['app/components/Todo.tsx', 'src/核心.cpp', 'src/helper test.cpp', '/home/project/src/main.cpp']) {
  assert.deepEqual(click('12:15:' + file), [[file, 12, 15]])
}
for (const file of ['C:\\repo\\src\\main.cpp', 'C:/repo/src/main.cpp', 'file:///home/project/src/main.cpp',
  'vscode-remote://ssh-remote+host/home/project/src/main.cpp']) {
  assert.deepEqual(click('12:15:' + file), [])
}
assert.deepEqual(click('12:15:src/a!b.cpp'), [['src/a', 12, 15]])
