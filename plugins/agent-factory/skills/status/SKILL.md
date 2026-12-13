---
name: status
description: Lists the agent factory's leads on this machine - each lead's feature, card lane on the Factory board, whether its tmux session is alive, when it last checked in, and its folder - and summarises them. Use when the person asks which factory leads are running, how the leads or cards are doing, what the factory is working on, or types /agent-factory:status. Not for starting the factory (use orchestrate) or stopping leads (use stop).
---

# Factory status

1. Find the orchestrator's folder `ORC`: this session's working folder (`pwd`) when its
   `.claude/agent-factory.local.md` has `role: orchestrator`. Otherwise ask the person for the
   folder where they ran `/agent-factory:orchestrate`. Never read or print the `key` in that file.
2. Run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs" <ORC> "${CLAUDE_PLUGIN_DATA}"
   ```

   Each line is `<feature>  <lane>  tmux:<alive|gone>  seen:<age>  <lead folder>`, or `No leads.`
   A lane of `?(<code>)` means Factory couldn't say (`not_found`: the card is gone or held;
   `unavailable`: Factory can't be reached; `unauthenticated`: the plugin's token is missing or
   wrong).
3. Show the lines as a short table, then at most three lines of what needs attention:
   - `blocked` cards wait for a person: the reason is on the board.
   - `tmux:gone` with an open lane (`starting`, `building`, `in_review`, `blocked`): the lead
     crashed or was stopped; the orchestrator relaunches it at its next reconcile, unless the
     factory was stopped (then `/agent-factory:orchestrate` resumes it).
   - `seen:` older than a few minutes on a running lead: its monitor can't reach Factory.
   - To watch a lead: `tmux attach -t af-<feature>` (detach with `Ctrl-b d`).

Change nothing: no tool calls that write, no relaunches.
