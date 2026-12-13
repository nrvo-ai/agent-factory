# agent-factory smoke test

This is the end-to-end check run by hand. Part 1 runs on one machine against a dev Factory with
no GitHub App. It was run on 2026-12-13, and its results are below. Part 2 is the full GitHub
path. It needs a dev GitHub App and a scratch repo, and is still to run.

Never use your real Claude Code setup for this. Run `claude` only in a scratch folder, with
`--plugin-dir` and a scratch `--settings` file, and stop everything you start.

## Part 1: local, no GitHub App

### Setup

1. **A dev Factory.** Run these in an nrvo checkout of `feat/factory-app`, or of `main` once
   nrvo-ai/nrvo#629 merges:

   ```bash
   docker compose -f compose.factory.yaml up -d          # Postgres on 127.0.0.1:54349
   export FACTORY_DATABASE_URL=postgres://autologger:autologger@127.0.0.1:54349/factory_dev
   export FACTORY_PUBLIC_URL=http://localhost:8791 FACTORY_REQUIRE_APPROVAL=0 DEV_LOGIN=1
   cd apps/factory/server
   node src/migrate.ts
   node src/seed.ts --email dev@example.com              # team "Factory dev", repo seed-org/seed-repo
   node src/main.ts                                      # API on :8791
   ```

   Leave the GitHub App variables unset. Setting `FACTORY_PUBLIC_URL` to the API's own origin
   lets the plugin reach `/mcp` without the web dev server. The seed is single-team: sign in as
   the email that owns the seeded installation, or your team will have no repo.

2. **A personal access token** for that person, through the dev login:

   ```bash
   curl -s -c cookies.txt localhost:8791/auth/dev-login -X POST \
     -H 'content-type: application/json' -H 'origin: http://localhost:8791' -d '{"email":"dev@example.com"}'
   curl -s -b cookies.txt localhost:8791/api/rpc/tokens.create -X POST \
     -H 'content-type: application/json' -H 'origin: http://localhost:8791' -d '{"name":"agent-factory smoke"}' > token.json
   ```

3. **A scratch settings file** (mode 0600, because it holds the token):

   ```json
   { "pluginConfigs": { "agent-factory": { "options": {
       "factory_url": "http://localhost:8791", "factory_token": "<token from token.json>" } } } }
   ```

   Optionally, add `permissions.allow` entries for the plugin's commands, so the run has no
   prompts to answer.

4. **The orchestrator session**, in a scratch git repo, with a cheap model:

   ```bash
   mkdir orc && git -C orc init -q && cd orc
   tmux -L afsmoke new-session -d -s orc -c "$PWD" claude --plugin-dir <repo>/plugins/agent-factory \
     --settings <scratch>/settings.json --model haiku
   ```

   Accept the trust dialog for the scratch folder.

### Steps and results (2026-12-13, Claude Code 2.1.346, haiku)

1. **The session starts.** The status bar shows `1 monitor`. The SessionStart hook wrote
   `credentials.json` (mode 0600, `http://localhost:8791`) to the plugin's data folder,
   `~/.claude/plugins/data/agent-factory-inline` with `--plugin-dir`. Delete that folder when
   you're done. **Pass.**

2. **`/agent-factory:orchestrate` registers.**
   - The prerequisites passed: tmux, git, gh, node 26, bwrap, socat, the credentials file and
     `me_get`.
   - It asked for the team, because the token's owner has two (Factory dev and the personal
     team).
   - It asked the trust question. The answer was "No".
   - It wrote the state file (mode 0600, added to `.git/info/exclude`), with `role:
     orchestrator`, `team_id`, `orchestrator_id`, `key`, `host`, `max_leads: 3`, `clones_dir:
     ~/.agent-factory/repos` and `trust_clones: false`.
   - The reconcile reported `No leads.`
   - Factory showed the new orchestrator row, with `last_seen_at` set. **Pass.**

   Observation: the model labelled "Yes" as "(Recommended)" in the trust question. The skill
   doesn't say to, and shouldn't steer the answer.

