// Read only Cursor 3.34.8. Run just the shortcut registration with stubbed services.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const workbench = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench";
const redirect = "cursor.cmdK.redirectToChat";
const chat = "aichat.newchataction";
const aliases = ["cursorai.action.generateInTerminal", "aipopup.action.modal.generate"];
const hashes = {
  desktop: "73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9",
  glass: "a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b",
};
for (const [flavor, hash] of Object.entries(hashes)) {
  const source = readFileSync(join(workbench, `workbench.${flavor}.main.js`), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"), hash);
  const desktop = flavor === "desktop";
  const start = source.lastIndexOf("var ", source.indexOf('"cmdKRedirectToChat.toastShown"'));
  const end = source.indexOf(";", source.indexOf(".registerCommand(", start));
  assert(start > 0 && end - start > 0 && end - start < 1000);
  const snippet = source.slice(start, end + 1);
  // Optionally retain only the two isolated fragments for local static analysis.
  if (process.argv[3]) writeFileSync(join(process.argv[3], flavor + ".js"), snippet, { flag: "wx" });
  const symbols = desktop
    ? { Vei: redirect, T_t: chat, Non: aliases[0], Txs: aliases[1] }
    : { oZn: redirect, ben: chat, UDs: aliases[0], YJa: aliases[1] };
  for (const [id, value] of Object.entries(symbols)) assert(source.includes(id + '="' + value + '"'));
  assert(source.includes(desktop ? 'Bb=new $e("isGlass"' : '_k=new Dt("isGlass"'));
  for (const [id, focus] of [[desktop ? "Mt" : "Cn", "editorFocus"], [desktop ? "ji" : "Vi", "terminalFocus"]]) {
    const at = source.indexOf('"' + focus + '"');
    assert(at > 0 && source.slice(at, at + 5000).includes(`(${id}||(${id}={}))`));
  }
  for (const isMac of [false, true]) {
    const handlers = new Map(), calls = [], notices = [], stored = new Map();
    const host = {
      get: () => host,
      getBoolean: key => stored.get(key),
      store: (key, value) => stored.set(key, value),
      notify: item => notices.push(item.message),
      executeCommand: id => id === chat ? calls.push(id) : handlers.get(id)(host),
      registerCommand: (id, run) => handlers.set(id, run),
    };
    const register = Action => {
      const action = new Action();
      handlers.set(action.id, obj => action.run(obj));
      const [plain, shift] = action.keybinding;
      assert.equal(plain.primary, 5);
      assert.equal(shift.primary, 7);
      for (const glass of [false, true]) for (const editor of [false, true]) for (const terminal of [false, true]) {
        const state = { glass, editor, terminal };
        assert.equal(plain.when(state), !glass && (editor || terminal));
        assert.equal(shift.when(state), !glass && editor);
      }
    };
    class Action { constructor(config) { Object.assign(this, config); } }
    const expr = {
      and: (a,b) => state => a(state) && b(state),
      or: (a,b) => state => a(state) || b(state),
      not: key => state => !state[key],
    };
    // Bind the minified symbols by role. Both bundles register the same action.
    const glassKey = { key: "glass" };
    const editor = { focus: state => state.editor };
    const terminal = { focus: state => state.terminal };
    const modifiers = { CtrlCmd: 1, Shift: 2 };
    const keys = { KeyK: 4 };
    const title = (_id, text) => text;
    const notice = (_id, _text, key) => key;
    const bindings = desktop ? {
      Pe: Action, ye: register, Ri: host, z: expr, Bb: glassKey, Mt: editor, ji: terminal,
      re: modifiers, X: keys, Pi: isMac, Yt: {}, pi: {}, Et: {}, hi: { Info: 1 }, se: title, v: notice,
    } : {
      Lt: Action, kt: register, _s: host, He: expr, _k: glassKey, Cn: editor, Vi: terminal,
      Ue: modifiers, Ee: keys, Ri: isMac, _i: {}, Yi: {}, vn: {}, Jt: { Info: 1 }, st: title, E: notice,
    };
    vm.runInNewContext(snippet, { ...symbols, ...bindings }, { timeout: 1000 });
    for (const id of [redirect, ...aliases]) await host.executeCommand(id);
    assert.deepEqual(calls, [chat, chat, chat]);
    assert.deepEqual(notices, [isMac ? "Cmd" : "Ctrl"]);
  }
  console.log(flavor, "passed: 6 dispatches, 8 focus combinations per shortcut, one notice per platform");
}
