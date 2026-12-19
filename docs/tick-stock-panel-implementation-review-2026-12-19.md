# TSP 融合实现对比与代码复核

日期：2026-12-19。审阅 HEAD：`75a7546`；对比基点：`54b2554`。审阅范围为这两个版本之间的 67 个变更文件，以原分析和实施计划为需求依据，重点阅读新增状态服务、快照/重放、时间诊断、抽屉、雷达和风格计算。工作树在开始时干净。

这是本次独立核查的记录，不沿用上一轮 SHIP 结论作为证明。本次只写文档，没有修改业务代码，没有部署 spark 或公开推送。未运行第三方 TSP 服务，也未进行完整生产验收。

## 结论

**后续执行补记（2026-12-19）：** 本文是修复前发现清单。R1/R2/R3 和 O1 已落代码并通过回归；
O2 已明确非模态语义、修复外部导航/后退旧抽屉复活，并补真实 Chromium 合成数据回归；
O3 的计划状态已补正。浏览器未访问真实持仓或模型。O4 执行指纹增强、样本外验证和 Tivelo 适配仍为后续，
不把它们标成已实现。部署结果与最终完整检查见 `fork-maintenance.md` 最新记录。

**五项核心任务均有实现，但还不能把“已落代码”视为“全部验收完成”。** 本次发现一个已用最小样例复现的时间诊断漏检，以及数据能力归类错误。另有降级文本未脱敏、诊断默认覆盖不足和交互验收缺口，需要分别补齐。

建议先修复 R1–R3，再补诊断双模式覆盖和浏览器交互验收；不建议此时扩大插件或替换引擎范围。以下优先级表示本次建议修复顺序，不代表已经发生了线上事故。

## 一、实现对照

| 原需求 | 当前代码证据 | 结论 | 剩余事项 |
| --- | --- | --- | --- |
| 只读数据状态服务 | `orchestrator/src/finance/data_status.ts`、`register_tasks.ts` | 已实现，有缺口 | 能力分类、外部说明脱敏见 R2/R3 |
| 系统配置状态展示 | `DataStatusPanel.tsx`、`pages/Settings.tsx` | 已实现 | 窄屏/空报告的浏览器验收未完成；目前数据日期经常仍未知，健康采集器未同步补齐日期输出 |
| 日线输入冻结 | `backtest/input_snapshot.py`、`run.py`、`loader.py` | 已实现，范围受限 | 帧外在线富化开启时拒绝重放，是明确限制，不应写成全部数据已冻结 |
| 账户目录离线重放 | `backtest/cli.py`、`run.py`、服务层注入 `VRA_DATA_ROOT` | 已实现 | 使用 JSON stdin `action: replay` 替代最初拟定旗标，适配现有 CLI 合理；不要求改回旗标 |
| 时间一致性诊断 | `temporal_check.py`、`validation.py`、CLI `temporal_check` 开关 | 部分满足 | R1 可漏检缺行；默认 CLI 只跑扰动，未组合截断诊断 |
| 跨榜单个股抽屉 | `StockPeekDrawer.tsx`、`Watch.tsx`、`FlowTab.tsx`、`StockFlowSection.tsx` | 首版落地 | 当前只接个股资金流榜，符合首版范围；尚非全部榜单通用入口；真实交互验收未跑 |
| 后台事实异动提醒 | `shortline/radar.ts`、`finance/schedule.ts` | 本批额外实现 | 120 秒后台节流、公开正文/私人明细分开；本次定向测试通过，真实收件箱/推送仍需验收 |
| 研究证据变化提醒 | `finance/research_alerts.ts` | 本批额外实现 | 本次定向测试通过；生产中的缺证据、历史归档积累与重复提醒仍需实际核对 |
| 风格检测读数 | `calc/style.py`、`quant_style.py`、`quant/style.ts`、`StyleTab.tsx` | 本批额外实现 | 是指数池历史窗口收益与超额，不等于样本外验证或全市场因子研究 |
| 滚动样本外验证 | 当前计划明确另行立项 | 未实现本轮建议增量 | 训练/测试隔离、参数选择、前瞻标签隔离区、样本外拼接结果仍需独立设计 |
| Tivelo 开源引擎适配验证 | 计划统一检查项仍未勾选 | 未实现 | 用户个人自用范围下可评估；缺的是技术验证，而非以非商业许可排除 |
| 通用插件/分钟回测/模拟执行 | 未纳入首批 | 有意未做 | 不作为这批提交缺陷；是否新增需重新确定范围 |

