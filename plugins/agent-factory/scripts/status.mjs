// The leads this orchestrator launched on this machine, one line each:
//   <feature>  <lane>  tmux:<alive|gone>  seen:<age>  <folder>
//   node status.mjs <orchestratorDir> <dataDir> [--prune]
// The lane and last heartbeat come from Factory (cards.get, with the person's token from
// <dataDir>/credentials.json); a lane Factory can't give shows as ?(<code>). With --prune, a lead
// whose card is merged and whose tmux session is gone leaves the index and its folder is deleted
// (only a folder at <clones_dir>/<owner>/<repo>/af-<feature>).

import { execFile } from 'node:child_process';
import { lstatSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { STATE_FILE, loadCredentials } from './lib/agent.mjs';
import { leadsIndexPath, readLead, readLeadsIndex } from './lib/leads-index.mjs';
import { rpc } from './lib/rpc.mjs';
import { readSettings, writeAtomic } from './lib/settings.mjs';

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const DEFAULT_CLONES_DIR = '~/.agent-factory/repos';

const execFileP = promisify(execFile);
const defaultExec = (cmd, args) => execFileP(cmd, args, { encoding: 'utf8' });

const expandHome = (p, home) => (p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p);

export function age(fromIso, now) {
  const t = Date.parse(fromIso ?? '');
  if (Number.isNaN(t)) return 'never';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

async function alive(exec, session) {
  try {
    await exec('tmux', ['has-session', '-t', `=${session}`]);
    return true;
  } catch {
    return false;
  }
}

// Whether `dir` is the lead's own folder under clones_dir, a real folder (not a link).
function isFactoryLeadFolder(lead, clonesDir) {
  const repo = lead.data.repo;
  if (typeof repo !== 'string' || !REPO.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) return false;
  if (resolve(lead.dir) !== join(clonesDir, ...repo.split('/'), lead.tmuxSession)) return false;
  const st = lstatSync(lead.dir, { throwIfNoEntry: false });
  return Boolean(st?.isDirectory() && !st.isSymbolicLink());
}

export async function leadStatus({ orchestratorDir, dataDir, exec = defaultExec, rpcImpl = rpc, now = Date.now(), prune = false, home = homedir() }) {
  const dirs = readLeadsIndex(orchestratorDir);
  if (dirs.length === 0) return { lines: ['No leads.'], pruned: [] };
  const creds = dataDir ? loadCredentials(dataDir) : null;
  let orc = null;
  try {
    orc = readSettings(join(orchestratorDir, STATE_FILE))?.data ?? null;
  } catch {
    // Unreadable: nothing is pruned.
  }
  const clonesDir = resolve(expandHome(String(orc?.clones_dir ?? DEFAULT_CLONES_DIR), home));

  const lines = [];
  const pruned = [];
  for (const dir of dirs) {
    const lead = readLead(dir);
    if (!lead) {
      lines.push(`${basename(dir)}  ?(no lead file)  tmux:gone  seen:never  ${dir}`);
      continue;
    }
    let lane;
    let seen = 'never';
    if (!creds) lane = '?(unauthenticated)';
    else {
      try {
        const card = await rpcImpl(creds, 'cards.get', { cardId: lead.data.card_id });
        lane = card?.lane ?? '?';
        seen = age(card?.lead?.lastSeenAt, now);
      } catch (e) {
        lane = `?(${e?.code ?? 'error'})`;
      }
    }
    const running = await alive(exec, lead.tmuxSession);
    lines.push(`${lead.feature}  ${lane}  tmux:${running ? 'alive' : 'gone'}  seen:${seen}  ${dir}`);
    if (prune && orc?.role === 'orchestrator' && lane === 'merged' && !running && isFactoryLeadFolder(lead, clonesDir)) {
      pruned.push(dir);
    }
  }
  if (pruned.length) {
    writeAtomic(leadsIndexPath(orchestratorDir), `${JSON.stringify(dirs.filter((d) => !pruned.includes(d)), null, 2)}\n`);
    for (const dir of pruned) {
      rmSync(dir, { recursive: true, force: true });
      lines.push(`pruned ${basename(dir).slice(3)} (merged): ${dir}`);
    }
  }
  return { lines, pruned };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const prune = args.includes('--prune');
  const [orchestratorDir, dataDir] = args.filter((a) => a !== '--prune');
  if (!orchestratorDir || !dataDir) {
    console.error('usage: status.mjs <orchestratorDir> <dataDir> [--prune]');
    process.exit(1);
  }
  try {
    const { lines } = await leadStatus({ orchestratorDir: resolve(orchestratorDir), dataDir: resolve(dataDir), prune });
    console.log(lines.join('\n'));
  } catch (e) {
    console.error(`status: ${e?.message ?? e}`);
    process.exit(1);
  }
}
