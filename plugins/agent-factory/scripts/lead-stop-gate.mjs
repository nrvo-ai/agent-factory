#!/usr/bin/env node
// Stop gate for a lead's own session: a lead may not stop with building or reviewing status while
// its branch has commits after its end review (`end_reviewed` in its state file, else the
// merge-base with origin/<default_branch>, else origin/HEAD). Acts only for role: lead; every
// other session, unreadable input and non-git folders exit 0 silently.
//
// Block = JSON `{"decision":"block","reason":...}` on stdout, exit 0. Loop guard: `gate_blocks` in
// the state file. At 2 the lead may stop, with `status: blocked`. A pass resets it to 0.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readAgent } from './lib/agent.mjs';
import { readSettings, writeSettings } from './lib/settings.mjs';

const MAX_BLOCKS = 2;
const REASON =
  'Commits after the end review: run the end review, or move the card to blocked with cards_move and set status: blocked.';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;

try {
  const input = JSON.parse(raw);
  const cwd = input?.cwd;
  if (typeof cwd !== 'string' || !existsSync(cwd)) process.exit(0);
  const agent = readAgent(cwd);
  if (agent?.role !== 'lead') process.exit(0);
  if (!['building', 'reviewing'].includes(agent.data.status)) process.exit(0);

  const git = (...args) =>
    execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();

  let base = agent.data.end_reviewed || null;
  if (!base) {
    const refs = [];
    if (agent.data.default_branch) refs.push(`origin/${agent.data.default_branch}`);
    refs.push('origin/HEAD');
    for (const ref of refs) {
      try {
        base = git('merge-base', ref, 'HEAD');
        break;
      } catch {}
    }
  }
  if (!base) process.exit(0);
  let unreviewed;
  try {
    unreviewed = git('rev-list', `${base}..HEAD`);
  } catch {
    process.exit(0);
  }

  // Re-read just before writing so a concurrent state update is not clobbered.
  const { data, body } = readSettings(agent.file);
  const blocks = Number(data.gate_blocks) || 0;
  if (!unreviewed) {
    if (blocks !== 0) writeSettings(agent.file, { ...data, gate_blocks: 0 }, body);
    process.exit(0);
  }
  if (blocks >= MAX_BLOCKS) {
    writeSettings(agent.file, { ...data, status: 'blocked' }, body);
    process.exit(0);
  }
  writeSettings(agent.file, { ...data, gate_blocks: blocks + 1 }, body);
  process.stdout.write(`${JSON.stringify({ decision: 'block', reason: REASON })}\n`);
} catch {
  process.exit(0);
}
