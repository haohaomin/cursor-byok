import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { parse } from "@babel/parser";
import { createElement, Fragment, useId, useRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite";

const source = new URL("../src/", import.meta.url);
async function load(path, name) {
  const input = await readFile(new URL(path, source), "utf8");
  const { program } = parse(input, { sourceType: "module", plugins: ["typescript", "jsx"] });
  const node = program.body.map(node => node.type === "ExportNamedDeclaration" ? node.declaration : node)
    .find(node => node?.type === "FunctionDeclaration" && node.id?.name === name);
  assert.ok(node, "Expected component " + name);
  const { code } = await transformWithOxc(input.slice(node.start, node.end) + "\nresult = " + name + ";",
    "plugin-logo-fixture.tsx", { jsx: { runtime: "classic", pragma: "React.createElement", pragmaFrag: "React.Fragment" } });
  const compiled = new vm.Script(code);
  return (lang, extra = {}) => {
    const realm = vm.createContext({
      React: { createElement, Fragment }, styles, useId, useRef, useState, useEffect: denied,
      useI18n: () => ({ locale: lang }), useAppStore: () => ({ ports: { service_port: 0 }, pluginBatches: new Map() }), useMessage: () => denied,
      t: (key, params = {}) => (lang === "en-US" && key === "对话图片" ? "Conversation image" : key)
        .replace(/\{(\w+)\}/g, (_whole, token) => String(params[token])),
      pluginText: value => value,
      Card: ({ children, ...props }) => createElement("article", props, children),
      Button: ({ children, ...props }) => createElement("button", props, children),
      TruncatedButton: ({ label }) => createElement("button", {}, label),
      ActionMenu: denied, PluginBatchAction: denied, IconifyIcon: denied,
      result: undefined, ...extra,
    });
    compiled.runInContext(realm, { timeout: 500 });
    return realm.result;
  };
}

const styles = new Proxy({}, { get: (_object, key) => String(key) });
const denied = () => assert.fail("The static mock must never invoke a real side effect");
const inertImage = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>',
);
const [loadCard, loadGallery, loadIcon] = await Promise.all([
  load("features/plugins/PluginManagementPage.tsx", "PluginCard"),
  load("features/calls/ConversationImages.tsx", "ConversationImages"),
  load("shared/ui/Icon.tsx", "Icon"),
]);

function imageAlt(markup) {
  const images = [...markup.matchAll(/<img\b[^>]*>/g)];
  assert.equal(images.length, 1);
  return images[0][0].match(/\balt="([^"]*)"/)?.[1];
}

for (const [locale, providers, expectedSubtitle] of [
  ["zh-CN", [], "fake.decorative.card"],
  ["en-US", [{ configured: true, models: [], hasModels: true, displayName: "Mock provider" }], "Mock provider"],
]) {
  test(locale + ": the logo duplicates no content; its alt is empty while the name remains visible", () => {
    const PluginCard = loadCard(locale);
    const plugin = { id: "fake.decorative.card", name: "Named synthetic plugin", providers,
      resources: [], version: "", author: null, icon: inertImage };
    const markup = renderToStaticMarkup(createElement(PluginCard, { plugin, onOpen: denied }));
    assert.ok(markup.includes('class="pluginName">Named synthetic plugin</span>'));
    assert.ok(markup.includes('class="pluginId">' + expectedSubtitle + "</span>"));
    assert.ok(markup.includes('src="' + inertImage + '"'));
    assert.equal(imageAlt(markup), "", "The adjacent text names the plugin, not its logo");
  });
}

test("the meaningful conversation image keeps a nonempty alternative name", () => {
  for (const [locale, expected] of [["zh-CN", "对话图片"], ["en-US", "Conversation image"]]) {
    let hook = 0;
    const ConversationImages = loadGallery(locale, {
      useState: initial => [hook++ === 0 ? [7] : initial, denied],
      useEffect: () => {},
      api: { generatedImages: denied, generatedImageUrl: () => inertImage, generatedArchiveUrl: () => "#inert" },
    });
    const markup = renderToStaticMarkup(createElement(ConversationImages, { callId: "synthetic-never-fetched" }));
    assert.equal(imageAlt(markup), expected);
    assert.ok(markup.includes('aria-label="' + expected + '"'));
  }
});

test("the shared decorative image icon keeps its own existing semantics", () => {
  const Icon = loadIcon("en-US");
  const markup = renderToStaticMarkup(createElement(Icon, { src: inertImage }));
  assert.ok(markup.includes('aria-hidden="true"'));
  assert.equal(imageAlt(markup), "");
});
