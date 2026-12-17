import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const query = `query($owner:String!,$name:String!,$cursor:String) {
  repository(owner:$owner,name:$name) {
    releases(first:100,after:$cursor) {
      nodes { databaseId tagName isDraft }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function linuxCompatibilityNote(repository, version) {
  return `Linux RPM users on Rocky Linux 9 / RHEL 9: the current desktop build requires the WebKitGTK 4.1 runtime, which may not be available from your enabled repositories. Check the [Linux installation guide](https://github.com/${repository}/blob/v${version}/docs/linux.md) before installing.`;
}

function gh(args, body) {
  return JSON.parse(execFileSync('gh', ['api', ...args], {
    encoding: 'utf8',
    input: body === undefined ? undefined : JSON.stringify(body),
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
}

export function prepareReleaseDraft({ repository, version, sha, api = gh }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || repository.split('/').some(part => part === '.' || part === '..')) throw new Error('Invalid repository');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('Invalid version');
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Invalid release commit');
  const [owner, name] = repository.split('/');
  const matches = [];
  let cursor;
  do {
    const args = ['graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const result = api(args);
    if (result.errors) throw new Error('Could not query releases');
    const page = result.data.repository.releases;
    matches.push(...page.nodes.filter(release => release.tagName === `v${version}`));
    if (!page.pageInfo.hasNextPage) break;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor) throw new Error('Invalid release cursor');
    cursor = page.pageInfo.endCursor;
  } while (true);
  if (matches.length > 1) throw new Error(`Multiple releases for v${version}; resolve drafts before retrying`);
  if (matches[0] && !matches[0].isDraft) return { should_publish: 'false' };

  const endpoint = `repos/${repository}/releases`;
  const release = matches.length
    ? api([`${endpoint}/${matches[0].databaseId}`])
    : api([endpoint, '--method', 'POST', '--input', '-'], {
      tag_name: `v${version}`,
      target_commitish: sha,
      name: `Cursor BYOK v${version}`,
      body: `${version.includes('-') ? 'Beta release. ' : ''}Download the installer for your platform from the assets below.\n\n${linuxCompatibilityNote(repository, version)}`,
      draft: true,
      prerelease: false,
    });
  if (!Number.isSafeInteger(release.id) || release.id <= 0 ||
      release.tag_name !== `v${version}` || release.target_commitish !== sha ||
      release.draft !== true || release.prerelease !== false) {
    throw new Error('Release must be a normal draft for the exact prepared commit');
  }
  return { should_publish: 'true', release_id: String(release.id) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = prepareReleaseDraft({
    repository: process.env.GITHUB_REPOSITORY,
    version: process.env.VERSION,
    sha: process.env.RELEASE_SHA,
  });
  for (const [key, value] of Object.entries(result)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}
