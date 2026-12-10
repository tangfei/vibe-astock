# Fork 维护说明

> 用途：任何新会话 / 新 Agent 读完这一篇就能接手本仓库的状态。维护者：仓库主人本人。更新：2026-12-11。

## 仓库与部署

- 本地：`C:\projects\vibe-astock`。`origin = git@github.com:tangfei/vibe-astock.git`（**个人 fork，提交都推这里**）；`upstream = git@github.com:simonlin1212/vibe-astock.git`（上游 Vibe AStock）。
- spark（云端，日常使用入口）：`/home/admin/projects/vibe-astock`，systemd 用户服务 `vibe-astock.service` + `vibe-astock-qwen.service`；端口：页面 5940、API 8770（另有 18771）。部署密钥 `~/.ssh/vibe_astock_deploy`（GitHub deploy key，带写权限）。
- 部署流程：本地 commit → push origin main → spark 上跑 `scripts/deploy.sh`（拉 origin/main → 只给变了的装依赖 / 重打包 → `systemctl --user restart` → API / 页面健康检查；spark 上未提交的 `web/index.html` 注入会被自动 stash 再还原）。没有新提交时加 `--force` 才会重打包重启。健康检查带 Bearer 令牌（`VRA_API_TOKEN` 或 `.local/api.token`）——`/health` 跟其余路由一样在鉴权后面，裸探针会把活着的 API 报成死；合并若更新了 `deploy.sh` 自己，先拷新版本重执行一次（bash 握 inode，在跑的旧版会跑完后半程），`DEPLOY_REEXEC=1` 防循环。
- spark 上 `web/index.html` 有一处**未提交**的自托管模型预配置脚本（部署时注入），pull 时别覆盖；要不要提交由维护者定。
- `scripts/setup` / `setup-windows.ps1`：**装了 uv 就用 uv** 建虚拟环境与装 Python 依赖（系统没有够新的 Python 时 uv 会取一个受管理的解释器）；没装照旧标准库 venv + pip。uv 本身出错直接报错停下，不静默混用两条路径。
- **可选容器化部署**：仓库根 `Dockerfile` + `docker-compose.yml`（详见 [docker-deployment.md](docker-deployment.md)）。与 systemd 路径共用 `.local/`，互不冲突；spark 日常入口不变。容器路径默认自带 PostgreSQL `db` 服务（compose 给应用设好 `VRA_PG_URL`）；基础镜像与 npm / pip / Debian 源都可走镜像地址（Dockerfile 构建参数 + `.env`，见 docker-deployment.md「镜像加速」）。
- ⚠️ **`desktop/` → `web/` 改名后的第一次部署**：spark 那处未提交注入先被 stash；快进合并把 `desktop/index.html` 变成 `web/index.html` 后，`git stash pop` 会冲突（deploy.sh 会记一行「stash pop 有冲突」并继续，不会中断部署）。事后手工把注入脚本挪到新 `web/index.html`，stash 条目还在列表里，可 `git stash show -p` 对照。
- 2026-12-10 部署后清理（spark 已做）：未跟踪的 `desktop/` 残留（220M node_modules）删除；注入脚本挪回 `web/index.html`（仍未提交，沿用「提交与否由维护者定」）；`.runtime/connect_ai.py` 里的 `desktop/index.html` 路径改 `web/index.html`。
- 持久化层：**两种后端、同一套迁移契约**（`orchestrator/src/persist/db.ts`）——默认 SQLite（`node:sqlite`，Node ≥ 22 自带，零第三方依赖）落在 `<dataRoot>/state.db`；设了 `VRA_PG_URL`（postgres://…）切 PostgreSQL（pg 驱动懒加载，不配不加载）。迁移走 `schema_migrations` 表——加迁移 = 往 `MIGRATIONS` 数组追加一条，老库重开时补跑没见过的版本（SQL 写得两边通用，占位符 `?` / `$1` 分后端）。容器路径由 compose 自带 `db` 服务并设好 `VRA_PG_URL`；spark / systemd / 免安装包路径保持 SQLite 默认。**切后端不搬数据**（两边 settings 各自独立）。第一个住户是 `settings` 表（key-value）：`vr-theme`（主题 id）是第一个安装级默认值。API：`GET /settings` 读全量、`PUT /settings/<key>` 写单键（Bearer 鉴权同其余路由）。web 侧：按浏览器的选择仍走 localStorage（优先），没有才跟安装级；改主题两边都写。pg 后端的门控测试：`VRA_PG_TEST_URL` 指向真库才跑（`orchestrator/test/settings_db.test.ts`）。
- 2026-12-10 修复：①主题 token 四套移出 `@layer base`——实测 tailwind 3.4 构建会把层里纯类选择器的 token 块整块吞掉（注释留着、规则没了），浅色主题于是只亮得起来自无层区的 `.ai-surface`，系统配置里的主题选择器点了「没有效果」；首帧内联脚本改读 `vr-theme`（旧 `vra-theme` 键与 `data-theme` 属性已无人消费），类名与 `useTheme.applyThemeClasses` 对齐。②浏览器标签页标题在 Layout 拉到 branding.json 后改写成品牌字标（main.tsx 首帧先写 `PRODUCT_NAME`）。③系统配置页上传 logo 报「请求体过大」：`POST /view/<名字>` 的请求体上限改为按视图声明（`ViewDef.bodyMax`，默认 256KB），branding 给 1MB（256KB logo → base64 后 ~342KB，旧的统一上限装不下）；真正的守门仍是 `checkedLogo` 的解码后字节数。④标语小字去掉：`PRODUCT_TAGLINE` 两份 brand.ts 默认空（侧栏字标下那行小字与顶栏「本地 A 股短线工作台」都不显示），系统配置页可自填（空 = 不显示，后端允许写空标语）；README / AGENTS.md 定位文案同步为「A 股工作台」。⑤持久化后端可切 PostgreSQL（`VRA_PG_URL`，见上面持久化层条目）+ Docker 构建 / 镜像站加速参数（见 docker-deployment.md「镜像加速」）。⑥AI 接入状态徽章从侧栏顶部移到**左下角**（与折叠按钮同一行，点进系统配置；侧栏收起时只留一个状态点，接入 = 主色点、未接入 = 灰点），顶部品牌区只留字标与可选标语；AGENTS.md §6.4 的「左下角只保留折叠图标」同步改为「左下角 = AI 接入状态 + 折叠图标」。
- 2026-12-10 风格族重构（同日，接上面①）：主题从「四套独立深浅」改成「**六族 × 明亮 / 黑暗双模式**」——`vr-theme` 记族（moye/dailan/xuanzhi/qingci + 新月白 yuebai/缃叶 xiangye，旧 id 全保留），`vr-scheme` 记模式（只进这台浏览器的 localStorage，不写安装级）；顶栏按钮在**族内**翻明暗（不再在两族之间跳），系统配置里选族；`index.css` 每族两块（`.theme-<id>` 明亮 + `.theme-<id>.dark` 叠加，12 块全在无层区，`:root` = 墨夜×黑暗兜底、与 `.theme-moye.dark` 逐字同步）；首屏脚本读两个键、旧值 `dark`/`light` 迁移到墨夜/宣纸；字栈与圆角单源（`tailwind.config.ts` 吃 `:root` 的 CSS 变量）；侧栏 icon 线宽统一 1.75、选中态 `::before` 标记、整行一个 hover 单元、间距进 4px 格；输入面 `bg-black/20` → `bg-background/60`、日期控件去掉写死的 `[color-scheme:dark]`。`theme.test.ts` 六项含跨文件同步守卫（THEMES ↔ 首屏 defaults ↔ index.css 块、每块 20 槽、`:root` ≡ `.theme-moye.dark`）。
- 2026-12-11 资金流向 / 市场云图 / 指数贡献分板块落位（详见「后续功能落位」表四行）：**本波不加新迁移**——子视图选择、面积口径、选中指数这类新偏好全走浏览器侧（URL / useState），不是安装级；`settings` 表第一个住户仍是 `vr-theme`。迁移落点（用户问「migrations 在哪」的答案链）：`orchestrator/src/persist/db.ts` 的 `MIGRATIONS` 数组 + `schema_migrations` 表，加迁移 = 追加一条，老库重开自动补跑没见过的版本；配方也写在 [docker-deployment.md](docker-deployment.md)「数据库(PostgreSQL)」。
- 2026-12-11 spark 部署冒烟（dc010f5 后）：盯盘四分页 + `/watch/flow` `/watch/map` 深链全 200、dev server 编译出新模块；板块资金流现取 496 板块 ✓；指数贡献十指数全通——上证综指 2239/2239、深证成指 500/500、北证50 50/50（**920 开头成分行情全部取到，missing_quotes 0**，README 旧顾虑关闭）；新闻两源 50/50 条可解析 ✓（np-weblist / cls.cn，不走 clist）。东财 push2/clist 上游故障（02:02 起，spark IPv4/IPv6 与本机同败、兄弟路径 stock/get·push2his·datacenter·quote·腾讯全 200，判定非本仓库）：个股资金流与市场云图降级态实测——缺口诚实写出、云图 totals 记「缺」不填 0；恢复后复测全量。云图视图取数超时随之从默认 180s 提到 300s（`TREEMAP_FETCH_TIMEOUT_MS`：60 页 + 跨进程串行锁排队）。
- 本地环境：Node 22.22 / Python 3.13（`.venv`），`scripts\setup-windows.cmd` 已跑完；doctor ok 12 / warn 1 / fail 0（warn = 本机订阅 CLI 未登录，不影响模型 API 通道）。
- 本机取数走 Clash Verge：`xueqiu.com` 等国内域名已加 DIRECT 规则（`profiles/<当前档>.yaml` 的 prepend，不是 `Merge.yaml`）；行情域名掉进代理兜底会被雪球 WAF 拉黑（403 Seek IP Blacklisted）。

