import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

const plugin = readFileSync(new URL("../plugins/static-i18n-plugin.ts", import.meta.url), "utf8");
const runtime = readFileSync(new URL("../src/i18n/runtime.ts", import.meta.url), "utf8");

// Exercise the real buildStart hook and JSON synchronization in memory. Only
// collection of the already-parsed, static fixture catalogue is substituted.
function part(first, last) {
  assert.equal(plugin.split(first).length, 2);
  assert.equal(plugin.split(last).length, 2);
  const start = plugin.indexOf(first), end = plugin.indexOf(last);
  assert.ok(end > start);
  return plugin.slice(start, end);
}
const exportedPlugin = "export function staticI18nPlugin(";
assert.equal(plugin.split(exportedPlugin).length, 2);
const definitions = part("const SOURCE_LOCALE", "const RUNTIME_IMPORT") +
  part("function readJSONFile(", "\nfunction buildRef(") +
  part("function placeholderNames(", "\nfunction objectParameterNames(") +
  part("function mergeLocaleMessages(", "\nfunction walkSourceFiles(") +
  plugin.slice(plugin.indexOf("function syncCatalogFiles("), plugin.indexOf(exportedPlugin)) +
  plugin.slice(plugin.indexOf(exportedPlugin)).replace(exportedPlugin, "function staticI18nPlugin(");
const makePlugin = new Function("fs", "path", "process", "collectCatalog",
  stripTypeScriptTypes(definitions) + "\nreturn staticI18nPlugin();");
const runtimeBody = stripTypeScriptTypes(runtime.replace(/^import .*;\n/gm, "")).replaceAll("export function", "function");
const makeRuntime = new Function("zhCN", "enUS", "ptBR", "ruRU", runtimeBody + "\nreturn { setRuntimeLocale, t };");

const root = path.resolve("fictional-i18n-root");
const sourceRoot = path.join(root, "src");
const catalogFile = path.join(sourceRoot, "i18n", "generated", "catalog.json");
const localeFile = locale => path.join(sourceRoot, "i18n", "locales", locale + ".json");
const locales = ["zh-CN", "en-US", "pt-BR", "ru-RU"];
const idFor = source => createHash("sha256").update(source).digest("hex").slice(0, 16);
const plain = "保存项目";
const template = "已保存 {count} 条";
const plainId = idFor(plain);
const templateId = idFor(template);
const unused = "旧项目";
const unusedId = idFor(unused);
const entry = (source, placeholders) => ({
  source, kind: placeholders.length ? "template" : "text", placeholders, refs: [],
});
const entries = {
  [plainId]: entry(plain, []),
  [templateId]: entry(template, ["count"]),
};

function fixture() {
  const translations = {
    "zh-CN": { [plainId]: plain, [templateId]: template },
    "en-US": { [plainId]: "Save project", [templateId]: "Saved {count}" },
    "pt-BR": { [plainId]: "Salvar projeto", [templateId]: "Salvo {count}" },
    "ru-RU": { [plainId]: "Сохранить проект", [templateId]: "Сохранено {count}" },
  };
  const files = new Map();
  const writes = [];
  const json = value => JSON.stringify(value, null, 2) + "\n";
  const read = file => JSON.parse(files.get(file));
  for (const locale of locales) files.set(localeFile(locale), json(translations[locale]));
  files.set(catalogFile, json({ entries }));
  const mockFS = {
    existsSync: file => files.has(file),
    readFileSync(file, encoding) {
      assert.equal(encoding, "utf8");
      assert.ok(files.has(file), file);
      return files.get(file);
    },
    mkdirSync() {},
    writeFileSync(file, value) { writes.push(file); files.set(file, value); },
  };
  const build = scan => {
    const scanner = makePlugin(mockFS, path, {
      cwd: () => root, argv: ["node", "vite", ...(scan ? ["--scan"] : [])], env: {},
    }, () => ({ entries }));
    scanner.configResolved({ root });
    scanner.buildStart();
  };
  const edit = (locale, action) => {
    const original = read(localeFile(locale));
    action(original);
    files.set(localeFile(locale), json(original));
  };
  const readTranslations = () => locales.map(locale => read(localeFile(locale)));
  const render = () => {
    const tr = makeRuntime(...readTranslations());
    return locales.map(locale => {
      tr.setRuntimeLocale(locale);
      return [tr.t(plain), tr.t(template, { count: 3 })];
    });
  };
  return { files, writes, read, build, edit, render, readTranslations };
}

