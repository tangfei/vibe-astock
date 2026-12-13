@AGENTS.md

## Claude Code 专属提示

上面 `@AGENTS.md` 是本仓库的完整指南(Codex 与其他 Agent 读的是同一份),「Fork 现状速览」给的是结构概览。这一节只补 Claude 该知道的指针:

- **权威 live 状态 + 带日期时间线**(spark 部署、远程模式 + Tailscale Funnel 分享、qwen4 浏览器预配置、页面账户、Windows 验证基线、后续功能落位、已移除清单)在 `docs/fork-maintenance.md` —— 接手干活先读它,`docs/README.md` 把它列在首位。
- **本机跨会话记忆**(Claude 侧,Codex 看不到):Claude Code 项目记忆 `MEMORY.md`(每会话自动加载,在 `~/.claude/projects/<项目>/memory/`),现有 fork-deploy-state / windows-test-baseline / removed-in-fork-2026-12-10 / feature-roadmap。**仓库级状态以 fork-maintenance.md 为准,记忆是补充**;两者打架时以仓库 + 实地复核为准,记忆可能是旧的。