3. **The monitor starts listening. FAIL as written in the skill; a restart works instead.**
   - The skill tells the person to run `/reload-plugins`, because the state file didn't exist
     when the session started.
   - After `/reload-plugins`, the same monitor process (started 02:29:34, before registering)
     was still running. It was still sleeping silently as in a non-factory session, so no
     heartbeat reached Factory: `last_seen_at` stayed at 02:30:50 at 02:32:30.
   - `/reload-plugins` doesn't restart a running plugin monitor. After `/exit` and
     `claude --continue` in the same folder, a new monitor started (02:32:50) and heartbeated at
     02:32:51.
   - Fix needed: either the skill tells the person to restart the session, or the silent
     monitor watches for the state file to appear.

4. **An idle orchestrator wakes on a `new_request` and claims the card. Pass.** The test inserted
   a card and a pending message for the orchestrator directly in the database:

   ```sql
   insert into factory.cards (id, team_id, repo_id, title, body, source, source_number, issue_number, lane)
     values ('smoke_card_1', '<seed team id>', 'seed_repo', 'Add a smoke test page', 'Plain page that says ok.', 'issue', 90, 90, 'requested');
   insert into factory.messages (id, team_id, target, card_id, kind, state, repo_full_name, number, url, author_login, author_association, body)
     values ('smoke_msg_1', '<seed team id>', 'orchestrator', 'smoke_card_1', 'new_request', 'pending', 'seed-org/seed-repo', 90,
             'https://github.com/seed-org/seed-repo/issues/90', 'dev', 'OWNER', '@agent please add a smoke test page');
   ```

   Before inserting, the seed's own Requested and Starting cards and its pending `new_request`
   were set aside, so the setup reconcile wouldn't claim them. They were put back afterwards.

   Inserted at 02:33:10. A row inserted by SQL doesn't wake Factory's long poll, so the
   monitor's next `inbox.wait` found it. The session showed:

   ```
   ● Monitor event: factory: new_request on seed-org/seed-repo#90 (card smoke_card_1, message smoke_msg_1). Read it with inbox_wait, then inbox_ack. · Factory inbox
   ```

   Factory's change log then had `cards.claim` at 02:33:50, `cards.move` at 02:33:55 and
   `inbox.ack` at 02:33:55, all via `mcp`. The message ended `answered`.

5. **How far the launcher got: step 3, `leads.register`.**
   - The launcher read the orchestrator file, got the card and picked the feature name.
   - `leads.register` failed with `unavailable`: Factory labels the issue `lead:<feature>` on
     GitHub while registering, and with no App it answers "This server has no GitHub App
     configured (…)".
   - No lead was registered, so the launcher didn't block the card itself. The orchestrator
     followed its skill for that case and blocked it:

   ```
   lane: blocked   prev_lane: starting   orchestrator_id: orc_9psqmb7h08q3ay   lead_id: (none)
   blocked_reason: launch failed: This server has no GitHub App configured (the operator sets GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_WEBHOOK_SECRET and GITHUB_APP_SLUG).
   ```

   Nothing was created under `~/.agent-factory`, and no lead tmux session started. The plan
   expected the run to stop at the clone; it stops one step earlier, because registering needs
   GitHub.

6. **Status and stop scripts.** `node scripts/status.mjs <orc> <data>` printed `No leads.`.
   `node scripts/stop.mjs <orc>` printed `Stopped 0 leads.` and wrote `stopped_at` into the
   orchestrator's state file. Both exited 0.

7. **Clean-up.**
   - Stopped the session (`/exit`), the scratch tmux server and the API.
   - Deleted the plugin data folder and the scratch folder.
   - Removed the test's rows from `factory_dev`: the card, the orchestrator, the tokens, the dev
     sessions, the change-log rows, and a second user and team the run had seeded by mistake. Put the seed's cards and
     message back; their before/after rows compare equal.

