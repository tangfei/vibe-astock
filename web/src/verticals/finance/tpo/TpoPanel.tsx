/**
 * 四度空间面板:取数(useTpo)+ 网格图(TpoChart)+ 分布读数 + 口径说明 + AI 页面上下文。
 * 大盘与个股共用这一块面板;个股范围由页面(StockNotes)多传一段公告等综合信息(contextExtra)与一套个股建议问题。
 * 🔴 分布是事后事实,不是信号 —— POC / 价值区域 / IB / HVN / LVN 都描述当天字母落在哪些价格桶,
 *    不预示后续走势、不构成买卖建议;这页没有金额、持仓与个人数据,AI 上下文只放分布读数与公开披露的公告标题。
 * 口径弹窗与 AI 上下文共用同一份数字读法(fmtPrice / coverage),页面与对话不分叉。
 */
import { Grid3x3 } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { DirectionReadCard } from "../components/DirectionReadCard";
import { cleanReason } from "../shortline/api";
import { Section } from "../shortline/FactsPanels";
import { plain, safeArray } from "../shortline/format";
import { GapsAndSource, ViewSlot } from "../shortline/ViewBits";
import { fmtPrice, TpoChart } from "./TpoChart";
import { useTpo } from "./useTpo";
import type { TpoDirectionCondition, TpoResult } from "./viewTypes";

/** 日 / 周 / 月档?跨期合成剖面(每根 K 线一列);与 orchestrator finance/tpo/profile.ts 同一套 */
const MULTI_PERIODS = new Set(["day", "week", "month"]);
export function isMultiPeriod(period: string): boolean { return MULTI_PERIODS.has(period); }
/** 档位的页面叫法:分钟档「m5 分钟」;日 / 周 / 月档「日 K / 周 K / 月 K」 */
export function tpoPeriodLabel(period: string): string {
  if (period === "day") return "日 K";
  if (period === "week") return "周 K";
  if (period === "month") return "月 K";
  return `${period} 分钟`;
}

/** 口径弹窗:网格与读数的确定性口径(测试对着查) */
export const TPO_CALIBER =
  "桶宽(自动):当日高低 span ÷ 26 取整到 {1, 2, 2.5, 5}×10^k;行按 floor(价格 ÷ 桶宽)归位,网格原点 = 当日最低所在行。\n" +
  "POC = 字母最多的行;并列取离当日中点 (最低+最高)÷2 最近,再并列取低行。\n" +
  "价值区域:自 POC 逐行扩(每步取上 / 下相邻行中字母多的一侧,并列先上侧),到全部字母的 70%(向上取整)为止,上下边界是 VAH / VAL。\n" +
  "IB = 自首根 K 线时间起 30 分钟内各根的最高 / 最低;日 / 周 / 月档 30 分钟窗口不足一根 K 线,IB = 首根 K 线高低。\n" +
  "HVN / LVN = 字母数 ≥ 均值×1.5 / 0 < 字母数 ≤ 均值×0.5 的行;缺口 = 0 字母的连续价格桶段。\n" +
  "分钟 K 线只有不复权价;腾讯分钟线最多回看 320 根,窗口外的日子如实报缺口,不造数。\n" +
  "日 / 周 / 月档:每根 K 线一列、跨期合成剖面;默认前复权(腾讯 qfq),最多回看 640 根;末根所在周期没走完 = 未收完(半根)。\n" +
  "方向读数 = 条件命中率:窗口内同结构日中次日收涨(收盘 > 前收)的比例,带样本数,样本不足报空(算式与样本数见 calc/SPEC.md §2e);它是历史频率读数,不是预测模型,也不构成买卖建议。";

/** AI 的建议问题:解读框架,不是买卖建议(测试对着查不带荐股措辞) */
export const TPO_SUGGESTIONS = [
  "POC 在当日高低点之间什么位置:当天的价格重心落在分布的哪一段(只看已发生的分布)",
  "价值区域的字母分布偏上还是偏下:HVN、LVN 与缺口行合起来怎么读当天对价位的接受与拒绝",
  "IB 区间高低和 POC 的关系:开盘半小时的波动放在全天分布里处于什么位置",
  "按时间列读字母密度:哪些时段字母密集、哪些价格段穿过没停留,说明了什么已发生的盘面现象",
];

