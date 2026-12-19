# TSP 借鉴首批能力 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 executing-plans 按任务实施。此计划不要求启动子代理。复审遵循仓库的独立干净上下文要求。

**Goal:** 在现有工作台补齐数据状态展示与日线回测冻结重放，后续独立交付时间诊断和个股抽屉。

**Architecture:** 保留注册表、Python 日线引擎和 TypeScript 服务。数据状态读取现有健康报告；回测在引擎输入边界冻结实际消费数据，所有读取沿当前账户服务上下文。新增接口经现有 view/action 注册和鉴权进入，不增加研究工具权限。

**Tech Stack:** 现有 Node.js ≥22.18、Python ≥3.11、TypeScript、React、pandas、现有 ECharts，不引入新引擎或数据库。

**Spec:** [分析与设计](../../tick-stock-panel-analysis.md)，重点为 §4 A–D。

## Global Constraints

- 当前为实现与验收记录；按各步骤与状态说明区分已实现、自动化验证和部署验证，不将勾选等同生产验收。
- 快照放当前账户私有运行目录，不含凭据或真实交易台账；不改变 AI 隔离规则。
- 研究线程不增加 Shell、网络或任意文件访问权限。
- 回测页保持 Agent 对话入口，不增加旧参数表单，action 不由模型覆盖。
- 未取得数据写“未知/未验证/缺失”，不补 0、不伪装通过。
- 用户明确个人自用、部署在自己的 spark、不商用；非商业许可不作为排除开源模块复用或 Tivelo 接入的理由。首批保留现有引擎是为控制回归成本；复制或适配时保留组件声明，Tivelo Pro 另按实际包与凭证可用性评估。
- 代码实施前先执行 AGENTS.md §5 基线；完成后执行相关门禁，PG 未跑不得称通过。
- 界面测试使用 `web/test/helpers/render.ts`，测试可见行为，不新增源码文字比较断言。
- 不公开 push/tag/Release，不部署生产；若后续需要，另按现有授权和隐私检查流程处理。

## Review Focus

1. 健康报告过期、损坏或仅有单个样本：任务 1/2 必须显示检查范围与时间，不能标成全源健康。
2. 路径穿越、符号链接、跨账户 run_id：任务 3 必须拒绝，不借 raw_ref 绕过运行目录边界。
3. 基准或不复权辅助输入漏冻结：任务 3 必须断网重放并逐项比对成交与指标。
4. 时间诊断被取消、策略不支持重算或样本不足：任务 4 必须独立标态，不能返回通过。
5. 快速切股、退出账户、旧请求晚回：任务 5 必须阻止串数据并清理当前上下文。

## 文件结构与任务拆分

下列 Create 路径是拟新增文件；Modify 路径已核对存在。以任务 1–3 为首批，4–5 为可独立排期的后续工作；样本外验证和通用插件不属于本实施计划。

### Task 1：只读数据状态服务（1–2 人日）

**Files**

- Create: `orchestrator/src/finance/data_status.ts`
- Modify: `orchestrator/src/finance/register_tasks.ts`
- Test: `orchestrator/test/data_status.test.ts`
- Reference: `datasources/health.py`、`datasources/registry.json`

**Interfaces**

- 新增 `dataStatus(ctx: ServiceContext): Promise<DataStatusView>`，注册为只读 `data_status` view。
- `DataStatusView = { checked_at: string | null; sample_note: string; items: DataStatusItem[]; gaps: string[] }`。
- `DataStatusItem = { endpoint: string; source: string; capability: string; declared: boolean; ready: boolean | null; probe_status: 'ok' | 'partial' | 'failed' | 'timeout' | 'crash' | 'unverified'; checked_at: string | null; data_as_of: string | null; latency_ms: number | null; degraded: string | null; reason: string | null }`。
- capability 首版映射到 `daily/quote/calendar/financial/shortline/other`；映射仅供展示，不控制或重写现有数据路由。读取 registry 元数据及 `.local/health` 最新完整报告，扫描范围与大小应有限制；不从浏览器指定文件路径。

