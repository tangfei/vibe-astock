/**
 * 个股 K 线常用技术指标:按收盘 / 最高 / 最低序列计算的纯函数。
 *
 * 🔴 口径与国内行情软件的常见画法一致:
 *    - 均线 = 收盘价的简单移动平均(与 K 线工具随序列给的 MA 同口径);
 *    - MACD(12,26,9):EMA 以前 n 个收盘的 SMA 起步,DIF = EMA12 − EMA26,DEA = DIF 的 EMA9,柱 = (DIF − DEA) × 2;
 *    - KDJ(9,3,3):国内递推口径,RSV 取最近 9 根,初值 K = D = 50,K = (2×前 K + RSV) ÷ 3;
 *    - RSI(6/12/24):Wilder 平滑。
 * 🔴 样本不足的位置写 null(页面显示「不足」),不拿更短的窗口凑、不造数;
 *    序列中间出现 null 的,从那里截断(跨缺口不续算)。
 * 读数是已发生盘面的描述,不是买卖信号。无 DOM、无 echarts:纯函数测试和界面测试都能直接跑。
 */

type Num = number | null;

/** 副图指标:MACD / KDJ / RSI 三个,页面用切换条选一个 */
export const SUB_INDICATORS = ["macd", "kdj", "rsi"] as const;
export type SubIndicator = (typeof SUB_INDICATORS)[number];

/** 均线窗口:与 backtest/kline.py 的 MA_WINDOWS 同一组 */
export const MA_WINDOWS = ["5", "10", "20", "60"] as const;
/** RSI 窗口:A 股行情软件常见的三个 */
export const RSI_WINDOWS = [6, 12, 24] as const;

/** 各指标的口径串:读数行、脚注、AI 上下文共用,改了这里就是改口径说明 */
export const INDICATOR_CALIBER: Record<SubIndicator, string> = {
  macd: "MACD(12,26,9)",
  kdj: "KDJ(9,3,3)",
  rsi: "RSI(6/12/24)",
};

const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** 简单移动平均:不足 n 个样本的位置是 null;窗口里有 null 的位置也是 null(不跨缺口凑窗口) */
export function sma(values: Num[], n: number): Num[] {
  const out: Num[] = values.map(() => null);
  if (!Number.isInteger(n) || n < 1) return out;
  let sum = 0;
  let missing = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (fin(v)) sum += v; else missing++;
    if (i >= n) {
      const out0 = values[i - n];
      if (fin(out0)) sum -= out0; else missing--;
    }
    if (i >= n - 1 && missing === 0) out[i] = sum / n;
  }
  return out;
}

/**
 * 指数移动平均:以前 n 个有限值的 SMA 起步,其后 ema = α×v + (1−α)×前值,α = 2/(n+1)。
 * 起步前的 null 跳过;起步后遇到 null 从这里截断(之后全 null)—— 跨缺口不造数。
 */
export function ema(values: Num[], n: number): Num[] {
  const out: Num[] = values.map(() => null);
  if (!Number.isInteger(n) || n < 1) return out;
  const alpha = 2 / (n + 1);
  let seed = 0;
  let seen = 0;
  let started = false;
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!fin(v)) { if (started) return out; continue; }
    if (!started) {
      seed += v; seen++;
      if (seen === n) { prev = seed / n; out[i] = prev; started = true; }
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev!;
    out[i] = prev;
  }
  return out;
}

export interface MacdResult { dif: Num[]; dea: Num[]; bar: Num[] }

/** MACD:DIF = EMA(fast) − EMA(slow);DEA = DIF 的 EMA(signal);柱 = (DIF − DEA) × 2(国内口径,红绿柱) */
export function macdSeries(close: Num[], fast = 12, slow = 26, signal = 9): MacdResult {
  const ef = ema(close, fast);
  const es = ema(close, slow);
  const dif: Num[] = close.map((_, i) => (fin(ef[i]) && fin(es[i]) ? ef[i]! - es[i]! : null));
  const dea = ema(dif, signal);
  const bar: Num[] = close.map((_, i) => (fin(dif[i]) && fin(dea[i]) ? 2 * (dif[i]! - dea[i]!) : null));
  return { dif, dea, bar };
}