/** 个股范围的建议问题:把当天的事后分布与近期公开披露对照着读;同样只是解读框架,不是买卖建议 */
export const TPO_STOCK_SUGGESTIONS = [
  "结合近期公告看这段分布:POC 和价值区域落在哪些价格段,说明当天对哪些价位接受了(只读已发生的现象)",
  "公告日期和分布的日子对上:公告前后那几根 K 线的字母密度、缺口行有什么已发生的差别(不当因果,也不当预测)",
  "价值区域偏上还是偏下,配上近期公告的类型,当天对价位的接受与拒绝怎么读",
];

/** 覆盖率百分数(一位小数):上线是小数,页面照「72.7%」写 */
function covPct(coverage: number | null | undefined): string {
  return typeof coverage === "number" && Number.isFinite(coverage) ? `${Math.round(coverage * 1000) / 10}%` : "—";
}

/** 缺口行数(连续段求和) */
function gapRows(gaps: { from_idx: number; to_idx: number }[]): number {
  return gaps.reduce((s, g) => s + (g.to_idx - g.from_idx + 1), 0);
}

/** 分布读数一行:值没取到画「—」,口径写在行尾 */
function ReadingRow({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <tr className="border-b border-border/40 align-top last:border-0">
      <td className="py-1.5 pr-3 font-semibold">{label}</td>
      <td className="py-1.5 pr-3 tabular-nums">{value}</td>
      {note && <td className="py-1.5 text-[11px] leading-relaxed text-muted-foreground">{note}</td>}
    </tr>
  );
}

/** 方向读数(条件命中率):出得了卡就用 DirectionReadCard(口径与脚注只写一处);
 *  没取到 / 没算出来如实写原因,不静默丢掉、不拿 0 冒充 */
function DirectionBlock({ r }: { r: TpoResult }) {
  const dir = r.direction;
  if (dir && safeArray(dir.conditions).length > 0) {
    return <DirectionReadCard direction={dir} note="方向读数固定按日 K 计算,与上方分布档位无关" />;
  }
  const why = dir ? (dir.reason || "原因没给") : (r.direction_error || "原因没给");
  return (
    <div className="mb-4 rounded-lg border border-border/60 p-3 text-[12px] leading-relaxed text-muted-foreground">
      <b className="text-foreground">方向读数 · 条件命中率</b> 没给出:{cleanReason(why)} —— 不拿 0 冒充;算式与样本数见 calc/SPEC.md §2e。
    </div>
  );
}

