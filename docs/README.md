# docs

本目录只留在用的文档（历史验收、里程碑与 triage 记录已在本 fork 移除，见 git 历史）：

- [tick-stock-panel-implementation-review-2026-12-19.md](tick-stock-panel-implementation-review-2026-12-19.md) — TSP 融合提交复核：实现对比、已复现问题、待优化与待验收项。

- [tick-stock-panel-analysis.md](tick-stock-panel-analysis.md) — TSP 项目借鉴分析、功能差异、许可边界与分批实现任务（2026-12-18，待实施）。

- [fork-maintenance.md](fork-maintenance.md) — **本 fork 的状态**：部署与提交去向、上游同步、已移除的内容、后续功能落位、Windows 验证基线。新会话先读这一篇。
- [model-access.md](model-access.md) — 模型接入指南：三家本机订阅 / 模型 API、执行方式、兼容矩阵、远程访问和 provider 扩展。
- [docker-deployment.md](docker-deployment.md) — 可选的容器化部署：`Dockerfile` / `docker-compose.yml` 用法、端口与安全姿势、数据持久化与升级。
- [development-validation.md](development-validation.md) — 开发验证：零模型回归与用本机订阅 / 模型 API 的真实联调。
- [release-checklist.md](release-checklist.md) — 发版前清单：只能由维护者拍板的事项与发布时序。

更细的契约在别处：编排器（状态机 / validator / 受控工具 / MCP / HTTP API）见 [../orchestrator/README.md](../orchestrator/README.md)；数据端点目录（自动生成）见 [../datasources/CATALOG.md](../datasources/CATALOG.md)；计算库契约见 [../calc/SPEC.md](../calc/SPEC.md)；provider 模板见 [../providers/README.md](../providers/README.md)。
