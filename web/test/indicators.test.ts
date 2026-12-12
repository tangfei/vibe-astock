// 个股 K 线副图指标的纯函数测试:已知序列手算对照 + 边界(样本不足写 null,不造数)。
// indicators.ts 无 DOM、无 echarts、无本地 import,node --test 直接引;
// 独立慢算法 oracle(下面的 emaOracle / deaOracle)与模块实现不共享代码,用来对数值。
import assert from "node:assert/strict";
import test from "node:test";

import {
  INDICATOR_CALIBER, MA_WINDOWS, RSI_WINDOWS, SUB_INDICATORS, ema, fmtIndicator, indicatorContextText,
  indicatorReadings, kdjSeries, macdSeries, readoutItems, rsiSeries, sma,
} from "../src/verticals/finance/lib/indicators.ts";

/** 独立 oracle:前 n 个取 SMA 起步,其后 α×v + (1−α)×前值;序列必须全有限(测试序列都是) */
function emaOracle(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  if (values.length < n) return out;
  const alpha = 2 / (n + 1);
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) {
    prev = alpha * values[i]! + (1 - alpha) * prev;
    out[i] = prev;
  }
  return out;
}

/** 独立 oracle:DEA = DIF 的 EMA9,DIF 头部有 null(跳过),起步后遇 null 截断 */
function deaOracle(dif: (number | null)[]): (number | null)[] {
  const out: (number | null)[] = dif.map(() => null);
  const vals: number[] = [];
  const idx: number[] = [];
  dif.forEach((v, i) => { if (v !== null) { vals.push(v); idx.push(i); } });
  if (vals.length < 9) return out;
  const alpha = 2 / 10;
  let prev = vals.slice(0, 9).reduce((a, b) => a + b, 0) / 9;
  out[idx[8]!] = prev;
  for (let t = 9; t < vals.length; t++) {
    prev = alpha * vals[t]! + (1 - alpha) * prev;
    out[idx[t]!] = prev;
  }
  return out;
}

