# VENDOR — hithink-finance(同花顺金融数据 API 官方 skill)

| 项 | 值 |
|---|---|
| 上游 | https://github.com/Hithink-Tech-Org/Financial-API ,目录 `skills/hithink-finance/` |
| 许可证 | MIT(Copyright (c) 2026 HiThink-Tech),LICENSE 原样拷在隔壁 |
| vendor 日期 | 2026-12-14 |
| vendor 方式 | 整目录拷贝,未改一个字节(references / SKILL.md / agents 均原样) |

## 这个 skill 在本仓库里的位置

- **给本机终端 Agent 查契约用**:同花顺官方 REST 端点(fuyao.aicubes.cn)、参数、错误码、分页纪律都在 `references/api/` 下,查数不靠猜。
- **不注入研究线程**:研究阶段的 skill 由 `orchestrator/src/finance/methodology.ts` 的 `STAGE_SKILLS` 决定,这里不在其中;研究线程的取数由编排器执行(受控工具没有网络),这份手册不进提示词。
- **取数层只用注册表子集**:`datasources/registry.json` 登记了首批 6 个端点(`cn_fuyao_limit_up_pool` / `cn_fuyao_limit_break_pool` / `cn_fuyao_limit_down_pool` / `cn_fuyao_ladder_matrix` / `cn_fuyao_limit_up_statistics` / `cn_fuyao_abnormal_monitor`)+ 交易日历,实现见 `scripts/sources/hithink_fuyao.py` 与 `shortline_fuyao.py`,需要 `HITHINK_FINANCE_API_KEY`。references 里其余端点(基金、期货、财报等)是契约参考,要用再登记,不是漏了。

## 更新纪律

- 上游改了契约 → **整目录重新 vendor**(覆盖 + 更新本文件的日期),不要手改 `references/` 里的文件,否则下次 re-vendor 冲突。
- 正文采用同花顺数据的地方署名「按同花顺金融数据 API」(已写进取数层 source_note / evidence,与 skill 文档无关,re-vendor 不影响)。
- 注册表登记新端点前,先对照这里的 `references/api/a-share/*.md` 契约(信封、错误码、分页、null 语义)。
- 已知文档漂移(2026-12-14 spark 实测):天梯 `limit-up-ladder` 的 `item[].date` 文档写 `yyyyMMdd`(见 `references/api/a-share/limit-up-data.md` 示例),线上实际回 `YYYY-MM-DD`;取数层 `build_ladder_matrix` 两种都收并归一成 ISO。以后接新端点,示例值一律以线上实测为准,契约文档只当路由。