// Cursor 3.34.8 Desktop. Isolate the two Open Chat actions reached by the Cmd+K redirect.
// The UI services record requests only. This does not launch an editor or submit a message.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const file = process.argv[2] ?? "/Applications/Cursor.app/Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js";
const source = readFileSync(file, "utf8");
assert.equal(createHash("sha256").update(source).digest("hex"),
  "73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9");
const chat = "aichat.newchataction", open = "composer.startComposerPrompt2";
assert(source.includes('T_t="' + chat + '"') && source.includes(",dkt=T_t,"));
assert(source.includes('_Le="' + open + '"'));

function action(name) {
  const start = source.indexOf(name + "=class extends Pe{");
  const end = source.indexOf(";F([hr(", start);
  assert(start > 0 && end > start && end - start < 4500);
  return source.slice(start + name.length + 1, end);
}
const actions = "[" + action("ned") + "," + action("YZc") + "]";
if (process.argv[3]) writeFileSync(join(process.argv[3], "open-chat.js"), actions, { flag: "wx" });
const keys = "xi ic Ep ir Kv Pge Fb Gy DB ah Yt Pr pi nc".split(" ");
const [Chat, Open] = vm.runInNewContext(actions, {
  ...Object.fromEntries(keys.map(k => [k, k])),
  Pe: class { constructor(config) { this.id = config.id; } },
  dkt: chat, _Le: open, _Zs: 1, z: { not: key => !key }, Bb: { key: "glass" },
  h5: () => false,
}, { timeout: 1000 });
const trigger = new Chat(), handler = new Open();
assert.equal(trigger.id, chat);
assert.equal(handler.id, open);

async function check({ showing, selected, terminal, focused = false, other = false }, expected) {
  const calls = [];
  const context = { selections: selected ? [{}] : [], terminalSelections: terminal ? [{}] : [] };
  const services = {
    xi: { isGlass: false },
    ic: {
      isComposerConversationEmpty: () => false,
      openComposer: (id, opts) => calls.push([id, opts.insertSelection]),
    },
    Ep: {
      isFocused: () => focused, isPrevBubbleFocused: () => false, isShowing: () => showing,
      getComposerLocation: () => "pane", getDefaultLocation: () => "pane",
      hideAndBlur: id => calls.push([id, "hide"]),
    },
    ir: {
      selectedComposerId: "current", selectedComposerIds: other ? ["other"] : ["current"],
      getComposerDataIfLoaded: () => ({ context }), getHandleIfLoaded: () => ({}),
      getComposerData: () => ({ context }),
    },
    Kv: { getComposerUnifiedMode: () => "agent" },
    Fb: { bcIdForThisWindow: () => undefined },
    Gy: { data: {} },
    Pr: { trackEvent: () => {} },
    Yt: { executeCommand(id, ...args) {
      assert.equal(id, open);
      running = handler.run(host, ...args);
    } },
  };
  const host = { get: key => services[key] };
  let running;
  await trigger.run(host);
  await running;
  assert.deepEqual(calls, [["current", expected]]);
}

for (const showing of [true, false]) {
  await check({ showing }, true);
  await check({ showing, selected: true }, showing);
  await check({ showing, terminal: true }, showing);
  await check({ showing, selected: true, terminal: true }, showing);
}
await check({ showing: false, selected: true, other: true }, true);
await check({ showing: true, focused: true }, "hide");
console.log("Desktop: 10 Open Chat cases passed, including retained selections and focus");