const near = (a: number | null, b: number, what: string) => {
  assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${what}:期望 ${b},实际 ${a}`);
};

test("口径常量:均线 5/10/20/60,RSI 6/12/24,副图三个指标,口径串带参数", () => {
  assert.deepEqual([...MA_WINDOWS], ["5", "10", "20", "60"]);
  assert.deepEqual([...RSI_WINDOWS], [6, 12, 24]);
  assert.deepEqual([...SUB_INDICATORS], ["macd", "kdj", "rsi"]);
  assert.equal(INDICATOR_CALIBER.macd, "MACD(12,26,9)");
  assert.equal(INDICATOR_CALIBER.kdj, "KDJ(9,3,3)");
  assert.equal(INDICATOR_CALIBER.rsi, "RSI(6/12/24)");
});

test("MA:手算对照;窗口不足或窗口里有 null 都是 null,不拿短窗口凑", () => {
  const m3 = sma([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3);
  assert.deepEqual(m3.slice(0, 5), [null, null, 2, 3, 4]);
  assert.equal(m3[9], 9, "(8+9+10)/3 = 9");
  assert.deepEqual(sma([1, 2], 5), [null, null], "样本不足全 null");
  assert.equal(sma([1, null, 3, 4], 3)[2], null, "窗口含 null");
  assert.equal(sma([1, null, 3, 4], 3)[3], null, "null 移出窗口前一直是 null");
  assert.equal(sma([1, 2, 3, 4], 3)[3], 3, "(2+3+4)/3 = 3");
});

test("EMA:手算对照(α=2/3);头部 null 跳过、起步后 null 截断", () => {
  const e = ema([1, 2, 3, 4], 2);
  assert.equal(e[0], null);
  near(e[1], 1.5, "种子 (1+2)/2");
  near(e[2], 2.5, "2/3×3 + 1/3×1.5");
  near(e[3], 3.5, "2/3×4 + 1/3×2.5");
  near(ema([null, 1, 2, 3], 2)[2], 1.5, "头部 null 跳过后同样起步");
  const cut = ema([1, 2, 3, null, 5], 2);
  assert.equal(cut[3], null);
  assert.equal(cut[4], null, "起步后遇 null 截断,不跨缺口续算");
  assert.deepEqual(ema([1, 2], 5), [null, null], "样本不足全 null");
});

test("MACD:常数序列全 0;DIF 第 25 根起、DEA 第 33 根起;柱 = (DIF−DEA)×2;不足样本不造数", () => {
  const flat = macdSeries(Array(60).fill(10));
  assert.equal(flat.dif[24], null);
  near(flat.dif[25], 0, "EMA26 起步处 DIF = 10−10 = 0");
  assert.equal(flat.dea[32], null, "DEA 要 9 个 DIF,第 33 根才起步");
  near(flat.dea[33], 0);
  near(flat.bar[33], 0);
  assert.ok(flat.bar.slice(34).every((x) => x !== null && Math.abs(x) < 1e-12), "常数序列柱全 0(容差)");

  const short = macdSeries(Array(30).fill(10));
  assert.ok(short.dif.slice(25).every((x) => x !== null), "30 根够 DIF(26)");
  assert.ok(short.dea.every((x) => x === null), "30 根不够 DEA(26+8),全 null");
  assert.ok(short.bar.every((x) => x === null));
});

test("MACD:与独立 oracle 逐根对照(120 根正弦加趋势)", () => {
  const closes = Array.from({ length: 120 }, (_, i) => 10 + 3 * Math.sin(i / 7) + 0.05 * i);
  const m = macdSeries(closes);
  const ef = emaOracle(closes, 12);
  const es = emaOracle(closes, 26);
  const dif = closes.map((_, i) => (ef[i] !== null && es[i] !== null ? ef[i]! - es[i]! : null));
  const dea = deaOracle(dif);
  // 两边都 null 才算对齐;一边 null 一边有数就是形状错了
  const same = (a: number | null, b: number | null, what: string) => {
    if (a === null || b === null) { assert.equal(a, b, `${what} 的空位不一致`); return; }
    assert.ok(Math.abs(a - b) < 1e-10, `${what}:${a} vs ${b}`);
  };
  for (let i = 0; i < closes.length; i++) {
    same(m.dif[i] ?? null, dif[i], `DIF@${i}`);
    same(m.dea[i] ?? null, dea[i], `DEA@${i}`);
    const want = m.dif[i] !== null && m.dea[i] !== null ? 2 * (m.dif[i]! - m.dea[i]!) : null;
    same(m.bar[i] ?? null, want, `柱@${i}`);
  }
});

test("MACD:先跌后涨的 V 型 —— 下跌段先死叉(差为负)、回升段恰一次金叉(差转正);柱色随差的正负", () => {
  // 下跌段加速(差单调更负,第一根 DEA 必为负)、回升段匀速(差转正后不再回头)
  const v = Array.from({ length: 80 }, (_, i) => (i < 40 ? 20 - 0.1 * i - 0.005 * i * i : 8.495 + 0.3 * (i - 39)));
  const m = macdSeries(v);
  const signs: number[] = [];
  for (let i = 0; i < v.length; i++) {
    const d = m.dif[i];
    const e = m.dea[i];
    if (d === null || e === null) continue;
    const gap = d - e;
    if (m.bar[i] !== null) near(m.bar[i], 2 * gap, `柱@${i} = (DIF−DEA)×2`);
    if (gap !== 0) signs.push(Math.sign(gap));
  }
  assert.equal(signs[0], -1, "下跌段第一根 DEA 处差为负(死叉在前)");
  let flips = 0;
  for (let i = 1; i < signs.length; i++) if (signs[i - 1] === -1 && signs[i] === 1) flips++;
  assert.equal(flips, 1, "回升段恰一次 − → +(金叉),之后不再回头");
  assert.equal(signs[signs.length - 1], 1);
});

test("KDJ:手算对照递推(初值 K=D=50);前 8 根不足;一字板 RSV 取 50;窗口有 null 不前进", () => {
  const n = 12;
  const close = Array.from({ length: n }, (_, i) => 10 + i);
  const high = close.map((c) => c + 1);
  const low = close.map((c) => c - 1);
  const r = kdjSeries(high, low, close);
  for (let i = 0; i < 8; i++) { assert.equal(r.k[i], null); assert.equal(r.d[i], null); assert.equal(r.j[i], null); }
  // 第 9 根(i=8):窗口高 11..19、低 9..17,收盘 18 → RSV = (18−9)/(19−9)×100 = 90
  // K = (2×50+90)/3 = 190/3;D = (2×50+190/3)/3 = 490/9;J = 3K−2D = 730/9
  near(r.k[8], 190 / 3, "K8");
  near(r.d[8], 490 / 9, "D8");
  near(r.j[8], 730 / 9, "J8");
  // 第 10 根(i=9):窗口 1..9,高 12..20、低 10..18,收盘 19 → RSV = 90
  // K = (2×190/3+90)/3 = 650/9;D = (2×490/9+650/9)/3 = 1630/27;J = 3K−2D = 2590/27
  near(r.k[9], 650 / 9, "K9");
  near(r.d[9], 1630 / 27, "D9");
  near(r.j[9], 2590 / 27, "J9");

  const flat = kdjSeries(Array(10).fill(10), Array(10).fill(10), Array(10).fill(10));
  near(flat.k[8], 50, "一字板:最高=最低 → RSV 取 50,K 保持 50");
  near(flat.d[8], 50);
  near(flat.j[8], 50);

  const hole = kdjSeries(high.map((h, i) => (i === 5 ? null : h)), low, close);
  for (let i = 8; i <= 11; i++) assert.equal(hole.k[i], null, `窗口含 null 的第 ${i} 根不造数`);
  // 15 根、第 5 根的高价是 null:窗口 5..13 的第 13 根仍含它;第 14 根(窗口 6..14)才移出
  const hole15 = kdjSeries(
    Array.from({ length: 15 }, (_, i) => (i === 5 ? null : 10 + i + 1)),
    Array.from({ length: 15 }, (_, i) => 10 + i - 1),
    Array.from({ length: 15 }, (_, i) => 10 + i),
  );
  assert.equal(hole15.k[13], null, "窗口还含 null");
  assert.ok(hole15.k[14] !== null, "null 移出窗口后恢复计算(递推状态没前进,从原初值续)");

  assert.deepEqual(kdjSeries([11], [9], [10]).k, [null], "不足 9 根全 null");
});

test("RSI:Wilder 手算对照;首值在第 period 根;无涨无跌取 50;null 截断;不足全 null", () => {
  const c = [10, 11, 12, 11, 10, 11, 12, 13];
  const r6 = rsiSeries(c, 6);
  assert.equal(r6[5], null, "前 6 根(索引 0..5)样本不足");
  // 前 6 个涨跌:+1,+1,−1,−1,+1,+1 → 均涨 4/6 = 2/3、均跌 2/6 = 1/3 → RSI = 100×(2/3) ÷ (2/3+1/3) = 200/3
  near(r6[6], 200 / 3, "RSI6 首值");
  // 第 7 根:+1 → 均涨 (2/3×5+1)/6 = 13/18、均跌 (1/3×5)/6 = 5/18 → RSI = 100×13/18
  near(r6[7], (100 * 13) / 18, "RSI6 第二值");

  const up = rsiSeries(Array.from({ length: 30 }, (_, i) => 10 + i), 6);
  assert.ok(up.slice(6).every((x) => x !== null && Math.abs(x - 100) < 1e-9), "一路涨:RSI = 100");
  const flat = rsiSeries(Array(30).fill(10), 6);
  assert.ok(flat.slice(6).every((x) => x !== null && Math.abs(x - 50) < 1e-9), "无涨无跌:取 50");
  const cut = rsiSeries([10, 11, null, 12, 13, 14, 15, 16], 6);
  assert.ok(cut.every((x) => x === null), "序列里有 null:截断,不造数");
  assert.ok(rsiSeries([10, 11, 12], 6).every((x) => x === null), "不足 period 根全 null");
});

test("读数:最新一组值;样本不足写 null;读数文本「不足」不写 0", () => {
  const c = [10, 11, 12, 11, 10, 11, 12, 13];
  const r = indicatorReadings({
    symbol: "600519", date: "2026-12-11", periodLabel: "日线", adjustLabel: "前复权",
    close: c, high: c.map((x) => x + 1), low: c.map((x) => x - 1),
  });
  near(r.ma["5"], 57 / 5, "MA5 = (11+10+11+12+13)/5");
  assert.equal(r.ma["10"], null);
  assert.equal(r.ma["60"], null);
  assert.equal(r.macd.dif, null, "8 根不够 MACD");
  assert.equal(r.kdj.k, null, "8 根不够 KDJ");
  near(r.rsi["6"], (100 * 13) / 18, "同一条序列的 RSI6(取最后一根,即上面手算的第二值)");
  assert.equal(r.rsi["12"], null);
  assert.equal(r.rsi["24"], null);

  assert.equal(fmtIndicator(null), "不足");
  assert.equal(fmtIndicator(0), "0.00");
  assert.equal(fmtIndicator(60), "60.00");
  assert.equal(fmtIndicator(0.5), "0.500");
  assert.equal(fmtIndicator(0.0045), "0.0045");
  assert.equal(fmtIndicator(250), "250.0");
  assert.equal(fmtIndicator(-3.25), "-3.25");

  assert.deepEqual(readoutItems("macd", r), [["DIF", "不足"], ["DEA", "不足"], ["柱", "不足"]]);
  assert.deepEqual(readoutItems("kdj", r), [["K", "不足"], ["D", "不足"], ["J", "不足"]]);
  assert.deepEqual(readoutItems("rsi", r), [["RSI6", "72.22"], ["RSI12", "不足"], ["RSI24", "不足"]]);
});

test("AI 上下文:只给算出来的数与口径,不足照写,不带荐股措辞", () => {
  const c = Array.from({ length: 60 }, (_, i) => 10 + 0.1 * i + (i % 3) * 0.05);
  const r = indicatorReadings({
    symbol: "600519", date: "2026-12-11", periodLabel: "日线", adjustLabel: "前复权(等比)",
    close: c, high: c.map((x) => x + 0.2), low: c.map((x) => x - 0.2),
  });
  const t = indicatorContextText(r);
  assert.match(t, /走势指标\(600519 · 前复权\(等比\) · 日线 · 截至 2026-12-11 收盘\)/);
  assert.match(t, /MA5=\d+\.\d{2};MA10=\d+\.\d{2};MA20=\d+\.\d{2};MA60=\d+\.\d{2}/);
  assert.match(t, /MACD\(12,26,9\):DIF=[^;]+;DEA=[^;]+;柱=[^\n]+/);
  assert.match(t, /KDJ\(9,3,3\):K=[^;]+;D=[^;]+;J=[^\n]+/);
  assert.match(t, /RSI\(6\/12\/24\):RSI6=[^;]+;RSI12=[^;]+;RSI24=\d+\.\d/);
  assert.match(t, /「不足」= 样本没到窗口要求,不造数/);
  assert.match(t, /不是买卖信号/);
  assert.doesNotMatch(t, /买入|卖出|目标价|推荐|金叉|死叉|加仓|减仓|建议/);

  const short = indicatorReadings({ symbol: "00700", date: "2026-12-11", periodLabel: "日线", adjustLabel: "", close: c.slice(0, 10), high: c.slice(0, 10), low: c.slice(0, 10) });
  const t2 = indicatorContextText(short);
  assert.match(t2, /MA60=不足/);
  assert.match(t2, /DIF=不足/);
  assert.doesNotMatch(t2, /·  · /, "复权标签为空时不留下空段");
});