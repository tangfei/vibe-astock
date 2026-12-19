# 金融 SOP Skills

研究线程的方法手册。**产品在每个研究阶段把对应的 SKILL.md 全文放进提示词**(连同研究宪法 `methodology/constitution.md`),
不依赖任何大脑自己去发现这个目录 —— 接 Claude Code、Codex、WorkBuddy 还是模型 API,拿到的方法论都一样。
阶段与 skill 的对应关系在 `orchestrator/src/finance/methodology.ts` 的 `STAGE_SKILLS`;data-access 不注入(取数由编排器执行,研究线程只读结果)。

| skill | 状态 | 内容 |
|---|---|---|
| data-access | 已实现并过审(Phase 0 + Phase 1 M1) | 8 个 legacy 脚本(行情 / 画像 / 财务累计值 / 一致预期 / PE 历史 / 公告 / K 线 / 交易日历)+ `fetch_endpoint.py` 通用取数器 × `datasources/registry.json` 198 端点(全部启用)/ 37 层(注册表引用 `sources/` 下 46 个源模块,另有 mapper);内置备源、限流、原始落盘、契约 evidence;取数层零派生计算(SKILL.md §7);含同花顺金融数据 API(扶摇)短线六端点(涨停 / 炸板 / 跌停池、连板天梯、涨停统计、异动监控,需 `HITHINK_FINANCE_API_KEY`) |
| hithink-finance | vendor(2026-12-14,上游 MIT) | 同花顺官方金融数据 API(fuyao.aicubes.cn)的终端 Agent 契约手册,整目录拷自 Hithink-Tech-Org/Financial-API `skills/hithink-finance/`(见 VENDOR.md 与 LICENSE);**不注入研究线程**(取数由编排器执行,受控工具无网络),供本机 Agent 查 REST 契约;本仓库取数层用的是注册表里的首批子集 |
| style-detection | 参考 skill(2026-12-19) | 风格检测 SOP:风格池(中证500 / 中证1000 / 国证2000)对基准沪深300 的 20 / 60 / 120 交易日窗口收益与超额(百分点);计算经 `calc/style.py` `style_returns`、取数经 `quant_style_snapshot` 计算型端点;公共交易日对齐、样本不够留空 + 原因、指数日 K 价格维度缺口;**不注入研究线程**(与 data-access / hithink-finance 同处置),供本机 Agent 与人工对照口径 |
| company-research | 已实现并过审(Phase 0 + Phase 1 M2) | 个股研究六阶段 SOP:每阶段取数 / calc 函数 / Gate / 产物;report 骨架;§6 扩展数据使用规则(extra_findings / 知识档案裁决 / 指标与筹码经 calc) |
| valuation | 已实现(2026-08-22) | 成长股估值口径:扣非×4 PE / 前瞻 PE / TTM 分位 / PEG(扣非×4 ÷ 前瞻 CAGR)/ 前瞻 vs TTM 交叉验证 / 一致预期分歧 / 四锚消化年数与 30 倍锚三铁律 / 判读与常见错误;数字一律经 calc,不给价格锚 |
| earnings-analysis | 已实现(2026-08-22) | 财报拆解:累计 → 单季 → TTM / 同比 / 环比口径地图,扣非 vs 归母,季节性与报告期对齐,三表交叉,比率经 calc `ratio`(0.3.1),质量检查与判读模板 |
| industry-chain | 已实现(2026-08-22) | 产业链下钻与不可替代性:六步下钻 × 每层四问,物理硬筛子(扩产周期 / 良率 / 认证 / 替代路线),标签 tech_moat / capacity_moat / both / 待补 + 证据,"卡口越硬越贵"与预期差四问校准 |
| catalyst-risk | 已实现(2026-08-22) | 催化剂与风险(反证强制):催化剂四类与验证时点,风险十类与反证数据,裁决点标准写法,知识档案旧结论处理 |

SKILL.md frontmatter:显式写 `name`(≤64 字符)与 `description`。注入提示词时 frontmatter 会被去掉,只放正文。

改了某个 SKILL.md,下一次研究运行就会带上新版本;删掉或清空一个被 `STAGE_SKILLS` 引用的 SKILL.md,研究会在该阶段直接报错,不会在缺方法论的情况下照常跑完。
