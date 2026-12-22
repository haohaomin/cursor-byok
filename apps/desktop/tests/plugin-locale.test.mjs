import assert from "node:assert/strict";
import { after, before, test } from "node:test";

let pluginText;
const originalWindow = globalThis.window;
before(async () => {
  globalThis.window = { location: new URL("http://127.0.0.1/") };
  ({ pluginText } = await import("../src/shared/api.ts"));
});
after(() => { globalThis.window = originalWindow; });

test("the requested region wins regardless of how the plugin capitalizes its tag", () => {
  assert.equal(pluginText({ "pt-PT": "Portugal", "pt-br": "Brasil" }, "pt-BR"), "Brasil");
  assert.equal(pluginText({ "ZH-TW": "臺灣", "ZH-cn": "大陆" }, "zh-CN"), "大陆");
  assert.equal(pluginText({ "en-GB": "UK", "EN-us": "US" }, "en-US"), "US");
});

test("the explicit spelling and existing same-language order remain stable", () => {
  assert.equal(pluginText({ "pt-br": "other", "pt-BR": "exact" }, "pt-BR"), "exact");
  assert.equal(pluginText({ "pt-PT": "first", pt: "second" }, "pt-BR"), "first");
  assert.equal(pluginText({ pt: "first", "pt-PT": "second" }, "pt-BR"), "first");
});

test("English fallback accepts differently cased tags before using the first entry", () => {
  assert.equal(pluginText({ fr: "français", EN: "generic", "eN-uS": "US" }, "ru-RU"), "US");
  assert.equal(pluginText({ fr: "français", EN: "English" }, "ru-RU"), "English");
  assert.equal(pluginText({ fr: "français", de: "Deutsch" }, "ru-RU"), "français");
  assert.equal(pluginText({}, "pt-BR"), "");
  assert.equal(pluginText("fixed", "pt-BR"), "fixed");
  assert.equal(pluginText(null, "pt-BR"), "");
});
