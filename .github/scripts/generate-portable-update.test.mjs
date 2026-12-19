import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePortableUpdate } from "./generate-portable-update.mjs";

test("generates a signed Windows portable updater manifest", () => {
  const manifest = generatePortableUpdate({
    version: "v1.2.3-beta.1",
    repository: "owner/repository",
    assetName: "cursor-byok-1.2.3-beta.1-windows-amd64.zip",
    signature: "signed-payload\n",
  });

  assert.equal(manifest.version, "1.2.3-beta.1");
  assert.deepEqual(Object.keys(manifest.platforms), ["windows-x86_64"]);
  assert.equal(manifest.platforms["windows-x86_64"].signature, "signed-payload");
  assert.equal(
    manifest.platforms["windows-x86_64"].url,
    "https://github.com/owner/repository/releases/download/v1.2.3-beta.1/cursor-byok-1.2.3-beta.1-windows-amd64.zip",
  );
});

test("rejects invalid inputs", () => {
  assert.throws(() => generatePortableUpdate({
    version: "latest",
    repository: "owner/repository",
    assetName: "update.zip",
    signature: "signature",
  }), /semantic version/);
  assert.throws(() => generatePortableUpdate({
    version: "1.2.3",
    repository: "owner/repository",
    assetName: "../update.zip",
    signature: "signature",
  }), /file name/);
  assert.throws(() => generatePortableUpdate({
    version: "1.2.3",
    repository: "owner/repository",
    assetName: "update.zip",
    signature: " ",
  }), /signature/);
});

test("a linked release-tools directory runs the portable manifest CLI", t => {
  const dir = mkdtempSync(join(tmpdir(), "portable-manifest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tools = join(dir, "linked tools");
  symlinkSync(dirname(fileURLToPath(import.meta.url)), tools, "junction");
  const cli = join(tools, "generate-portable-update.mjs");
  const direct = fileURLToPath(new URL("./generate-portable-update.mjs", import.meta.url));
  const sig = join(dir, "asset.sig");
  writeFileSync(sig, "fixture-only\n");

  for (const [name, entry] of [
    ["direct", [direct]], ["linked", [cli]], ["preserved", ["--preserve-symlinks-main", cli]],
  ]) {
    const output = join(dir, name + "-latest.json");
    execFileSync(process.execPath, [...entry, "--version", "1.2.3", "--repository", "owner/repo",
      "--asset", "fixture.zip", "--signature", sig, "--output", output]);
    const { version, platforms } = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(version, "1.2.3");
    assert.deepEqual(platforms["windows-x86_64"], {
      signature: "fixture-only",
      url: "https://github.com/owner/repo/releases/download/v1.2.3/fixture.zip",
    });
  }
  const invalid = spawnSync(process.execPath, [cli], { encoding: "utf8" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--version is required/);
});

test("importing the generator from stdin does not run the CLI", () => {
  const url = new URL("./generate-portable-update.mjs", import.meta.url).href;
  const output = execFileSync(process.execPath, ["--input-type=module", "-"], {
    input: 'import { generatePortableUpdate } from ' + JSON.stringify(url) + '; console.log(typeof generatePortableUpdate);',
    encoding: "utf8",
  });
  assert.equal(output.trim(), "function");
});
