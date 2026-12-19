import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfigFromFile } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const configPath = fileURLToPath(new URL("../vite.config.ts", import.meta.url));
const { config } = await loadConfigFromFile({ command: "build", mode: "production" }, configPath, root);
const plugin = config.plugins.flat(Infinity).find((entry) => entry?.name === "cursor-byok-static-i18n");
plugin.configResolved({ root });
const transform = (source) => plugin.transform(source, `${root}src/fixture.tsx`);

// The development inspector records JSX start locations from this transformed source.
function tagLocations(code) {
  return [...code.matchAll(/<(section|button)\b/g)].map(({ index, 1: tag }) => {
    const prefix = code.slice(0, index).split("\n");
    return [tag, prefix.length, prefix.at(-1).length + 1];
  });
}

test("localization preserves JSX line and column for the editor inspector", () => {
  const source = 'export const row = (\n  <section title={t("标题")}><button>{t("保存")}</button></section>\n);';
  assert.deepEqual(tagLocations(transform(source).code), tagLocations(source));
});

test("the transformed module resolves the global translator even before a trailing comment", async () => {
  const source = 'export const label = t("保存"); // no final newline';
  const mock = 'data:text/javascript,' + encodeURIComponent('export const t = (s) => "translated:" + s;');
  const code = transform(source).code.replace('/src/i18n/runtime', mock);
  const { label } = await import('data:text/javascript,' + encodeURIComponent(code));
  assert.equal(label, 'translated:保存');
  assert.equal(transform('export const n = 1;'), null);
  assert.throws(() => transform('function f(t) { return t("保存"); }'), /保留全局函数/);
});
