import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings, writeSettings } from '../scripts/lib/settings.mjs';

test('settings round-trips data and body and writes 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'af-settings-'));
  const file = join(dir, '.claude', 'x.local.md');
  const data = { role: 'lead', pr_number: 112, plan_first: false, label: 'lead:csv-export', n: null };
  writeSettings(file, data, 'body text\n');
  assert.deepEqual(readSettings(file), { data, body: 'body text\n' });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(dir, '.claude')), ['x.local.md']);
  assert.equal(readSettings(join(dir, 'missing.md')), null);
});