export interface KdjResult { k: Num[]; d: Num[]; j: Num[] }

/**
 * KDJ(9,3,3) 国内递推口径:
 * RSV = (收盘 − 9 根内最低) ÷ (9 根内最高 − 9 根内最低) × 100;最高 = 最低(一字)时 RSV 取 50;
 * 初值 K = D = 50,K = (2×前 K + RSV) ÷ 3,D = (2×前 D + K) ÷ 3,J = 3K − 2D。
 * 窗口不齐或高 / 低 / 收盘有 null 的位置是 null,递推状态也不前进(跨缺口不造数)。
 */
export function kdjSeries(high: Num[], low: Num[], close: Num[], n = 9): KdjResult {
  const len = close.length;
  const k: Num[] = Array.from({ length: len }, () => null);
  const d: Num[] = Array.from({ length: len }, () => null);
  const j: Num[] = Array.from({ length: len }, () => null);
  let pk = 50;
  let pd = 50;
  for (let i = 0; i < len; i++) {
    const c = close[i];
    if (i < n - 1 || !fin(c)) continue;
    let hh = -Infinity;
    let ll = Infinity;
    let ok = true;
    for (let t = i - n + 1; t <= i; t++) {
      const h = high[t];
      const l = low[t];
      if (!fin(h) || !fin(l)) { ok = false; break; }
      if (h > hh) hh = h;
      if (l < ll) ll = l;
    }
    if (!ok) continue;
    const rsv = hh === ll ? 50 : ((c - ll) / (hh - ll)) * 100;
    pk = (2 * pk + rsv) / 3;
    pd = (2 * pd + pk) / 3;
    k[i] = pk; d[i] = pd; j[i] = 3 * pk - 2 * pd;
  }
  return { k, d, j };
}

/**
 * RSI(Wilder 平滑):前 period 个涨跌各取算术平均做初值,
 * 其后均值 = (前均值 × (period−1) + 本次) ÷ period;RSI = 100 × 平均涨幅 ÷ (平均涨幅 + 平均跌幅)。
 * 窗口内无涨无跌(两均值都是 0)时取 50;样本不足或序列里有 null 的位置写 null。
 */
export function rsiSeries(close: Num[], period: number): Num[] {
  const out: Num[] = close.map(() => null);
  if (!Number.isInteger(period) || period < 1) return out;
  const rsiOf = (g: number, l: number) => (g + l === 0 ? 50 : (100 * g) / (g + l));
  let gain = 0;
  let loss = 0;
  let count = 0;
  let avgG: number | null = null;
  let avgL: number | null = null;
  for (let i = 1; i < close.length; i++) {
    const c = close[i];
    const p = close[i - 1];
    if (!fin(c) || !fin(p)) return out;   // 序列里有 null:从这里截断
    const ch = c - p;
    const g = ch > 0 ? ch : 0;
    const l = ch < 0 ? -ch : 0;
    if (avgG === null || avgL === null) {
      gain += g; loss += l; count++;
      if (count === period) {
        avgG = gain / period; avgL = loss / period;
        out[i] = rsiOf(avgG, avgL);
      }
    } else {
      avgG = (avgG * (period - 1) + g) / period;
      avgL = (avgL * (period - 1) + l) / period;
      out[i] = rsiOf(avgG, avgL);
    }
  }
  return out;
}

/* ────────────────────────── 最新一组读数(读数行、悬停框、AI 上下文共用) ────────────────────────── */

export interface IndicatorReadings {
  /** 发起取数时给的代码:页面用它对齐「这组读数是哪个对象的」 */
  symbol: string;
  /** 最后一根的日期 */
  date: string;
  periodLabel: string;
  adjustLabel: string;
  /** 各均线窗口(MA_WINDOWS)的最新值;样本不足是 null */
  ma: Record<string, Num>;
  macd: { dif: Num; dea: Num; bar: Num };
  kdj: { k: Num; d: Num; j: Num };
  /** 各 RSI 窗口(RSI_WINDOWS,键是窗口数字)的最新值 */
  rsi: Record<string, Num>;
}