- [x] 写失败测试：`missing_report_is_unverified`、`malformed_report_is_gap`、`secrets_are_never_serialized`、`single_sample_is_not_global_health`；断言缺报告时 `checked_at === null`、端点为 `unverified`，响应不含环境变量值、命令 stderr 原文或本机绝对路径。
- [x] 在 orchestrator 运行 `node --test test/data_status.test.ts`，确认新增接口未实现时失败。
- [x] 实现读取与校验。复用既有路径安全工具；报告过期仍保留原时间与状态，页面解释为历史记录。错误只返回脱敏分类；凭据 readiness 从 registry 的 auth_env 存在性判断，不序列化环境对象；无凭据要求可为 true，未知为 null。不发联网探针。
- [x] 运行上述测试和 `npm run typecheck`；预期全部通过。验证同一报告多次读取不触发 fetch 或改写报告。
- [x] 检查 diff 后本地提交 `feat: expose read-only data status`。

**状态(2026-12-18)**:完成,提交 `9c5749e`。定向测试 `orchestrator/test/data_status.test.ts` 6/6;`npm run typecheck` 通过;多次读取同报告不触发 fetch / 不改写(mtime 断言覆盖)。orchestrator 完整套件与 Windows 环境基线(41–51 浮动)的对照在后台跑,结果补记到 `docs/fork-maintenance.md` 基线一节。

### Task 2：系统配置的数据状态区域（1–2 人日，依赖 Task 1）

**Files**

- Create: `web/src/verticals/finance/components/DataStatusPanel.tsx`
- Modify: `web/src/verticals/finance/pages/Settings.tsx`
- Test: `web/test/data_status.test.ts`

**Interfaces**

- 消费 Task 1 的 `data_status` view，沿现有 backend view 调用模式。
- `DataStatusPanel({ view }: { view: DataStatusView })` 只渲染；容器负责请求、错误与手动重读。类型沿现有前后端契约组织，不引入运行时后端源码到浏览器。

- [x] 写失败测试：未验证显示“未验证”，有 checked_at 无 data_as_of 显示“数据日期未知”；失败显示原因；partial + degraded 可见回退；样本说明和最近检查时间可见。
- [x] 在 web 运行 `node --test test/data_status.test.ts`，确认缺组件导致失败；沿当前 package.json 的原生 TypeScript 测试方式。
- [x] 实现状态表和“重读报告”。重读只拉服务端状态，不等同重测；页面明确报告样本与时间，权限不足沿当前 401/403 行为处理；不增加输入 key 的表单。
- [x] 运行定向测试、`npm run build` 和 Settings 相关既有测试；预期通过。
- [x] 真实 Chromium 合成夹具核查窄屏空报告可解释（2026-12-19，390px）；生产真实报告仍以部署后的接口验证为准。
- [x] 本地提交 `feat: show datasource status in settings`。

**状态(2026-12-18)**:完成,提交 `1439c45`。`web/test/data_status.test.ts` 2/2(渲染断言走 render.ts,可见内容;backend 打 `/view/data_status` 的 GET 形状);Settings 相关既有测试(data_status + lazy_routes + sec_contact_card + shell_ux + branding_card + ai_settings_persistence + stock_dossier)18/18;web 全量 548/548;`npm run build`(tsc + vite)通过。顺带修复:`research_cancel.test.ts` 第 4 测在 54b2554 改轮询契约后一直未对齐(`pickSeq is not defined`),按新契约补齐 vm 上下文与 clearInterval 模拟,单独提交 `f6daae9`。窄屏/空报告的人工浏览器核查未跑(见上面留空的复选框)。

### Task 3：日线回测冻结输入及重放（5–8 人日，可独立于 Task 1/2）

**Files**

- Create: `backtest/input_snapshot.py`
- Modify: `backtest/loader.py`、`backtest/run.py`、`backtest/run_card.py`、`backtest/cli.py`
- Test: `backtest/tests/test_input_snapshot.py`、`backtest/tests/test_run.py`
- Reference: `backtest/models.py`、`backtest/engines/china_a.py`、当前回测受控工具目录。

**Interfaces**