前端文件表中省略的公共前缀为 `web/src/verticals/finance/`。需求依据见 [原分析](tick-stock-panel-analysis.md) 和 [实施计划](superpowers/plans/2026-12-18-tick-stock-panel-integration.md)。

## 二、需要修复的问题

### R1 — P1：时间诊断忽略重算结果丢失的日期行（已复现）

位置：`backtest/temporal_check.py:270`，`_compare_upto()` 使用 `b.index.intersection(v.index)`。

触发：基线有历史信号，截断未来行情后重算只返回部分历史行或空 Series。比较只看共同索引，缺掉的日期完全不参与比较；空交集直接 continue，最终可能返回 `no_difference_sampled`。这与模块“一侧缺信号按差异计”的约定不一致。

本次最小复现（没有修改仓库文件）：

```python
idx = pd.date_range('2026-01-01', periods=6)
frames = {'x': pd.DataFrame({'close': range(1, 7)}, index=idx)}
def recompute(fs):
    s = fs['x'].close
    return {'x': s if len(s) == 6 else s.iloc[0:0]}
result = check_temporal_consistency(frames, recompute, variant_mode='truncate')
# 实际：status='no_difference_sampled', difference_count=0，检查了三个截点。
```

修复建议：用截至截点的索引并集，并单独比较行存在性；不能只补 NaN，因为真实 NaN 与缺行应区别。新增“整段消失、丢一行、新增历史行、单侧 NaN、整个代码消失”回归测试。全部历史信号消失不得返回未见差异。

### R2 — P2：A 股日线和交易日历被归类为报价（已复现）

位置：`orchestrator/src/finance/data_status.ts:58` 附近的 `capabilityOf()`。

函数按 layer 首段映射，而当前 registry 中 `fetch_kline`、`bs_kline_qfq`、`tx_kline`、`fetch_trade_calendar` 都属于 `1 行情`。本次直接调用得到前三个抽查端点均为 `quote`，因此系统配置的“日线/交易日历”分组不准确。

修复建议：先按已知端点语义或显式能力元数据映射，再用 layer 作后备；将真实 registry 里的 A 股日线、交易日历、日历事件、财务端点纳入表驱动测试，不只测试虚构 layer。能力映射继续只控制展示，不改变取数路由。

### R3 — P2：降级说明只截断，未执行脱敏（静态确认）

位置：`orchestrator/src/finance/data_status.ts:146` 附近的 `itemOf()`；`DataStatusPanel.tsx` 原样显示 `it.degraded`。

`error` 走 `sanitizeReason()`，但同属外部文本的 `entry.degraded` 直接 `slice(0, 200)` 返回。若上游降级原因包含请求 URL、令牌、本机路径或 stderr，这些内容仍可能出现在接口与页面中。截断不是脱敏；本次未发现或输出真实凭据，不断言当前报告已经泄漏。

修复建议：对 degraded 同样返回固定分类，或按白名单构造来源/回退说明；用虚构 Bearer、带 key 的 URL、Windows/Unix 路径分别覆盖 error 和 degraded 字段。测试断言整个响应不包含这些值。

## 三、需要补强和验收的地方

### O1 — 诊断入口只执行扰动模式，覆盖与原计划不同

`backtest/validation.py:405` 默认 `variant_mode='perturb'`，CLI 只接受 `temporal_check: true`，没有组合执行两种模式。底层支持 truncate，但普通调用不会自动运行它。基于“未来是否存在/长度”的依赖可能对小幅数值扰动不敏感。

建议：一次诊断同时做 perturb 和 truncate，报告实际执行模式和各自状态。任一 changed 则汇总 changed；error/cancelled/未执行不能被另一模式的未见差异掩盖。至少让现有总结文案按实际模式显示，避免只跑扰动却写“扰动 / 截断”。

### O2 — 抽屉缺少完整键盘模态行为，现有测试不足以证明交互通过