export interface IndicatorInput {
  symbol: string; date: string; periodLabel: string; adjustLabel: string;
  close: Num[]; high: Num[]; low: Num[];
}

/** 从 K 线序列算最新一组读数;样本不足的位置照写 null,不造数 */
export function indicatorReadings(input: IndicatorInput): IndicatorReadings {
  const last = input.close.length - 1;
  const at = (a: Num[]) => (last >= 0 ? a[last] ?? null : null);
  const ma: Record<string, Num> = {};
  for (const w of MA_WINDOWS) ma[w] = at(sma(input.close, Number(w)));
  const m = macdSeries(input.close);
  const kd = kdjSeries(input.high, input.low, input.close);
  const rsi: Record<string, Num> = {};
  for (const w of RSI_WINDOWS) rsi[String(w)] = at(rsiSeries(input.close, w));
  return {
    symbol: input.symbol, date: input.date, periodLabel: input.periodLabel, adjustLabel: input.adjustLabel,
    ma,
    macd: { dif: at(m.dif), dea: at(m.dea), bar: at(m.bar) },
    kdj: { k: at(kd.k), d: at(kd.d), j: at(kd.j) },
    rsi,
  };
}

/** 读数文本:样本不足写「不足」不写 0;小数位随量级自适应 */
export function fmtIndicator(x: Num): string {
  if (!fin(x)) return "不足";
  const a = Math.abs(x);
  if (a === 0) return "0.00";
  if (a >= 100) return x.toFixed(1);
  if (a >= 1) return x.toFixed(2);
  if (a >= 0.01) return x.toFixed(3);
  return x.toFixed(4);
}

/** 选定副图指标的三条读数(名字、文本):读数行与悬停框共用一份 */
export function readoutItems(kind: SubIndicator, r: IndicatorReadings): [string, string][] {
  if (kind === "macd") return [["DIF", fmtIndicator(r.macd.dif)], ["DEA", fmtIndicator(r.macd.dea)], ["柱", fmtIndicator(r.macd.bar)]];
  if (kind === "kdj") return [["K", fmtIndicator(r.kdj.k)], ["D", fmtIndicator(r.kdj.d)], ["J", fmtIndicator(r.kdj.j)]];
  return RSI_WINDOWS.map((w) => [`RSI${w}`, fmtIndicator(r.rsi[String(w)] ?? null)] as [string, string]);
}

/** AI 上下文:只给算出来的数与口径,不给建议;样本不足照写「不足」 */
export function indicatorContextText(r: IndicatorReadings): string {
  const head = `走势指标(${r.symbol}${r.adjustLabel ? ` · ${r.adjustLabel}` : ""}${r.periodLabel ? ` · ${r.periodLabel}` : ""} · 截至 ${r.date} 收盘):`;
  const lines = [
    `均线:${MA_WINDOWS.map((w) => `MA${w}=${fmtIndicator(r.ma[w] ?? null)}`).join(";")}`,
    `${INDICATOR_CALIBER.macd}:DIF=${fmtIndicator(r.macd.dif)};DEA=${fmtIndicator(r.macd.dea)};柱=${fmtIndicator(r.macd.bar)}`,
    `${INDICATOR_CALIBER.kdj}:K=${fmtIndicator(r.kdj.k)};D=${fmtIndicator(r.kdj.d)};J=${fmtIndicator(r.kdj.j)}`,
    `${INDICATOR_CALIBER.rsi}:${RSI_WINDOWS.map((w) => `RSI${w}=${fmtIndicator(r.rsi[String(w)] ?? null)}`).join(";")}`,
  ];
  return [
    head, ...lines,
    "口径:均线为收盘价的简单移动平均;MACD 的 EMA 以 SMA 起步,柱 =(DIF − DEA)×2;KDJ 为国内递推口径(初值 K=D=50);RSI 用 Wilder 平滑。「不足」= 样本没到窗口要求,不造数。读数是已发生盘面的描述,不是买卖信号。",
  ].join("\n");
}