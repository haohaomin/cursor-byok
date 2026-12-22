import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function readOptions(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith("--") || value === undefined) {
      throw new Error(`invalid argument near ${name ?? "end of command"}`);
    }
    options.set(name.slice(2), value);
  }
  return options;
}

function required(options, name) {
  const value = options.get(name)?.trim();
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

export function normalizeTauriUpdate(manifest, release, repository, version) {
  if (manifest.version !== version) {
    throw new Error(
      `updater manifest version ${manifest.version ?? "is missing"}; expected ${version}`,
    );
  }
  if (release.tag_name !== `v${version}`) {
    throw new Error(
      `GitHub release tag ${release.tag_name ?? "is missing"}; expected v${version}`,
    );
  }
  if (!manifest.platforms || typeof manifest.platforms !== "object") {
    throw new Error("updater manifest has no platforms");
  }

  const assetsBySourceUrl = new Map();
  for (const asset of release.assets ?? []) {
    if (!asset?.id || !asset?.name) continue;
    const publicUrl = `https://github.com/${repository}/releases/download/v${version}/${encodeURIComponent(asset.name)}`;
    const source = { asset, publicUrl };
    assetsBySourceUrl.set(publicUrl, source);
    assetsBySourceUrl.set(
      `https://api.github.com/repos/${repository}/releases/assets/${asset.id}`,
      source,
    );
    if (asset.browser_download_url) {
      assetsBySourceUrl.set(asset.browser_download_url, source);
    }
  }

  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    if (typeof entry?.signature !== "string" || !entry.signature.trim() || !entry.url) {
      throw new Error(`updater platform ${platform} is missing its URL or signature`);
    }
    const source = assetsBySourceUrl.get(entry.url);
    if (!source) {
      throw new Error(`updater platform ${platform} references an unknown release asset`);
    }
    const { asset, publicUrl } = source;
    if (asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
      throw new Error(`updater platform ${platform} requires an uploaded, non-empty asset: ${asset.name}`);
    }
    entry.url = publicUrl;
  }

  return manifest;
}

const platformEntries = {
  "linux-x86_64": ["linux-x86_64", "linux-x86_64-appimage", "linux-x86_64-deb", "linux-x86_64-rpm"],
  "windows-x86_64": ["windows-x86_64", "windows-x86_64-nsis"],
  "macos-aarch64": ["darwin-aarch64", "darwin-aarch64-app"],
  "macos-x86_64": ["darwin-x86_64", "darwin-x86_64-app"],
};
const buildPlatforms = Object.keys(platformEntries);

export function mergeTauriUpdates(manifests, release, repository, version) {
  if (manifests.length !== buildPlatforms.length) throw new Error("Expected four platform manifests");
  if (release.draft !== true || release.prerelease !== false) throw new Error("Expected a normal release draft");
  const platforms = {};
  for (const [index, manifest] of manifests.entries()) {
    // Other entries were inherited from a shared release and can be stale after a job retry.
    const ownedEntries = Object.fromEntries(platformEntries[buildPlatforms[index]].map(platform => {
      const entry = manifest.platforms?.[platform];
      if (!entry) throw new Error(`Missing updater platform ${platform}`);
      return [platform, structuredClone(entry)];
    }));
    const normalized = normalizeTauriUpdate({ ...manifest, platforms: ownedEntries }, release, repository, version);
    Object.assign(platforms, normalized.platforms);
  }
  return { ...manifests[0], platforms };
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  const manifestsDir = resolve(required(options, "manifests-dir"));
  const outputPath = resolve(required(options, "output"));
  const releasePath = resolve(required(options, "release"));
  const repository = required(options, "repository");
  const version = required(options, "version").replace(/^v/, "");

  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error(`invalid GitHub repository: ${repository}`);
  }
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`invalid semantic version: ${version}`);
  }

  const manifests = await Promise.all(buildPlatforms.map(async platform =>
    JSON.parse(await readFile(join(manifestsDir, `tauri-update-${platform}`, "latest.json"), "utf8"))
  ));
  const release = JSON.parse(await readFile(releasePath, "utf8"));
  const normalized = mergeTauriUpdates(
    manifests,
    release,
    repository,
    version,
  );
  await writeFile(outputPath, `${JSON.stringify(normalized, null, 2)}\n`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
