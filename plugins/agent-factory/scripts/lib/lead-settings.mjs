// A lead's `<worktree>/.claude/settings.local.json`: the sandbox and the never-allowed commands.
// It applies to the lead session only, because the file lives in the lead's own worktree.

import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE_DOMAINS = ['github.com', 'api.github.com', '*.githubusercontent.com', 'registry.npmjs.org'];

// Never allowed for a lead, so they are deny rules: a permission prompt in tmux would stall it.
// Leads call gh through the plugin's wrapper (`"<plugin>/scripts/gh-factory" "<data>" -- pr merge`),
// which a rule starting `gh` never matches; a leading `*` does (checked on Claude Code 2.1.346).
// gh-factory refuses these itself as well.
const DENY = [
  'Bash(git push --force*)', 'Bash(gh pr merge*)', 'Bash(gh pr ready*)',
  'Bash(*gh-factory* pr merge*)', 'Bash(*gh-factory* pr ready*)',
];

// The person's git and gh credentials and config: unreadable from the lead's shell commands
// (sandbox denyRead) and from its Read tool (deny rules; `~/` is the home folder).
const PERSON_CREDENTIAL_PATHS = ['.config/gh', '.git-credentials', '.ssh', '.netrc', '.config/git', '.gitconfig'];
const DENY_READ = ['Read(~/.ssh/**)', 'Read(~/.config/gh/**)', 'Read(~/.git-credentials)', 'Read(~/.netrc)', 'Read(~/.config/git/**)', 'Read(~/.gitconfig)'];

// extraDomains: the repo file's `allowed_domains`. The lead's clone (with its .git) is its own
// working folder, so nothing else needs writing but the npm cache (`<home>/.npm`). home also
// locates the person's credential files.
export function leadSettings({ factoryHost, extraDomains = [], home = homedir() }) {
  const domains = [...new Set([...BASE_DOMAINS, factoryHost, ...extraDomains].filter((d) => typeof d === 'string' && d))];
  return {
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      excludedCommands: ['docker *', 'docker compose *'],
      network: { allowedDomains: domains },
      filesystem: {
        allowWrite: [join(home, '.npm')],
        denyRead: PERSON_CREDENTIAL_PATHS.map((p) => join(home, p)),
      },
    },
    permissions: { deny: [...DENY, ...DENY_READ] },
  };
}
