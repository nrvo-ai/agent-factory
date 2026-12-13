#!/usr/bin/env node
// Creates the Factory GitHub App through GitHub's manifest flow, run by a person through
// /agent-factory:create-github-app.
//
//   create-github-app.mjs --name <app name> --webhook-url <url> --env <path>
//       [--public-url <url>] [--key-file <path>] [--owner <org>] [--port <n>]
//     Serves a "Continue to GitHub" page on 127.0.0.1:<port> (default 8799), waits up to 15
//     minutes for GitHub's redirect, exchanges the code, writes the private key (default
//     ~/.factory/<slug>.pem) and the GITHUB_* lines of the env file, both 0600, and prints
//     { id, slug, html_url }.
//   create-github-app.mjs --code --env <path> [--key-file <path>]
//     The same without the server: reads the code, or the callback URL the browser landed on,
//     from stdin. Never pass the code as an argument.
//
// The env file option is --env, not --env-file: Node 26 reads any --env-file in a script's
// arguments as its own and exits when that file doesn't exist yet.
//
// Exit codes: 0 done, 1 failed or timed out (nothing written), 2 bad arguments.
// Never prints a secret: the code, the key, the webhook secret or the client secret.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildManifest, codeFrom, envLines, exchange, mergeEnvFile, runServer } from './lib/app-manifest.mjs';
import { writeAtomic } from './lib/settings.mjs';

const USAGE = `usage:
  create-github-app.mjs --name <app name> --webhook-url <url> --env <path>
      [--public-url <url>] [--key-file <path>] [--owner <org>] [--port <n>]
  create-github-app.mjs --code --env <path> [--key-file <path>]   (code or callback URL on stdin)`;

class UsageError extends Error {}

function options(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        'webhook-url': { type: 'string' },
        'public-url': { type: 'string', default: 'http://localhost:5184' },
        env: { type: 'string' },
        'key-file': { type: 'string' },
        owner: { type: 'string' },
        port: { type: 'string', default: '8799' },
        code: { type: 'boolean', default: false },
        'timeout-ms': { type: 'string', default: String(15 * 60_000) },
        'api-url': { type: 'string', default: 'https://api.github.com' },
      },
    });
  } catch {
    // parseArgs' message can quote a value, which could be a code: say nothing more.
    throw new UsageError('unknown or malformed option');
  }
  const o = parsed.values;
  if (parsed.positionals.length) {
    throw new UsageError(o.code ? 'pass the code on stdin, never as an argument' : 'unexpected argument');
  }
  if (!o.env) throw new UsageError('--env is required');
  if (!o.code) {
    if (!o.name || !o.name.trim()) throw new UsageError('--name is required');
    if (!o['webhook-url']) throw new UsageError('--webhook-url is required');
    for (const k of ['webhook-url', 'public-url']) {
      let u;
      try {
        u = new URL(o[k]);
      } catch {
        throw new UsageError(`--${k} must be an http(s) URL`);
      }
      if (!/^https?:$/.test(u.protocol)) throw new UsageError(`--${k} must be an http(s) URL`);
    }
    o['public-url'] = o['public-url'].replace(/\/+$/, '');
    if (o.owner !== undefined && !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(o.owner)) {
      throw new UsageError('--owner must be a GitHub organization login');
    }
  }
  const port = Number(o.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port must be a port number');
  const timeoutMs = Number(o['timeout-ms']);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new UsageError('--timeout-ms must be a positive integer');
  return { ...o, port, timeoutMs, envFile: resolve(o.env), keyFile: o['key-file'] && resolve(o['key-file']) };
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function codeFromServer(o) {
  const state = randomBytes(16).toString('hex');
  // The redirect URL needs the bound port (--port 0 picks one), so it is set once the server
  // listens, before anyone can load the page.
  const manifest = buildManifest({ name: o.name.trim(), webhookUrl: o['webhook-url'], publicUrl: o['public-url'] });
  const server = await runServer({ port: o.port, state, manifest, owner: o.owner, timeoutMs: o.timeoutMs });
  manifest.redirect_url = `http://127.0.0.1:${server.port}/callback`;
  process.stderr.write(
    `Open ${server.url} in a browser signed in to GitHub, click "Continue to GitHub", then "Create GitHub App".\n` +
      `Waiting up to ${Math.round(o.timeoutMs / 60_000) || '<1'} minutes.\n`,
  );
  return server.done;
}

// Writes the key, then the env file, both atomically and 0600.
function writeFiles(app, o) {
  let keyFile = o.keyFile;
  if (!keyFile) {
    const dir = join(homedir(), '.factory');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    keyFile = join(dir, `${app.slug}.pem`);
  }
  writeAtomic(keyFile, app.pem);
  const existing = existsSync(o.envFile) ? readFileSync(o.envFile, 'utf8') : '';
  writeAtomic(o.envFile, mergeEnvFile(existing, envLines(app, keyFile)));
  return keyFile;
}

async function main(argv) {
  const o = options(argv);
  const code = o.code ? codeFrom((await readStdin()).split('\n')[0]) : await codeFromServer(o);
  const app = await exchange(code, { apiUrl: o['api-url'] });
  const keyFile = writeFiles(app, o);
  process.stderr.write(`Wrote the private key to ${keyFile} and the GITHUB_* lines to ${o.envFile} (both 0600).\n`);
  process.stdout.write(`${JSON.stringify({ id: app.id, slug: app.slug, html_url: app.html_url })}\n`);
}

main(process.argv.slice(2)).then(
  () => process.exit(0),
  (e) => {
    if (e instanceof UsageError) {
      process.stderr.write(`create-github-app: ${e.message}\n${USAGE}\n`);
      process.exit(2);
    }
    // Messages here are our own, written never to carry a secret.
    const tail = /timed out/.test(e.message) ? '; nothing was written' : '';
    process.stderr.write(`create-github-app: ${e.message}${tail}\n`);
    process.exit(1);
  },
);
