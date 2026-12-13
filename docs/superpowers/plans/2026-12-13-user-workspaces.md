# 用户空间升级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans to implement this plan task-by-task.

**Goal:** 完成账户管理、私有空间、只读共享和正式登录，部署 spark。
**Architecture:** 稳定账户 ID 对应私有数据根；安装配置和公共数据走安装上下文；共享为显式 ACL 快照。
**Tech Stack:** 现有 TypeScript/React/Python、SQLite/PostgreSQL。
**Spec:** docs/superpowers/specs/2026-12-13-user-workspaces-design.md

## Global Constraints

用户私有数据不得默认共享；凭据不落盘；迁移追加；受控工具边界不变；保留 qwen4；当前模型独立上下文只读复审。

## Review Focus

- 同名账户重建不能继承旧账户数据。
- 直接 GET、下载、任务恢复与取消均使用用户上下文。
- PostgreSQL 与 SQLite 都隔离私有快照。
- 角色变化与密码重置后旧会话不可继续访问。
- 旧浏览器标签页不能将上一账户缓存写进新账户空间。

### Task 1: 账户与数据边界
Files: persist/page_accounts.ts, persist/db.ts, api.ts, user_space.ts, test/user_space.test.ts。
- [x] 验证当前基线并记录环境限制。
- [x] 新增稳定用户空间解析与跨用户拒绝测试。
- [x] 扩展角色、禁用、密码管理，防最后管理员失效。
- [x] 所有私有 API 与任务使用对应上下文，安装操作仅管理员可写。
- [x] 验证模板共享与数据库隔离。

### Task 2: 共享空间
Files: sharing.ts, api.ts, web SharedSpace.tsx, backend.ts, router.tsx。
- [x] 验证所有者、指定接收者、全体、撤回与禁止交易内容。
- [x] 实现笔记/已验证报告的只读发布和撤回。
- [x] 提供可操作的共享界面与用户可见内容测试。

### Task 3: 登录与浏览器隔离
Files: web/login-page.ts, remote-access.ts, bootstrap.ts, main.tsx, AccessUsers.tsx, AccountPanel.tsx。
- [x] 正式登录、退出、修改密码与账户管理。
- [x] 在加载业务模块前隔离浏览器存储，保护旧标签页。
- [x] 默认模型配置经探针后启用，保留用户自己的有效配置。
- [x] 验证登录页与账户 UI。

### Task 4: 发布验证
Files: scripts/deploy.sh, .github/workflows/cross-platform.yml, docs/fork-maintenance.md。
- [x] 加 PG CI 和明确健康探针。
- [x] 全量验证并区分基线失败；当前模型独立上下文只读复审及修复复验。
- [x] 扫描工作树、HEAD、完整历史并人工核实；既有真实口令历史阻止新增公开发布，本次 GitHub 发布入口检查不适用。
- [x] 完整备份 spark、SSH 私下传入提交、部署、验证权限隔离/共享/qwen4；未公开 push 或重写历史。

Ruling: 用户明确将固定 Opus 5 审计改为当前会话模型；已在独立上下文复审并逐项修复复验。

Ruling: 历史文档含既有口令，改用 SSH bundle 和 deploy.sh --local；保持 origin 不变，不借本次部署擅自重写历史。

结果：实现提交 8a714fe 已在 spark 生效；公网登录、账户与共享隔离、qwen4 agent 对话通过。README 截图失效引用已清理并补拍四张演示截图。
