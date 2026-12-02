import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeTauriUpdates } from './normalize-tauri-update.mjs';

function fixture() {
  const groups = [
    ['linux-x86_64', 'linux-x86_64-appimage', 'linux-x86_64-deb', 'linux-x86_64-rpm'],
    ['windows-x86_64', 'windows-x86_64-nsis'],
    ['darwin-aarch64', 'darwin-aarch64-app'],
    ['darwin-x86_64', 'darwin-x86_64-app'],
  ];
  const assets = groups.flat().map((platform, index) => ({
    id: index + 1, name: `${platform}.bin`,
    browser_download_url: `https://github.com/owner/repo/releases/download/untagged-draft/${platform}.bin`,
  }));
  const release = { tag_name: 'v1.2.3', draft: true, prerelease: false, assets };
  const manifests = groups.map(platforms => ({
    version: '1.2.3', notes: 'release notes', pub_date: '2026-12-03T00:00:00Z',
    platforms: Object.fromEntries(platforms.map(platform => {
      const asset = assets.find(asset => asset.name === `${platform}.bin`);
      return [platform, { signature: `signature-${asset.id}`, url: `https://api.github.com/repos/owner/repo/releases/assets/${asset.id}` }];
    })),
  }));
  return { manifests, release, merge: () => mergeTauriUpdates(manifests, release, 'owner/repo', '1.2.3') };
}

test('merges four independently generated manifests without losing platforms to last upload', () => {
  const f = fixture();
  const originals = structuredClone(f.manifests);
  const merged = f.merge();
  assert.equal(Object.keys(merged.platforms).length, 10);
  for (const [platform, entry] of Object.entries(merged.platforms)) {
    assert.equal(entry.url, `https://github.com/owner/repo/releases/download/v1.2.3/${platform}.bin`);
    assert.equal(entry.signature, `signature-${f.release.assets.find(asset => asset.name === `${platform}.bin`).id}`);
  }
  assert.deepEqual(f.manifests, originals, 'source manifests must remain unchanged');
  assert.equal(merged.notes, 'release notes');
});

test('deduplicates identical inherited entries after normalizing draft and API URLs', () => {
  const f = fixture();
  f.manifests[3].platforms['linux-x86_64'] = {
    ...f.manifests[0].platforms['linux-x86_64'],
    url: f.release.assets[0].browser_download_url,
  };
  assert.equal(Object.keys(f.merge().platforms).length, 10);
});

test('a retried build owns its entries even when another manifest inherited an old signature or asset ID', () => {
  for (const patch of [{ signature: 'old signature' }, { url: 'https://api.github.com/repos/owner/repo/releases/assets/9999' }]) {
    const f = fixture();
    f.manifests[3].platforms['linux-x86_64'] = { ...f.manifests[0].platforms['linux-x86_64'], ...patch };
    assert.equal(f.merge().platforms['linux-x86_64'].signature, 'signature-1');
    assert.match(f.merge().platforms['linux-x86_64'].url, /v1\.2\.3\/linux-x86_64.bin$/);
  }
});

test('rejects missing builds and missing owned entries; extra inherited entries are not published', () => {
  const missingBuild = fixture();
  missingBuild.manifests.pop();
  assert.throws(missingBuild.merge, /four platform manifests/);
  const missingPlatform = fixture();
  delete missingPlatform.manifests[3].platforms['darwin-x86_64-app'];
  assert.throws(missingPlatform.merge, /Missing updater platform/);
  const extra = fixture();
  extra.manifests[0].platforms['linux-arm64'] = extra.manifests[0].platforms['linux-x86_64'];
  assert.equal(Object.keys(extra.merge().platforms).length, 10);
  assert.equal(extra.merge().platforms['linux-arm64'], undefined);
});

test('rejects wrong version, tag, unknown assets, unsigned entries and non-draft releases', () => {
  const changes = [
    f => { f.manifests[1].version = '1.2.2'; },
    f => { f.release.tag_name = 'v1.2.2'; },
    f => { f.release.assets.shift(); },
    f => { f.manifests[0].platforms['linux-x86_64'].signature = ''; },
    f => { f.release.draft = false; },
    f => { f.release.prerelease = true; },
  ];
  for (const change of changes) {
    const f = fixture(); change(f);
    assert.throws(f.merge, /expected|unknown|missing|normal release draft/);
  }
});
