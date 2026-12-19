---
name: style-detection
description: 风格检测 SOP:风格池(中证500 / 中证1000 / 国证2000)对基准沪深300 的 20 / 60 / 120 交易日窗口收益与超额(百分点);公共交易日对齐、缺口处理与不荐股口径。参考 skill,不注入研究线程。
---

# 风格检测(style-detection)

> 参考 skill:与 `data-access`、`hithink-finance` 同样处置 —— **不进研究线程提示词**(不在 `orchestrator/src/finance/methodology.ts` 的 `STAGE_SKILLS`),
> 供本机 Agent 与人工在落风格读数时对照口径。实现落位:`calc/style.py`(`style_returns`)、
> 取数端点 `quant_style_snapshot`(计算型端点,信封 `extra.result`)、视图 `quant_style`、页面 `/quant/style`。

## 读什么

- **风格池**:中证500(sh000905)、中证1000(sh000852)、国证2000(sz399303)—— **指数代理**,不是持仓归属。
- **基准**:沪深300(sh000300)日 K。基准没取到 → 整页没算出来(没有基准算不出超额),写明原因,不摆半套数。
- **窗口**:20 / 60 / 120 个交易日;**超额(百分点)= 风格窗口收益 − 基准同窗口收益**。
- 日 K 来自腾讯指数日 K(`tx_kline` 同款源);日周月默认前复权。

## 四条铁律

1. **数字出自 calc**:窗口收益与超额由 `calc.style.style_returns` 确定性计算(两条序列按日期对齐,落在同一批公共交易日上取数);
   取数层只取 K 线、拼信封,不自己算收益,也不拿信封里的数二次加工。
2. **样本不够留空**:对齐后公共交易日不够的窗口如实留空(`null` + 原因),不硬算、不显示成 0;
   单个风格取数失败只写那一行的原因,不拖垮整页。
3. **缺口是缺口**:指数日 K 只有价格维度 —— 成交额 / 换手率的风格口径是缺口,照实写明,不造数。
4. **不荐股**:窗口收益与超额是历史价格事实、事后事实,不写成买卖建议、目标价或择时信号;
   允许「说明了什么已发生的现象」这种表述。

## 写法

- 收益带 `%`,超额写「**个百分点**」—— 不借 `%` 的写法(与个股涨跌幅区分,页面同口径)。
- 盘中口径:末根数字还会变(`settled = false`);收盘后一个交易日一套。
- 与拥挤页(quant_crowding 的风格超额)同源同口径:对齐公共交易日、基准同窗口;两页数字对不上先查 K 线取数日期。

## 落位一览

| 层 | 位置 |
|----|------|
| 计算 | `calc/style.py`(`style_returns`,契约见 `calc/SPEC.md` §2f) |
| 取数 | `.agents/skills/data-access/scripts/sources/quant_style.py` + `mappers_quant.py::quant_style_snapshot_map` |
| 端点 | `datasources/registry.json` `quant_style_snapshot`(层:23 量化研究;计算型端点,预注册参数) |
| 视图 | `orchestrator/src/finance/quant/style.ts`(登记于 `register.ts`,view id `quant_style`) |
| 页面 | `web/src/verticals/finance/quant/StyleTab.tsx`(`/quant/style`) |
| skill | `.agents/skills/style-detection/SKILL.md`(本文件;参考,不注入) |