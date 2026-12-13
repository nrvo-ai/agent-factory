// A lead's `<worktree>/.claude/settings.local.json`: the sandbox and the never-allowed commands.
// It applies to the lead session only, because the file lives in the lead's own worktree.

import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE_DOMAINS = ['github.com', 'api.github.com', '*.githubusercontent.com', 'registry.npmjs.org'];

// Never allowed for a lead, so they are deny rules: a permission prompt in tmux would stall it.
const DENY = ['Bash(git push --force*)', 'Bash(gh pr merge*)', 'Bash(gh pr ready*)'];

// The person's git and gh credentials and config, unreadable from the lead's shell commands.
const PERSON_CREDENTIAL_PATHS = ['.config/gh', '.git-credentials', '.ssh', '.netrc', '.config/git', '.gitconfig'];

// cloneGitDir: the factory clone's `.git`, where worktree commits land. extraDomains: the repo
// file's `allowed_domains`. home locates the npm cache (`~/.npm`) and the person's credential
// files, which the sandbox denies reading.
export function leadSettings({ factoryHost, cloneGitDir, extraDomains = [], home = homedir() }) {
  const domains = [...new Set([...BASE_DOMAINS, factoryHost, ...extraDomains].filter((d) => typeof d === 'string' && d))];
  return {
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      excludedCommands: ['docker *', 'docker compose *'],
      network: { allowedDomains: domains },
      filesystem: {
        allowWrite: [cloneGitDir, join(home, '.npm')],
        denyRead: PERSON_CREDENTIAL_PATHS.map((p) => join(home, p)),
      },
    },
    permissions: { deny: [...DENY] },
  };
}
