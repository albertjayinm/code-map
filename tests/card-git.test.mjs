import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { commitAndPush } = require('../card/lib/git.js');
const { readState } = require('../card/lib/state.js');
const action = join(dirname(fileURLToPath(import.meta.url)), '..', 'card', 'index.js');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

test('card history starts empty only when the file is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codemap-state-'));
  try {
    const statePath = join(root, 'state.json');
    assert.deepEqual(readState(statePath), { version: 1, runs: [] });
    await writeFile(statePath, '{invalid');
    assert.throws(() => readState(statePath), /Invalid card history JSON/);
    await writeFile(statePath, '{}');
    assert.throws(() => readState(statePath), /expected a runs array/);
    await writeFile(statePath, '{"version":1,"runs":[{"files":3}]}');
    assert.deepEqual(readState(statePath).runs, [{ files: 3 }]);
    assert.throws(() => readState(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('card commits only generated files and pushes a detached checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codemap-git-'));
  try {
    const repo = join(root, 'repo');
    const remote = join(root, 'remote.git');
    await mkdir(repo);
    git(root, 'init', '--bare', remote);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    await writeFile(join(repo, 'other.txt'), 'original');
    git(repo, 'add', 'other.txt');
    git(repo, 'commit', '-m', 'initial');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'checkout', '--detach');
    await writeFile(join(repo, 'other.txt'), 'staged change');
    git(repo, 'add', 'other.txt');
    await writeFile(join(repo, 'card.svg'), '<svg/>');
    await writeFile(join(repo, 'state.json'), '{}');

    commitAndPush({ cwd: repo, paths: ['card.svg', 'state.json'], message: 'update', authorName: 'Test', authorEmail: 'test@example.com', push: true, branch: 'main' });

    assert.equal(git(repo, 'show', 'HEAD:other.txt'), 'original');
    assert.equal(git(repo, 'show', ':other.txt'), 'staged change');
    assert.equal(git(remote, 'show', 'refs/heads/main:card.svg'), '<svg/>');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('card publishing errors propagate to the caller', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'codemap-git-'));
  try {
    git(repo, 'init', '-b', 'main');
    await writeFile(join(repo, 'card.svg'), '<svg/>');
    assert.throws(() => commitAndPush({ cwd: repo, paths: ['card.svg'], message: 'update', authorName: 'Test', authorEmail: 'test@example.com', push: true, branch: 'main' }));
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test('PR events do not publish and branch push failures fail the action', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codemap-action-'));
  try {
    const repo = join(root, 'repo');
    const eventPath = join(root, 'event.json');
    await mkdir(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    await writeFile(join(repo, 'app.js'), 'export const value = 1;');
    git(repo, 'add', 'app.js');
    git(repo, 'commit', '-m', 'initial');
    const initialCommit = git(repo, 'rev-parse', 'HEAD');
    await writeFile(eventPath, JSON.stringify({ pull_request: { number: 1, merged: true } }));
    const env = { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: repo, GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'example/repo', GITHUB_REF: 'refs/heads/main', INPUT_RECEIPTS: 'false' };

    execFileSync(process.execPath, [action], { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: 'pull_request' }, stdio: 'pipe' });
    assert.equal(git(repo, 'rev-parse', 'HEAD'), initialCommit);
    await assert.rejects(access(join(repo, '.github', 'codemap-card.svg')));

    assert.throws(
      () => execFileSync(process.execPath, [action], { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: 'pull_request', INPUT_RECEIPTS: 'true', GITHUB_TOKEN: '', 'INPUT_GITHUB-TOKEN': '', INPUT_GITHUB_TOKEN: '' }, stdio: 'pipe' }),
      /A GitHub token is required to post a receipt/
    );

    assert.throws(() => execFileSync(process.execPath, [action], { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: 'push' }, stdio: 'pipe' }));
    const statePath = join(repo, '.github', 'codemap-card.json');
    await writeFile(statePath, '{invalid');
    assert.throws(
      () => execFileSync(process.execPath, [action], { cwd: repo, env: { ...env, GITHUB_EVENT_NAME: 'push' }, stdio: 'pipe' }),
      /Invalid card history JSON/
    );
    assert.equal(await readFile(statePath, 'utf8'), '{invalid');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});