const expected = [
  [plain, "已保存 3 条"],
  ["Save project", "Saved 3"],
  ["Salvar projeto", "Salvo 3"],
  ["Сохранить проект", "Сохранено 3"],
];
const sourceError = id => error => {
  const message = String(error.message);
  return message.includes("zh-CN.json:" + id) && message.includes("npm run i18n:scan");
};

test("a matching generated source and complete target translations build and render unchanged", () => {
  const f = fixture(), before = [...f.files];
  assert.doesNotThrow(() => f.build(false));
  assert.deepEqual([...f.files], before);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.render(), expected);
});

test("normal build rejects a missing active generated source ID even with all target translations", () => {
  for (const id of [plainId, templateId]) {
    const f = fixture();
    f.edit("zh-CN", dictionary => delete dictionary[id]);
    const actual = f.render();
    const index = id === plainId ? 0 : 1;
    // The source remains usable, but all three non-source locales lose this translation.
    assert.ok(actual.every(row => row[index] === expected[0][index]));
    assert.ok(actual.slice(1).every((row, i) => row[1 - index] === expected[i + 1][1 - index]));
    const before = [...f.files];
    assert.throws(() => f.build(false), sourceError(id));
    assert.deepEqual([...f.files], before);
    assert.deepEqual(f.writes, []);
  }
});

test("normal build rejects a mismatched active generated source text", () => {
  for (const [id, value] of [[plainId, "保存文件"], [templateId, "已保存 {number} 条"]]) {
    const f = fixture();
    f.edit("zh-CN", dictionary => { dictionary[id] = value; });
    const index = id === plainId ? 0 : 1;
    assert.ok(f.render().every(row => row[index] === expected[0][index]));
    assert.throws(() => f.build(false), sourceError(id));
    assert.deepEqual(f.writes, []);
  }
});

test("scan regenerates the source dictionary before validation and preserves valid target strings", () => {
  const f = fixture();
  f.edit("zh-CN", dictionary => { delete dictionary[plainId]; dictionary[templateId] = "已保存 {number} 条"; });
  f.edit("en-US", dictionary => { dictionary[plainId] = " Save project "; });
  const nonSource = f.readTranslations().slice(1);
  assert.doesNotThrow(() => f.build(true));
  assert.deepEqual(f.read(localeFile("zh-CN")), { [plainId]: plain, [templateId]: template });
  assert.deepEqual(f.readTranslations().slice(1), nonSource);
  assert.deepEqual(f.read(catalogFile), { entries });
  assert.deepEqual(f.writes, [catalogFile, ...locales.map(localeFile)]);
  assert.doesNotThrow(() => f.build(false));
  const restored = f.render();
  assert.deepEqual(restored, expected.map((row, i) => i === 1 ? [" Save project ", row[1]] : row));
});

test("missing target remains a scan placeholder and normal validation still rejects it", () => {
  const f = fixture();
  f.edit("pt-BR", dictionary => delete dictionary[templateId]);
  assert.throws(() => f.build(false), /缺少译文/);
  assert.doesNotThrow(() => f.build(true));
  assert.equal(f.read(localeFile("pt-BR"))[templateId], "");
  assert.throws(() => f.build(false), /缺少译文/);
});

test("nonblank missing, duplicate or wrong named parameters still fail", () => {
  for (const translation of ["Saved", "Saved {other}", "Saved {count} {count}"]) {
    const f = fixture();
    f.edit("en-US", dictionary => { dictionary[templateId] = translation; });
    assert.throws(() => f.build(false), /占位符/);
  }
});

test("unrelated stale source entries are not newly rejected; existing scan owns removal", () => {
  const f = fixture();
  f.edit("zh-CN", dictionary => { dictionary[unusedId] = unused; });
  f.edit("en-US", dictionary => { dictionary[unusedId] = "Old project"; });
  assert.doesNotThrow(() => f.build(false));
  assert.deepEqual(f.render(), expected);
  assert.equal(f.read(localeFile("zh-CN"))[unusedId], unused);
  assert.doesNotThrow(() => f.build(true));
  assert.ok(!Object.hasOwn(f.read(localeFile("zh-CN")), unusedId));
  assert.ok(!Object.hasOwn(f.read(localeFile("en-US")), unusedId));
  assert.deepEqual(f.render(), expected);
});
