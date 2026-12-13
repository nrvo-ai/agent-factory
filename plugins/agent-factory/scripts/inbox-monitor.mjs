// The `factory-inbox` monitor: long-polls Factory's inbox and prints one line per new message,
// so an idle orchestrator or lead session wakes without spending model turns.
// Usage: node inbox-monitor.mjs <CLAUDE_PLUGIN_DATA>

import { pathToFileURL } from 'node:url';
import { agentRef, loadCredentials, readAgent } from './lib/agent.mjs';
import { FactoryError, rpc } from './lib/rpc.mjs';

const WAIT_SEC = 55;
const HEARTBEAT_MS = 60_000;
const NUDGE_MS = 10 * 60_000;
const RECONCILE_MS = 30 * 60_000;
const BACKOFF_START_MS = 5_000;
const BACKOFF_MAX_MS = 60_000;
const WARN_AFTER_FAILURES = 3;
// inbox.wait returns at once while any message is unacked, so pause between such replies.
const BUSY_PAUSE_MS = 15_000;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function messageLine(m) {
  return `factory: ${m.kind} on ${m.repoFullName}#${m.number} (card ${m.cardId}, message ${m.id}). Read it with inbox_wait, then inbox_ack.`;
}

// Resolves 'no-agent' at once (printing nothing) when this folder is not a factory session or
// there are no credentials, 'parked' when Factory no longer knows this lead, and 'aborted' when
// `signal` fires. Otherwise it never returns.
export async function runMonitor({ cwd, dataDir, out, now = Date.now, sleep = realSleep, rpcImpl = rpc, signal }) {
  const agent = readAgent(cwd);
  const creds = dataDir ? loadCredentials(dataDir) : null;
  if (!agent || !creds) return 'no-agent';

  const ref = agentRef(agent);
  const isLead = agent.role === 'lead';
  const heartbeat = isLead
    ? () => rpcImpl(creds, 'leads.heartbeat', { lead: { leadId: agent.id, key: agent.key } }, { signal })
    : () => rpcImpl(creds, 'orchestrator.heartbeat', { orchestratorId: agent.id, key: agent.key }, { signal });

  const printedAt = new Map(); // message id -> when its line was last printed
  let lastHeartbeat = -Infinity;
  let nextReconcile = now() + RECONCILE_MS;
  let failures = 0;
  let backoff = BACKOFF_START_MS;

  while (!signal?.aborted) {
    if (!isLead && now() >= nextReconcile) {
      out('factory: reconcile tick');
      nextReconcile = now() + RECONCILE_MS;
    }
    try {
      if (now() - lastHeartbeat >= HEARTBEAT_MS) {
        try {
          await heartbeat();
        } catch (e) {
          if (isLead && e?.code === 'not_found' && !signal?.aborted) {
            out('factory: lead parked');
            return 'parked';
          }
          throw e;
        }
        lastHeartbeat = now();
      }

      const messages = await rpcImpl(creds, 'inbox.wait', { agent: ref, waitSec: WAIT_SEC }, { signal });
      failures = 0;
      backoff = BACKOFF_START_MS;

      const list = Array.isArray(messages) ? messages : [];
      const t = now();
      for (const [id, at] of printedAt) if (t - at >= NUDGE_MS) printedAt.delete(id);
      for (const m of list) {
        if (!m || typeof m !== 'object' || typeof m.id !== 'string') continue;
        if (printedAt.has(m.id)) continue;
        out(messageLine(m));
        printedAt.set(m.id, t);
      }
      // An empty reply means the long poll timed out: go straight round.
      if (list.length) await sleep(BUSY_PAUSE_MS);
    } catch (e) {
      if (signal?.aborted) break;
      failures += 1;
      const code = e instanceof FactoryError ? e.code : 'error';
      if (failures === WARN_AFTER_FAILURES) out(`factory: cannot reach Factory (${code}), retrying`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }
  return 'aborted';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runMonitor({ cwd: process.cwd(), dataDir: process.argv[2], out: (line) => console.log(line) });
  // Not a factory session: stay alive and silent, so the session never sees "stream ended".
  if (result === 'no-agent') setInterval(() => {}, 1 << 30);
  else process.exit(0);
}
