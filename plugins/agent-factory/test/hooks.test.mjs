import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../scripts/lib/settings.mjs';

const followUps = new URL('../scripts/check-follow-ups.mjs', import.meta.url).pathname;
const stopGate = new URL('../scripts/lead-stop-gate.mjs', import.meta.url).pathname;

function hook(script, input) {
  return spawnSync(process.execPath, [script], { input: JSON.stringify(input), encoding: 'utf8' });
}

function repoWith(repoFile) {
  const dir = mkdtempSync(join(tmpdir(), 'af-hook-'));
  if (repoFile !== undefined) {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude/agent-factory.md'), repoFile);
  }
  return dir;
}

const ghPr = (cwd, body) => ({
  cwd,
  tool_input: { command: `gh pr create --title t --body "${body}"` },
});

test('follow-ups check is inactive without follow_ups: issues', () => {
  const bad = '## Follow-ups\n- do it later';
  for (const file of [undefined, '---\ntest: npm test\n---\n', '---\nfollow_ups: none\n---\n']) {
    const r = hook(followUps, ghPr(repoWith(file), bad));
    assert.equal(r.status, 0);
    assert.equal(r.stderr, '');
  }
});

test('follow-ups check blocks a bullet without an issue link and passes #123', () => {
  const dir = repoWith('---\nfollow_ups: issues\n---\n');
  const bad = hook(followUps, ghPr(dir, '## Follow-ups\n- do it later'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /do it later/);
  assert.equal(hook(followUps, ghPr(dir, '## Follow-ups\n- #123 do it later')).status, 0);
  assert.equal(hook(followUps, ghPr(dir, '## Follow-ups\nNone')).status, 0);
  assert.equal(hook(followUps, { cwd: dir, tool_input: { command: 'ls' } }).status, 0);
});

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function leadRepo(front) {
  const origin = mkdtempSync(join(tmpdir(), 'af-origin-'));
  git(origin, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 'a@b.c'], ['user.name', 'a'], ['commit.gpgsign', 'false']]) {
    git(origin, 'config', k, v);
  }
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'base');
  const dir = mkdtempSync(join(tmpdir(), 'af-lead-'));
  execFileSync('git', ['clone', '-q', origin, dir]);
  for (const [k, v] of [['user.email', 'a@b.c'], ['user.name', 'a'], ['commit.gpgsign', 'false']]) {
    git(dir, 'config', k, v);
  }
  mkdirSync(join(dir, '.claude'));
  writeFileSync(
    join(dir, '.claude/agent-factory.local.md'),
    `---\nrole: lead\nlead_id: l1\nkey: k1\ndefault_branch: main\n${front}---\nbody\n`,
  );
  return dir;
}
const state = (dir) => readSettings(join(dir, '.claude/agent-factory.local.md')).data;
const commit = (dir) => git(dir, 'commit', '-q', '--allow-empty', '-m', 'work');

test('stop gate ignores non-lead sessions and in_review leads', () => {
  const dir = leadRepo('status: in_review\n');
  commit(dir);
  let r = hook(stopGate, { cwd: dir });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(state(dir).gate_blocks, undefined);

  const orch = repoWith(undefined);
  mkdirSync(join(orch, '.claude'));
  writeFileSync(join(orch, '.claude/agent-factory.local.md'), '---\nrole: orchestrator\norchestrator_id: o1\nkey: k\nstatus: building\n---\n');
  r = hook(stopGate, { cwd: orch });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(hook(stopGate, { cwd: tmpdir() }).stdout, '');
});

test('stop gate blocks commits after end_reviewed, then lets go on the second block with status blocked', () => {
  const dir = leadRepo('status: building\n');
  const reviewed = git(dir, 'rev-parse', 'HEAD');
  commit(dir);
  const reason =
    'Commits after the end review: run the end review, or move the card to blocked with cards_move and set status: blocked.';

  // No end_reviewed yet: base is the merge-base with origin/main, and HEAD has a commit past it.
  for (const n of [1, 2]) {
    const r = hook(stopGate, { cwd: dir, stop_hook_active: n > 1 });
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(r.stdout), { decision: 'block', reason });
    assert.equal(state(dir).gate_blocks, n);
  }
  const third = hook(stopGate, { cwd: dir, stop_hook_active: true });
  assert.equal(third.stdout, '');
  assert.equal(state(dir).status, 'blocked');

  // A pass resets the counter: end_reviewed at HEAD means nothing is past the review.
  const head = git(dir, 'rev-parse', 'HEAD');
  const file = join(dir, '.claude/agent-factory.local.md');
  writeFileSync(file, `---\nrole: lead\nlead_id: l1\nkey: k1\ndefault_branch: main\nstatus: building\ngate_blocks: 1\nend_reviewed: ${head}\n---\nbody\n`);
  assert.equal(hook(stopGate, { cwd: dir }).stdout, '');
  assert.equal(state(dir).gate_blocks, 0);
  assert.notEqual(reviewed, head);
});