export function TpoView({ r }: { r: TpoResult }) {
  const gaps = safeArray<string>(r.gaps);
  const d = r.profile?.details ?? null;
  const multi = isMultiPeriod(r.period);
  if (!r.available || !d) {
    return (
      <div className="space-y-4">
        <Section icon={Grid3x3} title="四度空间" available={false} reason={cleanReason(r.reason ?? "")}>{null}</Section>
        <DirectionBlock r={r} />
        <GapsAndSource gaps={gaps} source={r.source} />
      </div>
    );
  }
  const unit = r.unit;
  const gapsList = safeArray<{ from_idx: number; to_idx: number }>(d.gaps);
  const settledText = r.settled
    ? (multi ? "末根已收完" : "当日已收完")
    : (multi ? "本期未收完 —— 数字还会变,本次结果不缓存" : "盘中未收完 —— 数字还会变,本次结果不缓存");
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed">
        <p className="font-semibold text-foreground">{plain(r.note)}</p>
        <p className="mt-0.5"><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">数据日 {r.day} · {tpoPeriodLabel(r.period)} · {r.bars ?? "—"} 根 · {settledText} · {plain(r.timeliness)}</p>
      </div>
      <DirectionBlock r={r} />
      <Section icon={Grid3x3} title="TPO 网格" hint="行 = 价格桶、列 = 时间桶,格子里是该时段的字母;横向滚动看全部时段。" caliber={TPO_CALIBER}>
        <TpoChart d={d} />
      </Section>
      <Section icon={Grid3x3} title="分布读数" hint="全部由 calc.tpo.tpo_profile 算出(确定性口径,见右侧口径);取不到的画「—」,不拿 0 冒充。">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-[12px]">
            <thead>
              <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
                <th className="py-1.5 pr-3 text-left font-medium">读数</th>
                <th className="py-1.5 pr-3 text-left font-medium">值</th>
                <th className="py-1.5 text-left font-medium">说明</th>
              </tr>
            </thead>
            <tbody>
              <ReadingRow label="POC(字母最多的价格桶)" value={`${fmtPrice(d.poc.mid)} ${unit}(${d.poc.count} 字母)`}
                note={`桶 ${fmtPrice(d.poc.low)} ~ ${fmtPrice(d.poc.high)};并列取离当日中点最近`} />
              <ReadingRow label="价值区域(VAL ~ VAH)" value={`${fmtPrice(d.value_area.val)} ~ ${fmtPrice(d.value_area.vah)} ${unit}(${d.value_area.letters} 字母)`}
                note={`覆盖 ${covPct(d.value_area.coverage)} 字母(目标 ${d.value_area.target} 个,70% 向上取整);行 ${d.value_area.lo_idx}–${d.value_area.hi_idx}`} />
              <ReadingRow label="IB(开盘区间)" value={`${fmtPrice(d.ib.low)} ~ ${fmtPrice(d.ib.high)} ${unit}(${d.ib.bars} 根)`}
                note={d.ib.basis === "first_bar"
                  ? "IB = 首根 K 线高低(日 / 周 / 月档:30 分钟窗口不足一根 K 线)"
                  : `自首根 ${d.ib.first_time} 起 ${d.ib.minutes} 分钟`} />
              <ReadingRow label={multi ? "窗口高低" : "当日高低"} value={`${fmtPrice(d.day.high)} / ${fmtPrice(d.day.low)} ${unit}`}
                note={`中点 ${fmtPrice(d.day.mid)};覆盖${multi ? "周期" : "时段"} ${d.day.first_time} ~ ${d.day.last_time}`} />
              <ReadingRow label="价格桶宽" value={`${fmtPrice(d.bucket)} ${unit}(${d.bucket_mode === "auto" ? "自动" : "固定"})`}
                note={`网格原点 ${fmtPrice(d.base)};${fmtPrice(d.bucket)} × ${d.rows.length} 行`} />
              <ReadingRow label="网格" value={`${d.rows.length} 行 × ${d.columns.length} 列`}
                note={`字母共 ${d.total_letters} 个;${multi ? "窗口内" : "当日"} ${d.bars} 根 K 线`} />
              <ReadingRow label="HVN / LVN" value={`${safeArray<number>(d.hvn_rows).length} 行 / ${safeArray<number>(d.lvn_rows).length} 行`}
                note="HVN = 字母数 ≥ 均值×1.5;LVN = 0 < 字母数 ≤ 均值×0.5" />
              <ReadingRow label="缺口" value={`${gapsList.length} 段 · ${gapRows(gapsList)} 行`}
                note={gapsList.length ? `如行 ${gapsList[0]!.from_idx}–${gapsList[0]!.to_idx}(0 字母的连续价格桶)` : "没有 0 字母的价格桶段"} />
              <ReadingRow label="收完没有" value={settledText}
                note={multi ? "末根(最新一期)的周期走完才算收完:日档当天没收盘、周 / 月档本期没走完 = 半根" : "当日最后一根 ≥ 15:00,或数据日在今天之前,才算收完"} />
            </tbody>
          </table>
        </div>
      </Section>
      <GapsAndSource gaps={gaps} source={r.source} />
    </div>
  );
}

/** 方向读数进 AI 上下文的几行:条件 + 最新一根是否满足 + 历史次日上涨率 + 样本数;
 *  没取到 / 没算出来写明原因,不静默丢掉、不拿 0 冒充。算式与样本数见 calc/SPEC.md §2e */
function directionLines(r: TpoResult): string[] {
  const dir = r.direction;
  if (!dir || safeArray(dir.conditions).length === 0) {
    const why = dir?.reason || r.direction_error || "原因没给";
    return [`- 方向读数(条件命中率)没给出:${cleanReason(why)} —— 不拿 0 冒充。`];
  }
  const conds = safeArray<TpoDirectionCondition>(dir.conditions);
  const out = [
    `- 方向读数 = 条件命中率(条件 + 最新一根是否满足 + 历史同结构日子的次日上涨率 + 样本数;窗口 ${dir.first_date ?? "?"}..${dir.last_date ?? "?"},最少样本 ${dir.min_samples ?? "?"};算式见 calc/SPEC.md §2e):`,
  ];
  for (const c of conds) {
    const rate = c.up_rate == null
      ? `报空(样本 ${c.samples},不足最少样本 ${dir.min_samples ?? "?"})`
      : `${Math.round(c.up_rate * 100)}%(样本 ${c.samples})`;
    out.push(`  - ${c.label}:最新一根${c.state ? "满足" : "不满足"};历史次日上涨率 ${rate}`);
  }
  out.push("- 方向读数是历史频率读数,不是预测模型,不构成买卖建议。");
  return out;
}

