# agent-factory marketplace

A Claude Code plugin marketplace with one plugin, **agent-factory**. The plugin runs a factory of
Claude Code agents on your machine. One orchestrator session takes cards from the Factory board,
and starts one lead per card in tmux. Each lead builds its feature as a draft pull request, and a
person reviews and merges it.

```
/plugin marketplace add nrvo-ai/agent-factory
/plugin install agent-factory@agent-factory
```

Before you install, read the plugin's [README](plugins/agent-factory/README.md). It lists the
requirements, including the branch protection every repo the factory works on must have, how to
run the factory, and its security model and limits.

## Design documents

- [The plugin's design](docs/superpowers/specs/2026-12-13-agent-factory-plugin-design.md),
  including the changes made during the build
- [The plugin's implementation plan](docs/superpowers/plans/2026-12-13-agent-factory-plugin.md)
- [The Factory board service's design](docs/superpowers/specs/2026-12-12-factory-board-service-design.md)
  and [plan](docs/superpowers/plans/2026-12-12-factory-board-service.md). The service itself
  lives in nrvo-ai/nrvo.
- [The smoke test](docs/smoke-test.md): what was checked by hand against a dev Factory, and the
  full GitHub test still to run.
