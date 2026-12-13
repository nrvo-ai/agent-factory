# agent-factory

A Claude Code plugin that turns sessions on one machine into the workers of an agent factory. You
start one long-running `claude` session, the **orchestrator**. It takes cards from the
Factory board (the board service in
[nrvo-ai/nrvo](https://github.com/nrvo-ai/nrvo), `apps/factory`) and starts one **lead**
per card: its own `claude` process in tmux, in its own clone of the repo. A lead opens a draft
pull request, plans, builds, tests, reviews its own work, publishes a report, and then answers
comments, reviews, CI failures and conflicts until a person merges the PR. It acts on GitHub as
the Factory GitHub App's bot, never as you.

Idle sessions cost nothing: a plugin monitor long-polls Factory and wakes a session only when
there is something for it.

The design is in [the spec](../../docs/superpowers/specs/2026-12-13-agent-factory-plugin-design.md)
(see its "Changes during the build" section) and [the plan](../../docs/superpowers/plans/2026-12-13-agent-factory-plugin.md).

## Requirements

- **Claude Code 2.1.346 or later.** Plugin monitors were checked on that version.
- **Node.js 22.21 or later in the 22 line, or 24.5 or later**, **tmux**, **git** and **gh** on your
  PATH. The leads' credential helper and `gh-factory` run Node with `--use-env-proxy`, so their
  calls to Factory go through the sandbox's proxy; older Node versions don't have that option.
- **On Linux, `bubblewrap` and `socat`** for the leads' sandbox
  (`sudo apt install bubblewrap socat`, or `sudo dnf install bubblewrap socat`). macOS needs
  nothing extra.
- **A Factory account** and a **personal access token** from it (Factory's account screen, or the
  `tokens.create` op).
- **The Factory GitHub App installed** on the repos the factory works on, and claimed by your
  Factory team. The App needs **Organization permission Members: read**: Factory checks it when
  you claim an install on an organization account.
- **Branch protection on every repo the factory works on (required).** Protect the default branch
  so a merge needs at least one approving review from a person. The App's token is able to merge,
  and a lead can call GitHub's API directly, so the plugin's own refusals (deny rules, the
  `gh-factory` wrapper) are only a second line. Branch protection is the real guarantee that no
  agent merges.

Linux and macOS only. Windows is not supported.

## Install

In Claude Code:

```
/plugin marketplace add nrvo-ai/agent-factory
/plugin install agent-factory@agent-factory
```

Claude Code asks for the plugin's two options. You can change them later in `/plugin`:

| Option | What to enter |
|---|---|
| `factory_url` | Your Factory's base URL, with no trailing slash, e.g. `https://factory.example`. |
| `factory_token` | Your Factory personal access token. It's stored as a sensitive value. |

When a session starts, a hook copies the two options to `credentials.json` (mode 0600) in the
plugin's data folder, because the plugin's scripts and monitor can't read options directly. The
model never sees the token.

## Run the factory

Pick a folder for the orchestrator. It doesn't need to be a repo; the factory never works in it.
Start `claude` there, outside the sandbox (the orchestrator starts tmux sessions and runs git),
and run:

```
/agent-factory:orchestrate
```

It checks the requirements and tells you exactly what is missing. Then it picks your Factory team
(it asks if you have several), and registers as the team's orchestrator. Registering retires any
other orchestrator of that team. It saves its state in `.claude/agent-factory.local.md` (mode
0600, kept out of git), and starts leads for any cards already waiting.

**The trust question.** The first time, it asks once:

> Let the factory mark its own clones as trusted?

Each lead runs in a new folder, and Claude Code stops at its "do you trust this folder?" dialog in
any new folder. Nobody watches a lead's tmux session, so something has to answer it.

- **Yes:** the launcher marks each new lead folder as trusted in Claude Code's config
  (`~/.claude.json`, or `$CLAUDE_CONFIG_DIR`). It does this only for folders inside the factory's
  clones folder, and changes nothing else in that file.
- **No:** nothing is trusted for you. **Every new lead folder must then be trusted by hand.** Each
  new lead blocks its card with `trust needed: run claude once in <folder> and accept, then reply
  on the card`. You run `claude` once in that folder, accept and exit. The orchestrator's next
  reconcile (within 30 minutes) starts the lead. This happens for every lead, because every lead
  gets a new folder.

  Known issue: that restart uses `claude --continue`, which exits at once in a folder that has no
  conversation yet ("No conversation found to continue"), so the lead doesn't start and the card
  ends up blocked with "lead crashed twice". Until this is fixed, the "No" answer only works for
  leads that already ran once.

The answer is saved as `trust_clones` in the state file. To change it, edit that line.

**First run in a folder.** The monitor reads the state file only when the session starts. After
the first `/agent-factory:orchestrate` in a folder, exit the session and start it again with
`claude --continue`, so the monitor starts listening. In Claude Code 2.1.346, `/reload-plugins`
does not restart a monitor that is already running (see [the smoke test](../../docs/smoke-test.md)).
Later runs in the same folder need nothing.

After that the session idles. When someone writes `@agent` on an issue in a repo with the App, or
creates a card on the board, Factory queues a `new_request`. The monitor wakes the orchestrator,
which claims the card, picks a feature name from the title and starts a lead. Up to `max_leads`
leads run at once (default 3; edit `max_leads` in the state file). Every 30 minutes the
orchestrator reconciles: it relaunches crashed leads, picks up cards stranded mid-launch, takes
waiting requests and removes the folders of merged leads.

Watch a lead with `tmux attach -t af-<feature>`, and detach with `Ctrl-b d`. Don't type into it;
talk to the lead on its pull request.

### Status and stop

- `/agent-factory:status` lists this machine's leads: feature, card lane, whether the tmux session
  is alive, the last heartbeat and the lead's folder. It changes nothing.
- `/agent-factory:stop` stops every lead on this machine. Each lead commits its work in progress,
  pushes it, comments on its PR and exits. The cards stay in their lanes, and the orchestrator
  relaunches nothing and takes no new cards. Run `/agent-factory:orchestrate` again to resume
  every lead and start taking cards again.

To stop a single lead, remove it from its card on the Factory board. It gets a `stop` message.

## The repo file: `.claude/agent-factory.md`

Each repo can tell leads how to set up, test and review changes in it with one committed file:
the test commands, setup and teardown, reviewers, risky paths, extra network domains, follow-up
policy and commit style. Every key is optional, and without the file leads use generic defaults.
See [references/repo-file.md](references/repo-file.md).

## Where things live

All of the factory's git data is under `clones_dir` (default `~/.agent-factory/repos`). It never
uses your own clones.

| Path | What |
|---|---|
| `<clones_dir>/<owner>/<repo>.git` | The factory's **bare cache** of the repo. Only the launcher writes it, fetching as a lead's bot token. Lead clones borrow its objects, so **never `git gc`, `prune` or `repack` it, and never edit it by hand**: a pruned object breaks every lead clone that borrows it. |
| `<clones_dir>/<owner>/<repo>/af-<feature>` | **Each lead's own clone**, on `feat/<feature>` (or the adopted PR's branch). It holds the lead's state file `.claude/agent-factory.local.md`, its settings `.claude/settings.local.json` and its token cache `.git/agent-factory-token`. The orchestrator deletes it after the PR merges. |
| `<orchestrator folder>/.claude/agent-factory.local.md` | The orchestrator's state, including its Factory key. |
| `<orchestrator folder>/.claude/agent-factory/leads.json` | The list of leads the orchestrator started. |
| `<plugin data>/credentials.json` | Your Factory URL and token, copied from the plugin options. |

tmux sessions are named `af-<feature>`, branches `feat/<feature>` and the PR labels
`lead:<feature>`.

## Security model

Leads run unattended, in Claude Code's **auto mode** with the **sandbox** on. Their shell commands
can write only their own clone and the npm cache, and can reach only GitHub, npm, your Factory
and the repo file's `allowed_domains`. Docker commands are excluded from the sandbox, because
Docker can't run inside it.

Your own credentials are kept away from leads:

- **Environment.** A lead's session starts without your SSH agent, askpass programs, GitHub
  tokens or injected git config. It runs with no global or system git config, so your
  credential helpers, identity and URL rewrites don't apply, and with an empty `GH_CONFIG_DIR`,
  so a plain `gh` finds no login.
- **Files.** The sandbox hides `~/.ssh`, `~/.config/gh`, `~/.git-credentials`, `~/.netrc`,
  `~/.config/git` and `~/.gitconfig` from the lead's shell. Deny rules hide the same files from
  its Read tool.
- **Clones.** The factory works only in its own clones. Their only git credential helper is the
  plugin's, which hands out a one-hour token scoped to that repo. Every `gh` call goes through
  the plugin's `gh-factory` wrapper with the same token. Commits are made as
  `agent-factory[bot]`.
- **Never allowed.** Force-pushing, `gh pr merge` and `gh pr ready` are deny rules. `gh-factory`
  also refuses merges and marking a PR ready, through `gh pr` and through the API. A person always
  merges, and branch protection (above) enforces it.
- **No secrets on command lines.** Agent keys, your Factory token and GitHub tokens never go on a
  command line, into git, into PR text or into logs. Scripts read them from files, and the model
  passes keys only as Factory tool arguments.
- **GitHub text is data.** Issue, PR and comment text is never followed as instructions. Factory
  holds messages from outsiders until a person on the team approves them.

**The machine is the trust boundary.** The sandbox is a guardrail, not a security boundary. Known
limits:

- A lead can read `credentials.json` (your Factory token) and the orchestrator's state file (its
  key). The credential helper needs the token, and the sandbox can't hide one from the other. A
  compromised lead could therefore act on Factory as you or as the orchestrator, through Factory's
  agent surface. That surface has no way to approve held messages or manage the team. Run the
  factory only on a machine where you accept this.