/** AI 页面上下文:只放市场分布读数、方向读数与缺口,不带任何买卖措辞 */
export function tpoSummary(r: TpoResult): string {
  const d = r.profile?.details ?? null;
  const multi = isMultiPeriod(r.period);
  const head = `四度空间(TPO):${r.symbol} ${r.day || "最新"} · ${tpoPeriodLabel(r.period)}。`;
  if (!r.available || !d) {
    return [head, `没算出来:${cleanReason(r.reason ?? "") || "原因不明"}`, ...directionLines(r), plain(r.note)].join("\n");
  }
  const out = [
    head,
    plain(r.summary),
    `- POC:${fmtPrice(d.poc.mid)} ${r.unit}(字母 ${d.poc.count} 个;桶 ${fmtPrice(d.poc.low)} ~ ${fmtPrice(d.poc.high)})`,
    `- 价值区域:VAL ${fmtPrice(d.value_area.val)} ~ VAH ${fmtPrice(d.value_area.vah)} ${r.unit}(${d.value_area.letters} 字母,覆盖 ${covPct(d.value_area.coverage)})`,
    d.ib.basis === "first_bar"
      ? `- IB(首根 K 线高低):${fmtPrice(d.ib.low)} ~ ${fmtPrice(d.ib.high)} ${r.unit}(${d.ib.bars} 根)`
      : `- IB(首 ${d.ib.minutes} 分钟):${fmtPrice(d.ib.low)} ~ ${fmtPrice(d.ib.high)} ${r.unit}(${d.ib.bars} 根)`,
    `- ${multi ? "窗口高低" : "当日高低"}:${fmtPrice(d.day.high)} / ${fmtPrice(d.day.low)} ${r.unit};${multi ? "周期" : "时段"} ${d.day.first_time} ~ ${d.day.last_time}`,
    ...directionLines(r),
    `- 桶宽 ${fmtPrice(d.bucket)} ${r.unit}(${d.bucket_mode === "auto" ? "自动" : "固定"});网格 ${d.rows.length} 行 × ${d.columns.length} 列;字母共 ${d.total_letters} 个;${d.bars} 根 K 线`,
    `- HVN ${safeArray<number>(d.hvn_rows).length} 行 · LVN ${safeArray<number>(d.lvn_rows).length} 行 · 缺口 ${safeArray(d.gaps).length} 段(${gapRows(safeArray<{ from_idx: number; to_idx: number }>(d.gaps))} 行)`,
    `- ${r.settled ? (multi ? "末根已收完" : "当日已收完") : (multi ? "末根未收完,数字还会变" : "盘中未收完,数字还会变")}`,
    plain(r.note),
  ];
  if (r.timeliness) out.push(`时效:${plain(r.timeliness)}`);
  if (safeArray<string>(r.gaps).length) out.push(`缺口:${safeArray<string>(r.gaps).join(";")}`);
  return out.join("\n");
}

/**
 * AI 上下文 = 分布读数 + (个股范围的)公告等综合信息。
 * 公告没取到时不静默丢掉:那段自己写着「没取到 / 没给条目」,模型才知道别当成「没有公告」作答。
 */
export function tpoAiContext(r: TpoResult, extra?: string): string {
  const base = tpoSummary(r);
  return extra ? `${base}\n\n${extra}` : base;
}

export function TpoPanel({ symbol, day, period, refreshNonce, onBusy, contextExtra, suggestions }: {
  symbol: string; day?: string; period?: string; refreshNonce: number; onBusy?: (busy: boolean) => void;
  /** 个股范围:公告等综合信息,拼在分布读数后面一起进 AI 上下文(大盘不传 = 只放分布读数) */
  contextExtra?: string;
  /** 个股范围换一套建议问题;不传 = 大盘那套 */
  suggestions?: string[];
}) {
  const st = useTpo({ symbol, day, period }, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  // 换标的 / 换日子 / 换档位都换 key:上一页的对话历史不跟过来
  useAiPage(r ? {
    key: `tpo:${r.symbol}:${r.day || "latest"}:${r.period}`,
    title: `四度空间 ${r.day} ${r.symbol}`,
    context: tpoAiContext(r, contextExtra),
    suggestions: suggestions ?? TPO_SUGGESTIONS,
  } : null);
  return <ViewSlot st={st} label="四度空间" slow="腾讯分钟线首取要十几秒;窗口外的日子会如实报缺口">{(x) => <TpoView r={x} />}</ViewSlot>;
}