import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

const plugin = readFileSync(new URL("../plugins/static-i18n-plugin.ts", import.meta.url), "utf8");
const runtime = readFileSync(new URL("../src/i18n/runtime.ts", import.meta.url), "utf8");

// Exercise the actual pure scanner helpers with invented locale dictionaries,
// without loading Babel/Vite, reading real translations or writing a catalogue.
function part(first, last) {
  assert.equal(plugin.split(first).length, 2);
  assert.equal(plugin.split(last).length, 2);
  const start = plugin.indexOf(first), end = plugin.indexOf(last);
  assert.ok(end > start);
  return plugin.slice(start, end);
}
const definitions = part("function placeholderNames(", "\nfunction objectParameterNames(") +
  part("function mergeLocaleMessages(", "\nfunction walkSourceFiles(");
const makeScanner = new Function("path", "SOURCE_LOCALE", "SUPPORTED_LOCALES", "PLACEHOLDER_PATTERN",
  "readJSONFile", stripTypeScriptTypes(definitions) + "\nreturn { mergeLocaleMessages, validateTranslations };");
const runtimeBody = stripTypeScriptTypes(runtime.replace(/^import .*;\n/gm, "")).replaceAll("export function", "function");
const makeRuntime = new Function("zhCN", "enUS", "ptBR", "ruRU", runtimeBody + "\nreturn { setRuntimeLocale, t };");

const locales = ["zh-CN", "en-US", "pt-BR", "ru-RU"];
const targetLocales = locales.slice(1);
const id = "ordinary-fixture-id";
const plain = { source: "保存", kind: "text", placeholders: [], refs: [] };
const template = { source: "已保存 {count} 条", kind: "template", placeholders: ["count"], refs: [] };
const blankTexts = [" ", "\t\n", "\u00a0", "\u3000", " \u2028\t "];

function fixture(locale, value, entry = plain) {
  const dict = {
    "zh-CN": { [id]: entry.source },
    "en-US": { [id]: entry === template ? "Saved {count}" : "Save" },
    "pt-BR": { [id]: entry === template ? "Salvo {count}" : "Salvar" },
    "ru-RU": { [id]: entry === template ? "Сохранено {count}" : "Сохранить" },
  };
  if (value === undefined) delete dict[locale][id];
  else dict[locale][id] = value;
  const entries = { [id]: entry };
  const scanner = makeScanner(path, "zh-CN", locales, /\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
    filename => dict[path.basename(filename, ".json")]);
  const tr = makeRuntime(dict["zh-CN"], dict["en-US"], dict["pt-BR"], dict["ru-RU"]);
  tr.setRuntimeLocale(locale);
  return { dict, entries, scanner, tr, validate: complete => scanner.validateTranslations("/fictional/src", entries, complete) };
}

test("normal build rejects whitespace-only translations as missing", () => {
  for (const locale of targetLocales) for (const value of blankTexts) {
    const f = fixture(locale, value);
    assert.throws(() => f.validate(true), /缺少译文/, JSON.stringify({ locale, value }));
  }
});

test("scanner sync normalizes only blank or absent translations to the existing empty placeholder", () => {
  for (const locale of targetLocales) for (const value of [undefined, "", ...blankTexts]) {
    const f = fixture(locale, value);
    assert.doesNotThrow(() => f.validate(false));
    assert.equal(f.scanner.mergeLocaleMessages(f.dict[locale], f.entries, locale)[id], "", JSON.stringify({ locale, value }));
    // The source language always comes from the established source entry.
    assert.equal(f.scanner.mergeLocaleMessages({ [id]: " " }, f.entries, "zh-CN")[id], plain.source);
  }
});

test("runtime falls back to the actual source for whitespace-only translations", () => {
  for (const locale of targetLocales) for (const value of [undefined, "", ...blankTexts]) {
    const f = fixture(locale, value);
    assert.equal(f.tr.t(plain.source), plain.source, JSON.stringify({ locale, value }));
  }
});

test("ordinary missing/empty and intentionally padded visible translation controls", () => {
  for (const locale of targetLocales) {
    for (const value of [undefined, ""]) {
      const f = fixture(locale, value);
      assert.throws(() => f.validate(true), /缺少译文/);
      assert.doesNotThrow(() => f.validate(false));
      assert.equal(f.tr.t(plain.source), plain.source);
    }
    for (const value of ["Save", " Save ", "\tSave\n", "\u00a0Save\u00a0"]) {
      const f = fixture(locale, value);
      assert.doesNotThrow(() => f.validate(true));
      assert.doesNotThrow(() => f.validate(false));
      assert.equal(f.scanner.mergeLocaleMessages(f.dict[locale], f.entries, locale)[id], value);
      assert.equal(f.tr.t(plain.source), value);
      f.tr.setRuntimeLocale("zh-CN");
      assert.equal(f.tr.t(plain.source), plain.source);
    }
  }
});

test("template fallback preserves source interpolation and the scan placeholder contract", () => {
  for (const locale of targetLocales) for (const value of blankTexts) {
    const f = fixture(locale, value, template);
    assert.throws(() => f.validate(true), /缺少译文/);
    assert.doesNotThrow(() => f.validate(false));
    assert.equal(f.scanner.mergeLocaleMessages(f.dict[locale], f.entries, locale)[id], "");
    assert.equal(f.tr.t(template.source, { count: 3 }), "已保存 3 条");
  }
});

test("ordinary placeholder validation and exact visible spaces remain unchanged", () => {
  for (const locale of targetLocales) {
    for (const value of ["Saved {count}", " Saved {count} "]) {
      const f = fixture(locale, value, template);
      assert.doesNotThrow(() => f.validate(true));
      assert.doesNotThrow(() => f.validate(false));
      assert.equal(f.scanner.mergeLocaleMessages(f.dict[locale], f.entries, locale)[id], value);
      assert.equal(f.tr.t(template.source, { count: 3 }), value.replace("{count}", "3"));
    }
    for (const value of ["Saved", "Saved {other}", "Saved {count} {other}", "Saved {count} {count}"]) {
      const f = fixture(locale, value, template);
      assert.throws(() => f.validate(true), /占位符/);
      assert.throws(() => f.validate(false), /占位符/);
    }
  }
});
