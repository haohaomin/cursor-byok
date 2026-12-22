import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const makefile = fileURLToPath(new URL("../../Makefile", import.meta.url));
const defaultKey = ".tauri/cursor-byok.local.key";
const env = { ...process.env, MAKEFLAGS: "", GNUMAKEFLAGS: "", MFLAGS: "" };
const probe = spawnSync("make", ["--version"], { encoding: "utf8", env });
const skip = probe.status !== 0 || !probe.stdout?.startsWith("GNU Make")
  ? "GNU Make is required for the dry run"
  : false;

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "cursor-byok-make-"));
  const cwd = join(root, "Cursor BYOK checkout");
  mkdirSync(cwd);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, cwd };
}

function plan(cwd, platform, override) {
  const args = ["--no-print-directory", "--dry-run", "--file", makefile, "OS=" + platform];
  if (override !== undefined) args.push("LOCAL_TAURI_SIGNING_KEY=" + override);
  const out = spawnSync("make", [...args, "build-desktop"], { cwd, env, encoding: "utf8" });
  assert.equal(out.status, 0, out.error?.message ?? out.stderr);
  return out.stdout.trim().split(/\r?\n/);
}

function assertKeyPlan(lines, platform, key, generate = true) {
  const signer = lines.filter((line) => line.includes(" signer generate "));
  assert.equal(signer.length, generate ? 1 : 0, "a missing key must schedule one signer command");
  if (generate) {
    const quote = platform === "Windows_NT" ? "'" : '"';
    assert.ok(signer[0].includes("--write-keys " + quote + key + quote), signer[0]);
  }
  const build = lines.at(-1);
  assert.ok(build.includes('"' + key + '"'), build);
  assert.match(build, /require\((['"])node:path\1\)\.resolve\(process\.argv\[1\]\)/);
}

for (const platform of ["Linux", "Windows_NT"]) {
  test(platform + ": the default signing key works in plain and spaced checkouts", { skip }, (t) => {
    const { root, cwd } = checkout(t);
    assertKeyPlan(plan(cwd, platform), platform, defaultKey);
    assertKeyPlan(plan(root, platform), platform, defaultKey);
  });

  test(platform + ": relative and absolute overrides with spaces remain one path", { skip }, (t) => {
    const { root, cwd } = checkout(t);
    const relative = "Other Keys/desktop signer.key";
    const absolute = join(root, relative).replaceAll("\\", "/");
    assertKeyPlan(plan(cwd, platform, relative), platform, relative);
    assertKeyPlan(plan(cwd, platform, absolute), platform, absolute);
  });

  test(platform + ": an existing key is reused without generating another", { skip }, (t) => {
    const { cwd } = checkout(t);
    const path = join(cwd, defaultKey);
    mkdirSync(dirname(path));
    writeFileSync(path, "dry-run fixture, not a signing key\n");
    assertKeyPlan(plan(cwd, platform), platform, defaultKey, false);
  });
}

test("the Windows recipe treats a drive-letter override as one Make prerequisite", { skip }, (t) => {
  const { cwd } = checkout(t);
  const key = "C:/Custom Keys/desktop signer.key";
  assertKeyPlan(plan(cwd, "Windows_NT", key), "Windows_NT", key);
});