## 本 fork 已移除（2026-12-10）

| 内容 | 涉及 |
|---|---|
| 新版提示（GitHub 更新检查） | `orchestrator/src/update_check.ts`、`/update` 路由、`UpdateBanner`、`UpdateSettingsCard`、`lib/update.ts`、`VRA_UPDATE_CHECK` 环境变量 |
| 从旧版导入（Python v1.x 迁数据） | `orchestrator/src/finance/va_import.ts` + `va_import` 视图、`VaImportCard`、`lib/vaImport.ts`、免安装包启动提示与包说明文案 |
| 免责声明条 | `components/ui/Disclaimer.tsx`（原 17 个页面底部） |
| 侧栏左下角推广入口 | phoenixtree.ai 链接、作者 X、GitHub 图标（只保留折叠按钮；2026-12-10 起 AI 接入状态徽章也移到左下角） |
| 历史文档与上游公开材料 | `CHANGELOG.md`、`README_en.md`、根 `NOTICE`、`docs/` 下 32 篇验收 / triage / 历史方案 |

- 相关测试同步改过：`ui_boundary` / `workspace_visual` / `symbol_search` / `portable` 改成「不得出现」守卫；`readme_numbers` / `release_version` / `source_delivery` / `service_api_mcp` 只核中文 README。
- **保留**：根 `LICENSE`（Apache-2.0）与 `backtest/LICENSE.upstream` + `backtest/NOTICE.md`（回测引擎移植自 [HKUDS/Vibe-Trading](https://github.com/HKUDS/Vibe-Trading)，MIT 归属）——这是许可证义务，别删。
- 台账里 `migrated_from: "va:…"`（旧版导入标记）与复盘的 `imported` 展示分支**保留**：spark 上已有数据带着这些标记，读旧数据要用。

## 上游同步

- `git fetch upstream && git merge upstream/main`；冲突高发区：`README.md`、`AGENTS.md`、`orchestrator/src/brand.ts` 与 `web/src/verticals/finance/lib/brand.ts`（后两份**必须同值**）。
- 短线视图单独登记在 `orchestrator/src/finance/shortline/register.ts`，与 Vibe Research 的视图注册分开，合并时不打架；新功能尽量放 `orchestrator/src/finance/` 或新目录，减少冲突面。
- 不是短线专属的底座修复，考虑回补上游；上游的发布纪律（AGENTS.md §6.3–6.5）在本 fork 仍照做。
- **2026-12-10 改名：`desktop/` → `web/`**（它是浏览器前端，不是桌面客户端；仓库内的引用已全部同步改完，仅剩两处 `desktop` 字样是有意保留的：`source_delivery` 测试里「已撤销的原生客户端文件名」棘轮、`windows_support` 测试里任意的机器名夹具）。合并上游时，上游**修改** `desktop/` 下的既有文件，git 会按改名跟随合进 `web/`；但上游**新增**的文件不跟随改名——合并后看到多出 `desktop/<新文件>` 就手工 `git mv desktop/<新文件> web/<新文件>`。

## Windows 验证基线（2026-12-11）

- `orchestrator`：`npm test` **1511 项 → 1452 通过 / 43 失败 / 16 跳过**；失败数在连跑里 42–45 之间浮动，稳定核心约 41 项**全部是 Windows 环境限制，不是代码问题**：
  - 符号链接类（约 14 项）：非管理员 / 未开开发者模式时 `symlink()` 报 EPERM；开 Windows 开发者模式后重跑即可绿；
  - POSIX 权限位（`438 !== 384`）、`python3` 不存在（退出码 9009，含 `tool_catalog_gate` 拉起 backtest）、`/` 与 `C:\` 路径假设（`page_query` 参数键两条、`registry` 的 `fetchArgv` 一条：`.venv/bin/python` 在 Windows 是 `Scripts/python.exe`）、agent wrapper 与进程树类（`agent_windows_wrapper_unsupported`）——上游测试的 POSIX 假设，CI 的 Windows 机只跑契约子集；
  - 另有 1–4 项并行负载敏感的抖动（涨停结构 / 板块热度 / 自选分批等，单独重跑即绿），别当代码问题修；
  - 文档门禁三件全绿：`readme_numbers` 4/4、`ui_boundary` 13/13、`registry` 的 CATALOG↔注册表逐 id 比对；`npm run typecheck` 通过。
- `web`：`npm test` **441/441**（2026-12-10 基线 425 + 本波新增 16：treemap_scale 5、market_treemap 5、stock_flow_section 3、index_contrib 2、board_flow_section 1）、`npm run build` 通过（只有既有的 chunk 体积提示）。
- Python（2026-12-10 起可本机跑）：`pytest` **1696 通过 / 2 失败**，2 项失败全是 `os.symlink` 的 `WinError 1314`（客户端无「创建符号链接」权限），与 orchestrator 的 symlink 类同一环境限制；`mypy` 115 个源文件 0 问题。
  - 前置：测试侧文本 IO 已全部钉死 `encoding="utf-8"`（GBK 区域设置下不钉会炸 29 项，见 f58e39d）；`mypy.ini` 注释是 ASCII（mypy 用 configparser 按区域编码读它，中文注释在 GBK 机器上崩的是 mypy 本体）。
  - 装 pytest / mypy 用 **uv**（`uv pip install --python .venv/Scripts/python.exe pytest mypy`）：这台机器 pip 直连 PyPI 报 `ConnectionAbortedError 10053`，uv 秒装；curl 通、代理 7890 不通，属 pip 自身的网络路径问题。
- 验证命令：`orchestrator`：`npm test && npm run typecheck`；`web`：`npm test && npm run build`；Python：`.venv` 里 `python -m pytest calc/tests backtest/tests .agents/skills/data-access/scripts/tests -q && python -m mypy`。

## 后续功能落位

| 功能 | 后端 | 前端 | 数据 / 计算 |
|---|---|---|---|
| 选股（条件筛选） | `orchestrator/src/finance/candidates.ts`：范围表 `UNIVERSES`（自选 / 持仓 / 指数成分）、指标表 `METRICS`；**纪律是只排除、不排名、不打分** | `pages/Candidates.tsx` + `lib/candidates.ts` | 新指标进 `calc/` 纯函数（契约见 `calc/SPEC.md`）或取数层计算型端点 |
| 策略筛选（门槛 + 打分，2026-12-10 已落位） | `orchestrator/src/finance/strategy_screen.ts` → 登记视图 `strategy_screen`；两段筛：先批量行情过 ST / 成交额 / 市盈率，过了的逐只深筛（分红送转、财报三表、主营按地区、十大流通股东，`pool(4)`，上限 `deep_cap`，超出写缺口）；硬门槛逐条判满足 / 不满足 / 缺数据，100 分打分逐维度给算式，缺分维度按其余权重归一并标注；改革催化没有数据源恒缺分；按总分排前 N 只，缺数据的不进前名单。另有 MD 导入写动作（`strategy_import.ts`，12-10 落位）：`POST /view/strategy_screen`（bodyMax 2MiB）把粘贴的策略文档交给当前接入的 AI 一次性提取门槛与权重（结构化问答、逐字段钳制、`parseStrategyRules` 复核；截断 / 空区域 / 空串逐条进 warnings，不静默回退），只交文档本身、持仓成交不进提示词 | `pages/StrategyScreen.tsx` + `lib/strategy.ts`（导航在研究工具最后、候选池之后）；规则页面上改、本机记住；「从策略文档导入」段提取结果只是草稿，点「填入表单」才进表单、不自动筛选；范围是持仓时名单与逐只结果不发 AI | 已有端点组合：`tx_quotes_batch` + `em_dividend_history`（registry 声明了 `args.page_size`，函数默认值不变）+ `sina_cashflow` / `sina_income_statement` / `sina_balance_sheet` + `em_main_business` + `em_top10_free_holders` + `chinabond_yield_curve`（10 年国债基准）；MD 导入的 LLM 走 `chat.ts` 一次性结构化问答（与标题翻译同一条路，`persistent:false` 不写盘）；纪律：输出是供逐项复核的门槛判定与得分，不是买卖建议 |
| 预警雷达 | `orchestrator/src/finance/schedule.ts` 加 `ScheduleDef`（北京时间、交易日门判定）；盘中异动 `shortline/watch.ts`；两次运行证据差分 `alerts.ts`；推送走 Core `notify.ts` | `pages/Inbox.tsx`、`pages/Watch.tsx`、`shortline/LiveTab.tsx` | 新触发源 = 新 `ScheduleDef` + 端点；只报事实，不写「建议关注」 |
| 风格检测 | 新 SOP skill：`.agents/skills/<name>/SKILL.md`（脚本写法照 `data-access/`） | `web/src/verticals/finance/` 加页面 + 视图登记 | 确定性指标进 `calc/` 或计算型端点（信封模式照 `cn_shortline_*`：`extra.result` / `text` / `computation`） |
| 板块热度（情绪复盘分页，2026-12-10 已落位） | `orchestrator/src/finance/shortline/sector_heat.ts` → 登记视图 `shortline_sector_heat`；热度 = 涨停只数 / 行业涨跌 / 主力净流入 / 封板质量（1 − 炸板率）四维名次加权分 ×100，并列同名次，缺的维度按其余权重归一并逐行标注、不填 0 | `shortline/SectorHeatTab.tsx` + `pages/Shortline.tsx` 分页「板块热度」 | 已有端点组合：`cn_shortline_facts` + `cn_shortline_theme_rotation`（题材单列，标签口径不并进行业表）+ `em_industry_comparison` + `em_board_fund_flow`（后两个是实时榜，只有当天取；历史日期按涨停结构算并写缺口） |
| 指数贡献（情绪复盘分页；12-11 起兼作资金流向 tab 子视图，2026-12-10 已落位） | `orchestrator/src/finance/index_contrib.ts` → 登记视图 `index_contrib`；贡献点 = 成分权重 × 当日涨跌幅（百分点），失真 = 指数涨跌幅 − 成分等权平均，两者差 0.3 个百分点以内写大体同步、正差写权重股拉着走、负差写小票相对更强；月度收盘权重 × 实时行情是近似分解，口径写明，停牌 / 没取到行情的记「缺」不填 0；2026-12-11 起 `CONTRIB_EXTRA` 加三个分板块指数（上证综指 / 深证成指 / 北证50）→ 10 个可选，响应带 `indexes` 列表驱动前端选择器——细节见「指数贡献分板块」行 | `shortline/IndexContribTab.tsx` + `pages/Shortline.tsx` 分页「指数贡献」；资金流向 tab「指数贡献」子视图复用 `IndexContribView` | 已有端点组合：`index_weights`（中证 / 国证官网权重文件，raw 全表优先、证据前 30 兜底）+ `tx_quotes_batch`（指数与成分实时行情）；当下 / 收盘口径的读数，不随复盘日期变 |
| 资金流今日榜（资金流向 tab「板块」子视图 + 复盘资金页滚动窗口，2026-12-10 已落位，12-11 从盯盘一段挪成分页） | `orchestrator/src/finance/shortline/board_flow.ts` → 登记视图 `shortline_board_flow`；快照时效是测出来的（cached / fetched_at → 北京时间时刻 + 已过分钟数 + 复用还是现取写在段头），缺主力净额的板块不进榜（记「缺」不填 0），top_n 500 取全行业、流出那头才是真榜 | `shortline/BoardFlowSection.tsx` 资金流向 tab「板块」子视图（整段从实时动态挪来，实时动态不再取资金流、`liveSummary` 去 flow 参数；每 5 分钟静默重读、切到后台就停，refresh=1 现取） + `shortline/review.ts` 资金页新增 `board_flow_5d` / `board_flow_10d` 滚动窗口源（todayOnly，只当天口径） | 已有端点 `em_board_fund_flow`（行业 × today / 5d / 10d）；滚动窗口是截至当天的窗口合计——东财没有历史窗口可回补、新浪没有同口径窗口不做 fallback，取不到写缺口，不拿别的口径顶 |
| 突发新闻监测（7x24 快讯轮询，2026-12-10 已落位） | `orchestrator/src/finance/shortline/news_watch.ts` → 挂在定时任务节拍上：盘中窗口 09:15–15:05、每 10 分钟轮询财联社电报与东财 7x24，按「来源 + 时间戳 + 标题」去重，新增进收件箱（Core `deliverFromBeat`：静默时段 / 24 小时去重 / 推送冷却同一条管道）；单源失败写缺口行，两源失败不进箱只进节拍报告；只列时间、来源、标题，不点评、不排序、不写「建议关注」 | 收件箱页 `/inbox`（消息自带链接；网页端不另开轮询页） | 已有端点 `cls_telegraph` + `em_global_news`（各取最新一屏 50 条）；状态在 `<数据目录>/shortline/news/seen.json`（seen 滚动上限 600，坏文件当没见过） |
| 资金流向 tab（盯盘页内分页，2026-12-11 已落位） | 容器纯前端，三个子视图各接登记好的视图：`shortline_board_flow`（板块，从实时动态整段挪来）、`shortline_stock_flow`（个股，见下一行）、`index_contrib?index=`（指数贡献）；子视图走 `useNowView`（无 date，当下口径）；AI 上下文随子视图切 `boardFlowLine` / `stockFlowLine` / `indexContribSummary`，gaps 都追加成文字 | `shortline/FlowTab.tsx` + `pages/Watch.tsx` 页内分页「资金流向」（路由 `/watch/:tab` 的 `flow`，不进侧栏与 README 栏目表）；`BoardFlowSection.tsx` 从 `LiveTab.tsx` 挪出（实时动态不再取板块资金流，`liveSummary` 去 flow 参数）；静默重读走 `lib/quietReload.ts`（可见性门禁：切后台停、回来踢一脚，只打正在看的那一路） | 已有端点组合：`em_board_fund_flow`（板块 × today）+ `em_stock_fund_flow_rank`（个股）+ `index_weights` / `tx_quotes_batch`（指数贡献）；全是市场级公开读数，不碰成交、持仓、成本 |
| 个股资金流榜（资金流向 tab「个股」子视图，2026-12-11 已落位） | `orchestrator/src/finance/shortline/stock_flow.ts` → 登记视图 `shortline_stock_flow`；`em_stock_fund_flow_rank` 流入 / 流出各取一次（`direction` in / out，`top_n=100`），各切前 10；主力净额 = 超大单 + 大单净流入（元）；主力净额没读到的个股不进榜（记「缺」不填 0）；一头失败另一头照常显示、缺口写原因；快照时效是测出来的，复用窗口 5 分钟（端点自带缓存上限 300 秒，比板块资金流的 15 分钟短） | `shortline/StockFlowSection.tsx`（流入 / 流出两张表 + 快照时效行 + 缺口）；停牌 / 无报价 / 缺行业打 badge 不留空；`stockFlowLine` 进 AI 上下文 | 新端点 `em_stock_fund_flow_rank`（push2 clist 个股主力净额榜，沪深京 A 股 fs 口径；盘中口径、ETF 不覆盖；行业 = 东财 f100 申万式二 / 三级；pz=200 上游每页只回 100，分页纪律照 `em_board_fund_flow`）；页面自带分钟级延迟；东财挂时新浪没有现成全市场主力净额榜（只有单只日级 `sina_fund_flow`），诚实标缺口 |
| 大盘云图（盯盘页内分页「市场云图」，2026-12-11 已落位） | `orchestrator/src/finance/shortline/market_treemap.ts` → 登记视图 `market_treemap`；`metric=total_mv\|amount` 选面积字段（默认总市值）；视图 `prefer_cache` 60 秒（挡多 tab 与 15 秒轮询穿透到 60 页重取）+ 端点缓存 30 分钟兜底；停牌 / 无报价 → `pct=null` + `suspended` 单独计数、不进涨跌平、不填 0；未分组优先读端点声明的 `totals.uncategorized`，没声明才按「端点总数 − 分组只数」差额兜底 | `shortline/MarketMapTab.tsx` + `MarketTreemap.tsx`（ECharts treemap，`EChart.tsx` 注册 `TreemapChart`，零新依赖）+ `treemapScale.ts`（色阶 / 分组聚合 / 可见阈值纯函数）；窄屏关分组头、留行业聚合文字榜兜底；15 秒 quiet 轮询；首趟约 1-2 分钟 → slow 提示 | 新端点 `em_stock_industry_map`（全市场 clist 约 60 页按 f100 分组 + 板块清单 `m:90+t:2` 对名 BKxxxx；东财跨进程串行锁下首趟约 60-100 秒）；行业 = 东财 f100（申万式二 / 三级），UI 如实标注不冒充申万；无备源；视图取数传 `timeout_ms: 300_000`（`TREEMAP_FETCH_TIMEOUT_MS`，默认 180 秒偏紧：60 页 + 跨进程串行锁排队） |
| 指数贡献分板块（指数贡献扩展 + 资金流向 tab 子视图，2026-12-11 已落位） | `orchestrator/src/finance/index_contrib.ts` 加 `CONTRIB_EXTRA`（shcomp 上证综指 / szcomp 深证成指 / bj50 北证50）→ `CONTRIB_INDEXES` 10 个可选；响应加 `indexes` 列表（派生自 `CONTRIB_INDEXES`，驱动前端选择器，页面不自编一份）；三个新指数**不进** `candidates.ts` 的 `INDEX_UNIVERSES`（候选池用 cons 成分文件，本波没探针，候选池不动）；腾讯裸码 000001 会路由成平安银行，`quote_code` 必须显式带交易所前缀 | `shortline/IndexContribTab.tsx` 选择器由响应 `indexes` 驱动；资金流向 tab「指数贡献」子视图复用 `IndexContribView` + `indexContribSummary`（`?index=` 进 effect deps，切指数重取）；大指数（上证综指 2239 成分 = 45 个行情批/刷新）→ `onBusy` + slow 提示「大指数要跑一会儿」 | `index_weights`（000001 csi / 399001 cni / 899050 csi 权重文件 2026-12-10 探针全 200）+ `tx_quotes_batch`（sh000001 / sz399001 / bj899050）；北证50 的 920 开头成分行情 2026-12-11 spark 实跑验证（50/50，missing_quotes 0；取不到仍走 `missing_quotes` / `gaps` 诚实写出）；zz2000 维持排除（无核验过的腾讯码） |
| MCP / 受控工具 | `orchestrator/src/mcp.ts`、`assistant_tools_mcp.ts`、`finance/run_tools_mcp.ts`、`ingest_tools_mcp.ts` | — | 纪律：研究线程只有 5 个受控工具，无 Shell / 网络；`hiddenFromAssistant: true` 的台账种类（成交、持仓、成本、盈亏等）不给模型 |
| 数据端点 | — | — | `datasources/registry.json` 注册 → `gen_catalog.py` 生成 `CATALOG.md`（**不手改**） |

## 产品纪律（沿用上游，别破）

- 程序算数、AI 解读：AI 复盘 / 周报里每个数字由程序分三级核对；validator 复算；找不到出处的数字换〔未核实〕。
- 取不到的读数写明原因、不显示成 0；未来日期和非交易日直接拒绝。
- 成交、持仓、成本、盈亏只留本机，不进 AI（有测试守着不许开口子）；页面上下文按页登记。
- 不荐股：不给买卖建议、目标价、择时信号；异动与情绪档位写成已发生的现象或分析框架。