`StockPeekDrawer.tsx:76` 附近仅处理初始聚焦、Escape 与关闭后返回焦点；声明 `aria-modal=true`，但未见 Tab 焦点约束或背景 inert。抽屉还刻意允许外部 AI 入口可点击，需要明确它是非模态侧面板，还是包含 AI 交互区域的模态层，并按这一选择实现键盘行为。

现有 `web/test/stock_peek.test.ts` 五项主要是 SSR 可见内容和 `peekContext()` 纯函数测试，没有实际执行点击、Esc、焦点移动、网络晚回或退出账户。代码有按 symbol 过滤等防护，但 SSR 通过不能证明这些时序场景通过。

建议补真实浏览器交互：Tab/Shift+Tab、Esc、恢复打开按钮焦点、A→B 请求反序返回、关闭后旧回调、退出/重登录、浏览器前进后退切盯盘分页。尤其 `Watch.tsx` 目前只在 `pickTab()` 里清 peek，外部路由导航应另行验证。

### O3 — 计划完成标记与验收记录矛盾

实施计划 Task 5 的“用真实浏览器核对”步骤已勾选；同节状态说明及统一检查又明确写“未跑”。开头还保留“下列均为待实施任务，未执行、未验收”，与大量已完成状态冲突。

建议拆成“自动化测试已完成”和“真实浏览器验收待完成”，分别勾选；总状态用“实现完成，交互验收待补”。历史完整门禁数应明确提交范围，不能把本轮定向结果写成重跑了全套。

### O4 — 冻结输入之外的版本追溯仍可增强

`engine_fingerprint()` 覆盖 engines 目录，`strategy_fingerprint()` 只覆盖策略类源码；对目录外计算辅助模块、策略公共函数和 Python/pandas/NumPy 版本尚未形成完整的运行环境锁定。重冻结指纹一致证明输入一致，不能单独证明所有输出一致。

建议将实际参与的公共代码和依赖版本写入执行指纹，并保存可比较的规范化输出摘要。此项是可信度增强，不是本次已复现的重放结果错误；已有逐笔重放测试和运行时输入一致性检查应保留。

## 四、本次重新执行的验证

| 范围 | 命令/文件 | 本次结果 |
| --- | --- | --- |
| Python 核心变更 | `.venv/Scripts/python.exe -m pytest backtest/tests/test_input_snapshot.py backtest/tests/test_cli_replay.py backtest/tests/test_temporal_check.py backtest/tests/test_run.py calc/tests/test_style.py -q` | **143 passed** |
| 后端新增模块 | orchestrator 中 `node --test test/data_status.test.ts test/shortline_radar.test.ts test/research_alerts.test.ts test/quant_style.test.ts` | **21 passed，0 failed** |
| 前端新增/相关页面 | web 中 `node --test test/data_status.test.ts test/stock_peek.test.ts test/quant.test.ts` | **18 passed，0 failed** |
| 时间诊断缺行最小样例 | 上文 R1 的 6 日输入 + truncate | **复现漏检** |
| 能力归类最小调用 | 真实 layer='1 行情'，调用 capabilityOf | **复现日线/日历变 quote** |

前端测试打印了 `Port 24678 is already in use` 的开发 WebSocket 提示，但进程正常结束且全部 18 项通过；本次没有终止占用端口的其他进程。本次未重跑全量门禁、typecheck/build/mypy，未启动浏览器或 spark 实测。维护文档记录的历史完整套件结果不算本次执行结果。

## 五、建议后续任务顺序

- [ ] 修复 R1：索引存在性比较；新增缺行与 NaN 回归测试，再跑 temporal/run/CLI replay 相关套件。
- [ ] 修复 R2：端点能力分类；真实 registry 表驱动测试，前后端 data_status 定向复验。
- [ ] 修复 R3：降级说明白名单/脱敏；虚构敏感文本覆盖整个响应。
- [ ] 完成 O1：双模式时间诊断与准确文案，补只依赖未来长度的策略案例。
- [ ] 完成 O2/O3：统一侧面板交互语义，补浏览器验收，修正计划勾选。
- [ ] 按原门禁运行相关完整检查，环境失败逐项归因；再考虑 spark 部署验收。
- [ ] 后续单独评估 O4、样本外验证和 Tivelo 适配，避免把它们混成当前首批修复的前置条件。
