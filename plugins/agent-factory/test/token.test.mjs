import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeSettings } from '../scripts/lib/settings.mjs';
import { STATE_FILE } from '../scripts/lib/agent.mjs';
import { FactoryError } from '../scripts/lib/rpc.mjs';
import { leadToken } from '../scripts/lib/token.mjs';
import { startFakeFactory } from './fake-factory.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const HELPER = join(here, '..', 'scripts', 'git-credential-factory');
const GH = join(here, '..', 'scripts', 'gh-factory');
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'af-token-')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

// A repo with one commit, a linked worktree holding a lead state file, and a data dir.
function setup(factoryUrl) {
  const root = tmp();
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const worktree = join(root, 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/x', worktree);
  writeSettings(join(worktree, STATE_FILE), { role: 'lead', lead_id: 'lead_1', key: 'fak_k' });
  const dataDir = join(root, 'data');
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, 'credentials.json'), JSON.stringify({ factoryUrl, token: 'pat' }));
  return { root, repo, worktree, dataDir };
}

const iso = (ms) => new Date(ms).toISOString();
const tokenHandler = (state) => (input) => {
  state.n = (state.n ?? 0) + 1;
  state.input = input;
  return { token: `ghs_${state.n}`, expiresAt: iso(state.expires), repoFullName: 'o/r' };
};

test('mints and caches a token at the per-worktree git dir with 0600', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { worktree, dataDir } = setup(f.url);
    const t = await leadToken({ worktree, dataDir });
    assert.equal(t.token, 'ghs_1');
    assert.equal(t.repoFullName, 'o/r');
    assert.deepEqual(state.input, { lead: { leadId: 'lead_1', key: 'fak_k' } });
    const gitDir = git(worktree, 'rev-parse', '--absolute-git-dir');
    assert.match(gitDir, /\.git\/worktrees\/wt$/);
    const cache = join(gitDir, 'agent-factory-token');
    assert.equal(statSync(cache).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(cache, 'utf8')).token, 'ghs_1');
  } finally {
    await f.close();
  }
});

test('reuses a cached token with more than 10 minutes left; refreshes otherwise', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { worktree, dataDir } = setup(f.url);
    const now = Date.now();
    assert.equal((await leadToken({ worktree, dataDir, now })).token, 'ghs_1');
    assert.equal((await leadToken({ worktree, dataDir, now: now + 60_000 })).token, 'ghs_1');
    assert.equal(state.n, 1);
    // Fewer than 10 minutes left: refresh.
    state.expires = now + 7200_000;
    assert.equal((await leadToken({ worktree, dataDir, now: now + 3600_000 - 5 * 60_000 })).token, 'ghs_2');
    assert.equal(state.n, 2);
  } finally {
    await f.close();
  }
});

test('leadToken throws the FactoryError on not_found', async () => {
  const f = await startFakeFactory({ 'github.token': () => ({ error: { code: 'not_found', message: 'parked' } }) });
  try {
    const { worktree, dataDir } = setup(f.url);
    await assert.rejects(leadToken({ worktree, dataDir }), (e) => e instanceof FactoryError && e.code === 'not_found');
  } finally {
    await f.close();
  }
});

// Async on purpose: the fake Factory lives in this process, so a blocking spawn would deadlock.
const run = (args, { cwd, input = '', env = process.env }) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => resolve({ status, stdout, stderr }));
    c.stdin.end(input);
  });
const runHelper = (cwd, dataDir, action, input) => run([HELPER, dataDir, action], { cwd, input });

test('the credential helper answers get for github.com only', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { worktree, dataDir } = setup(f.url);
    const sub = join(worktree, 'sub');
    mkdirSync(sub);
    const ok = await runHelper(sub, dataDir, 'get', 'protocol=https\nhost=github.com\n\n');
    assert.equal(ok.status, 0);
    assert.equal(ok.stdout, 'username=x-access-token\npassword=ghs_1\n');
    assert.equal(ok.stderr, '');
    const other = await runHelper(worktree, dataDir, 'get', 'protocol=https\nhost=example.com\n\n');
    assert.equal(other.status, 0);
    assert.equal(other.stdout, '');
    for (const action of ['store', 'erase']) {
      const r = await runHelper(worktree, dataDir, action, 'protocol=https\nhost=github.com\n\n');
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
    }
    assert.equal(state.n, 1);
  } finally {
    await f.close();
  }
});

test('the credential helper prints nothing on not_found', async () => {
  const f = await startFakeFactory({ 'github.token': () => ({ error: { code: 'not_found', message: 'parked' } }) });
  try {
    const { worktree, dataDir } = setup(f.url);
    const r = await runHelper(worktree, dataDir, 'get', 'protocol=https\nhost=github.com\n\n');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  } finally {
    await f.close();
  }
});

test('gh-factory passes GH_TOKEN in the environment, not argv', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { root, worktree, dataDir } = setup(f.url);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const fake = join(bin, 'gh');
    writeFileSync(fake, '#!/bin/sh\necho "TOKEN=$GH_TOKEN"\nfor a in "$@"; do echo "ARG:$a"; done\nexit 3\n');
    chmodSync(fake, 0o755);
    const r = await run([GH, dataDir, '--', 'pr', 'list', 'a b', '--', '--title=x y'], {
      cwd: worktree,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(r.status, 3);
    assert.match(r.stdout, /^TOKEN=ghs_1$/m);
    assert.deepEqual(r.stdout.split('\n').filter((l) => l.startsWith('ARG:')), ['ARG:pr', 'ARG:list', 'ARG:a b', 'ARG:--', 'ARG:--title=x y']);
    assert.doesNotMatch(r.stdout, /ARG:.*ghs_/);
  } finally {
    await f.close();
  }
});

test('the credential helper refuses http and look-alike hosts', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { worktree, dataDir } = setup(f.url);
    for (const input of ['protocol=http\nhost=github.com\n\n', 'protocol=https\nhost=github.com.evil.com\n\n', 'host=github.com\n\n']) {
      const r = await runHelper(worktree, dataDir, 'get', input);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
    }
    assert.equal(state.n, undefined);
  } finally {
    await f.close();
  }
});

test('the credential helper prints nothing in a repo with no lead file', async () => {
  const f = await startFakeFactory({ 'github.token': tokenHandler({ expires: Date.now() + 3600_000 }) });
  try {
    const { repo, dataDir } = setup(f.url);
    const r = await runHelper(repo, dataDir, 'get', 'protocol=https\nhost=github.com\n\n');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  } finally {
    await f.close();
  }
});

test('a corrupt cache file is replaced by a fresh token', async () => {
  const state = { expires: Date.now() + 3600_000 };
  const f = await startFakeFactory({ 'github.token': tokenHandler(state) });
  try {
    const { worktree, dataDir } = setup(f.url);
    const cache = join(git(worktree, 'rev-parse', '--absolute-git-dir'), 'agent-factory-token');
    writeFileSync(cache, '{not json');
    assert.equal((await leadToken({ worktree, dataDir })).token, 'ghs_1');
    assert.equal(JSON.parse(readFileSync(cache, 'utf8')).token, 'ghs_1');
  } finally {
    await f.close();
  }
});
