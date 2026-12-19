import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { compile } = require("sass");
const stylesheet = new URL("../src/features/plugins/PluginManagementPage.module.scss", import.meta.url);
const layers = [
  ["SCSS", readFileSync(stylesheet, "utf8")],
  ["compiled CSS", compile(fileURLToPath(stylesheet), { style: "expanded" }).css],
];

test("ordinary plugin runtime progress retains the stripe animation and width transition", () => {
  for (const [layer, text] of layers) {
    const base = text.match(/^\.progressFill\s*\{([^{}]+)\}/m)?.[1];
    assert.ok(base, layer + " has a default progress fill");
    assert.match(base, /\banimation:\s*progress-stripes\s+0\.7s\s+linear\s+infinite\s*;/);
    assert.match(base, /\btransition:\s*width\s+160ms\s+ease\s*;/);
    assert.match(text, /@keyframes\s+progress-stripes\s*\{/);
  }
});

test("the reduced-motion rule disables both effects only on the progress fill", () => {
  for (const [layer, text] of layers) {
    const reduced = [...text.matchAll(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g)];
    assert.equal(reduced.length, 1, layer + " has one scoped reduced-motion query");
    const query = text.slice(reduced[0].index + reduced[0][0].length);
    const body = query.match(/^\s*\{\s*\.progressFill\s*\{([^{}]+)\}\s*\}/)?.[1];
    assert.ok(body, layer + " override must target only the progress fill");
    assert.deepEqual(body.split(";").map(declaration => declaration.trim()).filter(Boolean).sort(),
      ["animation: none", "transition: none"]);
  }
});