- 在 `input_snapshot.py` 定义 `SnapshotRef`（schema_version、snapshot_id、manifest_sha256），`freeze_inputs(run_dir: Path, frames: Mapping[str, pd.DataFrame], metadata: Mapping[str, Any]) -> SnapshotRef` 和 `read_inputs(run_dir: Path, ref: SnapshotRef) -> dict[str, pd.DataFrame]`。
- schema_version 首版为 `1`；manifest 包含相对文件路径、SHA-256、行数、列名/dtype、日期范围、市场、复权口径、来源、角色（stock/benchmark/constraint）、有效配置与策略/引擎版本指纹。禁止 pickle；使用显式 JSON 表结构及 dtype 恢复，非有限值拒绝或按既有空值契约处理。
- 冻结的是最后喂给引擎的输入，包括基准与原始涨跌停辅助字段；不是重抓一次网络数据。先审计 loader/engine 实际消费点，若 frames 未覆盖全部约束数据，应扩展 manifest 角色，不能宣称已完整冻结。
- `run_card.reproducibility.input_snapshot` 为可选 `SnapshotRef`；旧运行缺该字段保持可读。
- CLI 增加维护者离线重放入口，沿当前命令结构接 `--replay-run <run_id>`；由当前账户上下文解析运行目录，不能接受任意绝对路径。重放写新运行并保留 parent_run_id，冻结参数不能被模型或额外 flags 覆盖；未知策略/版本不匹配拒绝重放。首版不必把重放入口暴露给 AI。

- [x] 写失败测试：相同输入重复冻结指纹相同；更改一根 bar 指纹变化；缺文件/篡改拒绝；manifest 含 `../`、绝对路径、符号链接或其他账户引用拒绝；未发布临时目录不被识别；旧 run_card 正常读取。
- [x] 用 `.venv/Scripts/python.exe -m pytest backtest/tests/test_input_snapshot.py -q` 验证缺实现失败。
- [x] 实现规范化序列化、哈希、临时目录写入、原子发布、只读验证和版本校验。数据源条款允许的范围才开启持久冻结；写失败在运行结果标明“未保存快照”，不得生成有效重放引用。
- [x] 集成 loader/run，在真实引擎输入准备完成后冻结；实现离线 loader 读取与 CLI 重放。不要在普通回测的失败分支静默切到历史快照。
- [x] 添加集成测试：小型 A 股样本含停牌、涨跌停、基准；禁用所有 fetch 后重放，逐笔成交、费用、每日权益和关键指标与原运行一致；跨账户拒绝；历史缺快照提示不能重放；原数据缓存改动不影响已冻结输入。
- [x] 运行 snapshot、run、loader、engine_rules、constraints、report_data 相关 pytest 和 mypy；预期通过。确认产物无凭据与绝对路径，统计小样本快照体积并写入文档；未测试全市场规模不得声称支持大规模。
- [x] 更新 `backtest/README.md` 的冻结/追溯区别和 CLI 用法，本地提交 `feat: freeze daily backtest inputs for replay`。

**状态（2026-12-18）**：全部落地。新增 `backtest/input_snapshot.py`（SnapshotRef / freeze_inputs /
read_manifest / read_inputs / SnapshotLoader / engine_fingerprint / strategy_fingerprint），
`loader.cached_frame`、`run.py`（`_Guarded` 冻结点、`run(freeze=…, freeze_meta=…, parent_run_id=…)`、
`Result.input_snapshot`、`replay_run`）、`run_card.patch_reproducibility`、`cli.py`
（`VRA_DATA_ROOT` 落盘 + `{"action":"replay","run_id":…}`，只接受 run_id）与
`orchestrator/src/service.ts` runTool 注入 `VRA_DATA_ROOT`。测试：`test_input_snapshot.py`
（21 项）+ `test_run.py` 追加 11 项（含停牌/涨停封板/基准的小样本离线重放逐字节比对）+
新文件 `test_cli_replay.py`（13 项，真实子进程持久化与离线重放）；backtest 全量 643 通过、
mypy 干净、orchestrator typecheck 通过。约束数据在 config 层 → 进 manifest 元数据，
开在线富化的运行重放拒绝（README 已写明，不宣称冻结了帧外约束）。快照体积实测：
2 只 A 股 + 基准 × 1215 根 × 7 列 ≈ 283 KiB。计划里 `--replay-run <run_id>` 的旗标写法按
「沿当前命令结构」落为 JSON stdin 的 `action: "replay"`（cli 本来就是 JSON 入口，没有旗标）。

