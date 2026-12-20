import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareReleaseDraft } from './prepare-release-draft.mjs';

const options = { repository: 'owner/repo', version: '1.2.3', sha: 'a'.repeat(40) };
const draft = { id: 42, tag_name: 'v1.2.3', target_commitish: options.sha, draft: true, prerelease: false };
function page(nodes, cursor = null) {
  return { data: { repository: { releases: { nodes, pageInfo: { hasNextPage: cursor !== null, endCursor: cursor } } } } };
}

test('creates one draft and reuses its exact ID even when REST list omits drafts', () => {
  let stored;
  let creations = 0;
  const api = (args, body) => {
    if (args[0] === 'graphql') return page(stored ? [{ databaseId: stored.id, tagName: stored.tag_name, isDraft: true }] : []);
    if (args[0] === 'repos/owner/repo/releases/42') return stored;
    assert.ok(args.includes('POST'), 'must not rediscover a draft through REST listing');
    assert.match(body.body, /Rocky Linux 9.*RHEL 9/);
    assert.match(body.body, /WebKitGTK 4\.1.*libwebkit2gtk-4\.1\.so\.0/);
    assert.ok(body.body.includes('https://github.com/owner/repo/blob/v1.2.3/docs/linux.md'));
    const { body: notes, ...metadata } = body;
    assert.ok(notes.startsWith('Download the installer for your platform from the assets below.'));
    assert.deepEqual(metadata, {
      tag_name: 'v1.2.3', target_commitish: options.sha, name: 'Cursor BYOK v1.2.3',
      draft: true, prerelease: false,
    });
    creations++;
    return stored = { id: 42, ...body };
  };
  assert.deepEqual(prepareReleaseDraft({ ...options, api }), { should_publish: 'true', release_id: '42' });
  assert.deepEqual(prepareReleaseDraft({ ...options, api }), { should_publish: 'true', release_id: '42' });
  assert.equal(creations, 1);
});

test('finds an existing draft on a later page without creating another', () => {
  let pages = 0;
  const api = args => {
    if (args[0] !== 'graphql') {
      assert.deepEqual(args, ['repos/owner/repo/releases/42']);
      return draft;
    }
    pages++;
    if (pages === 1) return page([{ databaseId: 1, tagName: 'v9.9.9', isDraft: false }], 'older');
    assert.ok(args.includes('cursor=older'));
    return page([{ databaseId: 42, tagName: 'v1.2.3', isDraft: true }]);
  };
  assert.equal(prepareReleaseDraft({ ...options, api }).release_id, '42');
  assert.equal(pages, 2);
});

test('published versions are skipped without fetching or mutating release assets', () => {
  const api = args => {
    assert.equal(args[0], 'graphql');
    return page([{ databaseId: 42, tagName: 'v1.2.3', isDraft: false }]);
  };
  assert.deepEqual(prepareReleaseDraft({ ...options, api }), { should_publish: 'false' });
});

test('duplicate drafts, API errors and malformed pagination stop before a mutation', () => {
  const node = { databaseId: 42, tagName: 'v1.2.3', isDraft: true };
  for (const result of [page([node, { ...node, databaseId: 43 }]), { errors: [{ message: 'denied' }] }, page([], '')]) {
    assert.throws(() => prepareReleaseDraft({ ...options, api: args => {
      assert.equal(args[0], 'graphql');
      return result;
    } }), /Multiple releases|Could not query|Invalid release cursor/);
  }
});

test('draft reuse rejects wrong commit, tag, prerelease, invalid ID or publication race', () => {
  for (const patch of [{ target_commitish: 'b'.repeat(40) }, { tag_name: 'v1.2.2' }, { prerelease: true }, { id: 0 }, { draft: false }]) {
    assert.throws(() => prepareReleaseDraft({ ...options, api: args => {
      if (args[0] === 'graphql') return page([{ databaseId: 42, tagName: 'v1.2.3', isDraft: true }]);
      assert.deepEqual(args, ['repos/owner/repo/releases/42']);
      return { ...draft, ...patch };
    } }), /exact prepared commit/);
  }
});

test('beta versions remain normal draft releases with visible Beta notes', () => {
  const api = (args, body) => {
    if (args[0] === 'graphql') return page([]);
    assert.equal(body.prerelease, false);
    assert.match(body.body, /^Beta release\./);
    assert.ok(body.body.includes('https://github.com/owner/repo/blob/v1.2.3-beta.1/docs/linux.md'));
    return { id: 42, ...body };
  };
  assert.equal(prepareReleaseDraft({ ...options, version: '1.2.3-beta.1', api }).should_publish, 'true');
});

test('invalid inputs fail before any GitHub request', () => {
  for (const patch of [{ repository: '../repo' }, { repository: 'a/b/c' }, { version: 'latest' }, { sha: 'main' }]) {
    assert.throws(() => prepareReleaseDraft({ ...options, ...patch, api: () => assert.fail('unexpected request') }), /Invalid/);
  }
});