### Also found

`claude --continue` in a folder with no conversation exits at once with `No conversation found
to continue` (exit 1). Checked in a new scratch folder. A relaunch uses `claude --continue`, so
with `trust_clones: false` a lead that blocked on "trust needed" never starts once the person
trusts its folder:
- the first relaunch exits at once;
- the next reconcile finds `crashedTwice` and blocks the card with "lead crashed twice".

Fixed since (final review wave): a relaunch in a folder with no conversation starts afresh with
the first prompt and doesn't count as a crash, and the monitor picks up a new state file without
a restart.

## Part 2: the full GitHub path (manual, still to run)

This needs a dev GitHub App registered as in nrvo's `apps/factory/docs/factory.md`, including
Organization permission Members: read, and a webhook relay (smee) to the API. It also needs a
scratch repo the App is installed on, with branch protection on its default branch requiring one
approving review.

1. Start the dev Factory with the App variables set, plus the worker
   (`npm run dev:worker -w @nrvo/factory-server`) and the web app. Sign in, claim the install on
   Setup, and create a personal access token.
2. Start the orchestrator in a scratch folder as in Part 1, with `--plugin-dir` and the scratch
   settings. Run `/agent-factory:orchestrate`. Answer either way to the trust question (with "No",
   run `claude` once in the lead's folder, accept, then `/exit`, and check the lead starts within
   30 minutes). Accept or decline the allow rules it offers.
   Also check the items under "Verify before relying on it" in the plugin README: the helpers mint
   tokens from inside the sandbox through its proxy, the lead's writes in `.claude/` and
   `.git/agent-factory/` and its `git push` work, and auto mode never stalls it on a prompt.
3. Open an issue on the scratch repo and comment `@agent build this`.
   - Expect: the card appears in Requested and the orchestrator wakes and claims it.
   - `~/.agent-factory/repos/<owner>/<repo>.git` appears, and the lead's clone appears at
     `…/<repo>/af-<feature>`.
   - `tmux ls` shows `af-<feature>`.
4. `tmux attach -t af-<feature>`, and watch without typing.
   - Expect: a draft PR labelled `lead:<feature>`, opened by the App's bot, with commits by
     `agent-factory[bot]`. The card moves to Building.
   - Then a plan in the PR body, a build, tests, the end review, the feature report, and the
     card in In review.
5. Check the lead's isolation by reading its files (don't type into its pane).
   - `<lead>/.claude/settings.local.json` has the sandbox, the deny rules and `denyRead`.
   - `.git/config` names only the factory helper.
   - `git log` shows the bot.
6. Comment on the PR as a repo member: "please rename X".
   - Expect: the lead wakes, pushes a change and replies on the PR.
   - The message is acked with the reply's URL.
7. Comment as an outsider. Expect: the message waits on Factory's Held screen, and the lead does
   nothing until it's approved.
8. Try to merge from the lead's side: nothing should. Branch protection blocks the bot, and
   `gh-factory pr merge` is refused.
9. Merge the PR as a person.
   - Expect: the lead deregisters, sets `done`, and its tmux session closes.
   - The next reconcile (or `node scripts/status.mjs <orc> <data> --prune`) removes the lead's
     folder and its `leads.json` entry.
10. Run `/agent-factory:stop` while a second lead is building.
    - Expect: it pushes its work in progress, comments "Stopped mid-flight", and exits.
    - Then `/agent-factory:orchestrate` resumes it.
11. Kill a lead's tmux session by hand.
    - Expect: the next reconcile relaunches it.
    - Killing it twice within an hour blocks the card with "lead crashed twice".
12. Stop everything. Delete the scratch repo's branches, the plugin data folder and
    `~/.agent-factory/repos/<owner>/<repo>*`, and remove the trust entries the launcher added to
    `~/.claude.json`.