### Task 4：内置日线策略时间诊断（3–5 人日，依赖 Task 3）

**Files**

- Create: `backtest/temporal_check.py`
- Modify: `backtest/validation.py`、`backtest/run_card.py`
- Test: `backtest/tests/test_temporal_check.py`

**Interfaces**

- `check_temporal_consistency(inputs, recompute, cutoffs, *, cancelled) -> TemporalCheckResult`；inputs 来自已验证快照；recompute 必须从基础数据重算并返回按日期/代码索引的数值特征和信号，不能直接切片预计算信号。
- `TemporalCheckResult` 含 status、cutoffs、difference_count、最多 5 条差异样本、reason；status 枚举为 `no_difference_sampled/changed/insufficient/unsupported/error/cancelled`。
- 最多 3 个有效交易截点，固定选择首、中、末有效候选；比较容差 `rtol=1e-6, atol=1e-7`，空值与空值相等；截点后需有可删/扰动数据，否则 insufficient。

- [x] 写失败测试：人工 `shift(-1)` 策略报告 changed，纯历史滚动策略为 no_difference_sampled，单日为 insufficient，异常为 error，取消为 cancelled；非确定性基线给 reason，不能武断称未来依赖。
- [x] 运行 `.venv/Scripts/python.exe -m pytest backtest/tests/test_temporal_check.py -q` 确认失败。
- [x] 实现截断与确定性扰动副本；有差异时重复原输入复算；不触碰原快照、缓存或成交结果，不执行用户上传任意 Python。
- [x] 将结果加入运行卡可选诊断字段，先供报告解释；执行器不支持回调时返回 unsupported。断言所有变体跑完后原输入哈希未变。
- [x] 定向 pytest 和 mypy 通过后本地提交 `feat: diagnose temporal dependence in daily backtests`。

**状态（2026-12-18）**：已交付（`6ebf782`）—— `backtest/temporal_check.py`
（`check_temporal_consistency` + `TemporalCheckResult`；基线确定性探针 → 截点后确定性副本
（perturb 逐列固定因子 / truncate 删行）→ ≤截点比较（rtol=1e-6, atol=1e-7, 空值==空值,
缺信号按差异计）→ 差异时原输入复算确认才报 changed；截点取首、中、末有效候选 ≤3；
六态枚举，取消 / 不支持 / 样本不足都不算通过）。`run_card.patch_temporal_diagnostic`
（可选诊断字段 + md 段，无卡返回 None 不造卡）；`validation.run_temporal_diagnostic`
（读已验证快照、排除 `INDEX:` 基准帧、执行器没给回调时从 manifest 元数据解析内置策略，
解析不出 → unsupported）。CLI 的 run / replay 请求接受 `temporal_check: true` ——
计划里的开关按 Task 3 同一决定落为 JSON 字段（cli 是 JSON 入口，没有旗标）；重放仍然
只接受 run_id + 展示开关，冻结参数不可覆盖；首版 catalog 不宣传。测试
`test_temporal_check.py` 37 项（35 单测 + 2 真实子进程 E2E，重放那条把取数层换成会炸的
桩）；RED 先确认（ImportError）；backtest 全量 669 通过、mypy 干净（125 文件）。
原输入哈希与快照文件哈希在全部变体跑完后不变（测试断言）。README 新增诊断一节。

### Task 5：跨榜单个股抽屉（2–4 人日，可独立）

**Files**

- Create: `web/src/verticals/finance/components/StockPeekDrawer.tsx`
- Modify: `web/src/verticals/finance/pages/Watch.tsx`、`web/src/verticals/finance/shortline/StockFlowSection.tsx`
- Reference: `KlineCard.tsx`、`CompanyDossierCard.tsx`、现有对话上下文登记与退出清理机制。
- Test: `web/test/stock_peek.test.ts`