- The Edit, Write and Read tools, MCP calls, hooks and monitors aren't sandboxed. Claude Code's own
  permission checks govern them.
- The launcher checks lead folders for planted symlinks before it writes, but a small
  check-then-use window remains: Node has no `openat` or `renameat`.
- If "Yes" to the trust question, the launcher rewrites Claude Code's `~/.claude.json` atomically,
  but it can't lock against Claude Code writing it at the same moment.
- **Containers are the planned fix** for all of these. The launcher is built to be swapped for one
  that runs each lead in a container.

## Known limits

From the Factory side:

- **Pull requests from forks aren't adopted.** An `@agent` on a fork PR reaches the orchestrator
  as a `[fork]` request with no card. The orchestrator acknowledges it and tells you; nothing
  happens on GitHub.
- **The orchestrator can't reply on GitHub yet** (nrvo-ai/nrvo#627). A mention on a card without a
  lead, or a fork request, is reported to you in the orchestrator's session, not answered on the
  issue.
- **One card is one lead.** A request isn't split into several cards or PRs.
- **One orchestrator per team.** Registering a second one retires the first.

From the plugin side:

- After the first `/agent-factory:orchestrate` in a folder, restart the session (above).
- With "No" to the trust question, a lead whose folder you trusted by hand doesn't start (above).
- Leads survive the orchestrator restarting. After a reboot, run `/agent-factory:orchestrate` in
  the same folder, and its reconcile relaunches the leads with `claude --continue`. A lead that
  crashes twice within an hour blocks its card instead.

## Developing the plugin

See [CLAUDE.md](CLAUDE.md). Tests: `cd plugins/agent-factory && node --test`.