**Interfaces**

- `StockPeekDrawer({ symbol, onClose }: { symbol: string | null; onClose: () => void })`；首版接盯盘中的个股资金流列表，不同时扩展所有榜单。
- 内部只复用公开行情和公司档案；图表展开再挂载，禁止读取 holdings/trades 台账。沿既有规范化代码与 market 判断，非法代码不发请求。

- [x] 写失败测试：点击市场股票可打开，Esc/关闭返回原页，symbol=null 不请求；A 切到 B 后 A 晚回不展示；退出清除内容；公开上下文无个人成本/数量/盈亏。
- [x] 按 web 现有 loader 运行 stock_peek 定向测试，确认失败。
- [x] 实现抽屉、焦点返回、请求取消/代次检查与按需加载；保留原列表组件挂载及筛选，关闭时撤销该抽屉的上下文登记。
- [x] 跑定向测试、既有 kline/stock_dossier/watch 测试和 web build；用真实浏览器核对切股、键盘操作和窄屏，若只是自动化验证结束后关闭浏览器。
- [x] 本地提交 `feat: inspect public stock details from watch lists`；云图等入口作为后续同组件扩展，不先复制多套详情页。

**状态（2026-12-18）**：已交付（`3163272`）—— `StockPeekDrawer`：右侧抽屉，只挂两张公开卡
（公司档案挂载即取，K 线「展开走势图」才挂载取数）；认不出的代码当场说认不出（两张卡都不
挂载、零请求）；`symbol=null` 什么都不渲染；Esc / 关闭按钮 / 点背景关闭，焦点打开落关闭钮、
关掉还给打开它的元素（ConfirmDialog 同一套约定）。切股防串数据三层：卡的 `seq` / `got.symbol`
守卫 + 抽屉把档案 / 读数按「是哪只的」记下来、推导再对一遍规范化代码 + `peekContext` 同款对齐
（A 的晚回不展示、不进 B 的上下文）。AI 上下文：纯函数 `peekContext` 只拼公开事实
（`dossierSummary` + `indicatorContextText`，没到的照实写「还没到」，无个人成本 / 数量 / 盈亏）；
`useAiPage` key `watch:peek:<代码>`，抽屉开着接管登记，`FlowTab` 用 `contextPaused`（enabled=false
既不登记也不清）让出，切分页收起抽屉（避免与 LiveTab / IntradayTab 的登记打架）。层级：抽屉
`z-[35]` —— 盖住页面内容但留在 AI 入口触发钮（z-40）/ 面板（z-50）与侧栏（z-50）之下，开着抽屉
也能点「问 AI」；ConfirmDialog z-[80] 仍最上；面板 `pt-12` 给悬浮 AI 入口钮让位。
**偏离**：计划 Files 未列 `FlowTab.tsx`，名称按钮 → 页级抽屉必须经它透传 `onPickStock` /
`contextPaused`，一并修改。测试 `web/test/stock_peek.test.ts` 5 项（null / 非法代码 / 合法代码
dialog 语义 / peekContext 公开门 / 行按钮有无），RED 先确认（4 项模块缺失 + 行按钮 0≠8）；
web 全量 553 通过、`tsc --noEmit && vite build` 干净。**未跑**：真实浏览器核对（切股、Esc /
焦点、窄屏）—— 本会话无浏览器自动化工具（playwright / puppeteer / jsdom 均未装），5940 被
无关进程占用、API 未起；与 Task 2 数据源页同一模式，待启动 `scripts/start` 后人工核对
（盯盘 → 资金流向 → 个股 → 点名称）。

## 统一交付检查

### 2026-12-19 复核修复与浏览器验收补记

R1–R3 已修复：缺日期行计差异、日线/日历语义优先归类、外部降级说明不透传。
诊断默认同时执行扰动与截断并保留各自结果；抽屉改为允许访问外部 AI 的非模态侧面板。
真实 Chromium 合成夹具回归已执行：点击榜单、Esc、焦点归还、A 晚回不覆盖 B、
AI 上下文归属、外部导航及后退、测试登录态卸载/重挂、390px 空报告均通过。
测试文件为 `web/test/browser/tsp_review.{html,tsx,py}`，不调用真实用户台账或模型。
上文各任务状态中的“未跑浏览器”保留为当时记录，本补记更新其当前状态；真实生产业务不等同合成夹具。
全量本地 web 555 项通过且构建通过；Python 1958 项通过，2 项为基线同一 Windows 符号链接权限失败；mypy 127 文件无问题。
独立干净上下文只读复审未发现阻塞问题。样本外验证、Tivelo 适配与更完整的执行指纹仍留后续。

- [ ] 后续样本外验证或分钟回测立项前，单独做引擎适配验证：在隔离环境接入 Tivelo 开源引擎，用同一组小型 A 股日线输入比较 T+1、停牌、涨跌停、费用、成交与权益；记录 Python/依赖兼容性、spark CPU/内存占用与适配代码量，形成继续现有引擎/适配复用的决策。Pro 不作为验证前置条件，此项本轮尚未执行。

- [x] 每个工作包更新分析文档对应状态，注明定向测试、完整门禁、未跑项目与已知环境限制。（2026-12-19 收口：分析文档 §6 补「批次收口」段；完整门禁 = orchestrator 全量 1595 → 1528 通过 / 43 失败 / 16 跳过 / 8 取消（43 项逐条核过全在 Windows 环境带内）+ typecheck、web 555/555 + build、pytest 1948 / 2（同一 symlink 环境限制）、mypy 127 文件 0；未跑项 = 人工浏览器核查（数据源分页、抽屉切股 / Esc / 焦点、雷达收件箱、`/quant/style`，待 `scripts/start` 后补）与 Tivelo 引擎适配验证。）
- [x] 先做一轮独立干净上下文只读代码审计，修复具体发现后复验受影响范围；不能把模型别名当验收证据。（2026-12-19：code-reviewer 在独立干净上下文只读复审批次 16 个提交（`9c5749e`…`4d37c61`，含板块热度两修），verdict **SHIP** —— CRITICAL 0 / HIGH 0 / MEDIUM 1 / LOW 1，无合并阻塞；雷达隐私切分、不荐股、Core 纯净度、重放 / 时间诊断、不补零与 data_status 脱敏逐条核过成立。两项建议跟进当日修复：`c9f4c96`（重放确定性校验运行时强制——重冻结没产出快照或指纹与源不符 → SnapshotError 拒绝，走 `handle_replay` 既有拒绝路径；`quant_style_snapshot` 基准日 K 不足 2 天 → `DataNotAvailable` 带具体原因；新增测试 3 项，RED 先 3 failed → GREEN 定向 replay/freeze 12 + quant_style 11 过）与 `fa5dfce`（scenario_replay 路径 sum `cast` 注解——`.venv` 重建后新解析的 stub 暴露既有 `sum(Any)` union-attr，运行时无变化）。复验受影响范围：全量 pytest **1951 / 2**（同一 symlink WinError 1314 已知类）、mypy **127 文件 0**、scenario 测试 18 过。）
- [x] Task 1–3 完成即可形成第一批交付，4/5 可分别合入；样本外验证另写独立设计与计划。（2026-12-19：Tasks 1–5 已分别合入 `9c5749e`、`1439c45`+`f6daae9`、`e182ee8`+`d978ba0`、`6ebf782`+`c9668bb`、`3163272`+`57aa2a8`；同批另有板块热度两修 `d440456` / `a4b13b4`、预警雷达 `48293c7`+`fbb695e`、风格检测（本批提交）。样本外验证维持后续独立设计。）
- [ ] 生产部署和公开发布若后续开展，执行仓库要求的凭据/历史/非代码入口隐私检查；本计划本身不授权公开 push。（2026-12-19：本轮无公开 push、无部署、无 Release——不适用；后续开展时按 AGENTS.md §6.5 执行。**同日补记**：仓库主人随后指示推送与部署——§6.5 扫描通过后 push `720e7ee..75a7546`（22 提交）并在 spark 部署至 `75a7546`，探针全过，见 fork-maintenance.md「推送与部署」条；Release / tag 仍未做，需另行授权。）
