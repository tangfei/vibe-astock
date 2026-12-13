/**
 * 量化研究 · 资金与杠杆动向:两融、龙虎榜日榜、ETF 份额变化,三块都是市场结构读数。
 * 🔴 结构读数 + 条件命中率方向读数;三榜数据日不同(两融披露 T+1),逐块标出自己的数据日,不混着比;
 * 方向读数是历史频率读数,不是买卖建议(条件 / 样本数,算式见 calc/SPEC.md §2e,统一渲染 DirectionReadCard)。
 * 当下口径(useNowView,不发 date);每块 available false → 原因照写,取不到不显示成 0。
 */
import { Landmark, PieChart, Trophy } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { DirectionReadCard, type DirectionRead } from "../components/DirectionReadCard";
import { DIRECTION_BENCHMARK, DIRECTION_CARD_NOTE, useTpoDirection } from "../lib/direction";
import { cleanReason } from "../shortline/api";
import { Section } from "../shortline/FactsPanels";
import { finite, plain, rate, safeArray, signed, yi } from "../shortline/format";
import { useNowView } from "../shortline/useView";
import { GapsAndSource, ViewSlot } from "../shortline/ViewBits";
import { percentileText } from "./CrowdingTab";
import type { FlowsEtf, FlowsLhb, FlowsMargin, FlowsResult } from "./viewTypes";

/** 面板头那句钉死的话:测试对着它查(与拥挤页同一套口径声明 —— 方向读数报出来,不藏) */
export const NOT_SIGNAL = "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);描述已发生的资金与杠杆动向,不等于价格一定怎么走;历史频率读数,不是买卖建议";

const MARGIN_CALIBER =
  "两融是交易所盘后披露,T+1:今天看到的是上一交易日的数。\n" +
  "金额一律元换算成亿;融资净买入 = 当日融资买入额 − 偿还额。\n" +
  "融资余额占流通市值比的分位从上线日起按每日快照累计,样本不足照写说明,不硬算。\n" +
  "取不到写原因,不显示成 0。";

const SUGGESTIONS = [
  "两融余额和融资净买入的 5 / 20 日累计,方向一致吗,说明了什么已发生的现象",
  "龙虎榜净买居前的票,当日涨跌幅和上榜原因对得上吗,机构席位那句注记怎么读",
  "ETF 份额变化集中在哪些品种,和两融、龙虎榜的指面对得上吗",
];

/** 后端契约钉死三块都在;只防版本错配时的裸 undefined —— 缺哪块照实写哪块「没取到」,不造数 */
const MISSING_MARGIN: FlowsMargin = { available: false, reason: "两融结构没取到", data_date: null, latest: null, rzjme_5d: null, rzjme_20d: null, float_pct_percentile: null, float_pct_sample_days: 0, float_pct_sample_note: null, series_days: 0 };
const MISSING_LHB: FlowsLhb = { available: false, reason: "龙虎榜结构没取到", date: null, count: null, top: [], inst_note: null };
const MISSING_ETF: FlowsEtf = { available: false, reason: "ETF 份额结构没取到", date: null, prev_date: null, rows: [], excluded: [], coverage: null, sz: { available: false, reason: "深市快照结构没取到", count: null, note: "" } };

function pctText(v: number | null | undefined): string {
  const n = finite(v);
  return n == null ? "—" : `${n.toFixed(2)}%`;
}

function MarginSection({ m }: { m: FlowsMargin }) {
  const l = m.latest;
  return (
    <Section icon={Landmark} title="两融"
      hint={m.data_date ? `数据日 ${m.data_date} —— 两融披露是 T+1,今天看到的是上一交易日的数。` : "数据日没取到;两融披露是 T+1。"}
      caliber={MARGIN_CALIBER}
      available={m.available} reason={m.reason != null ? cleanReason(m.reason) : undefined}>
      {l == null ? <p className="text-[13px] text-muted-foreground">最新一期两融余额没取到。</p> : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {([
            ["两融余额", yi(l.rzrqye)], ["融资余额", yi(l.rzye)], ["融券余额", yi(l.rqye)], ["融资净买入", yi(l.rzjme)],
          ] as const).map(([label, v]) => (
            <div key={label} className="rounded-md border border-border/60 px-3 py-2 text-center">
              <div className="font-mono text-lg font-bold tabular-nums">{v}</div>
              <div className="text-[11px] text-muted-foreground">{label}</div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 space-y-0.5 border-t border-border pt-2.5 text-[12px] tabular-nums">
        <div>
          融资余额占流通市值比 <b className="text-foreground">{pctText(l?.rzye_float_pct)}</b>
          {m.float_pct_percentile != null && <> · 分位 <b className="text-foreground">{percentileText(m.float_pct_percentile, m.float_pct_sample_note)}</b></>}
          {m.float_pct_percentile == null && m.float_pct_sample_note && <span className="text-muted-foreground"> · {plain(m.float_pct_sample_note)}</span>}
          <span className="ml-1 text-[11px] text-muted-foreground">(样本 {m.float_pct_sample_days} 天)</span>
        </div>
        <div>累计买入净额:近 5 日 <b className="text-foreground">{yi(m.rzjme_5d)}</b> · 近 20 日 <b className="text-foreground">{yi(m.rzjme_20d)}</b></div>
        <div className="text-[11px] text-muted-foreground">序列共 {m.series_days} 天;分位按这些天的每日快照累计。</div>
      </div>
    </Section>
  );
}

function LhbSection({ l }: { l: FlowsLhb }) {
  // 信封逐条只有净买(万元,后端已换算成元)与当日涨跌幅;没有换手率字段,这页也不摆换手率列
  const top = safeArray<{ code: string; name: string; net_buy: number | null; change_pct: number | null; reason: string | null }>(l.top);
  return (
    <Section icon={Trophy} title="龙虎榜日榜"
      hint={l.date ? `数据日 ${l.date}(盘后公布)。榜按当日净买额排,只列已发生上榜的票。` : "数据日没取到。"}
      available={l.available} reason={l.reason != null ? cleanReason(l.reason) : undefined}>
      <p className="mb-2 text-[12px] tabular-nums">上榜 <b className="text-foreground">{l.count ?? "—"}</b> 家 · 净买前列(最多 10 只)</p>
      {top.length === 0 ? <p className="text-[13px] text-muted-foreground">这天没有上榜名单。</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-[12px] tabular-nums">
            <thead>
              <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
                <th className="py-1.5 pr-3 text-left font-medium">股票</th>
                <th className="px-2 py-1.5 text-right font-medium">净买额</th>
                <th className="px-2 py-1.5 text-right font-medium">涨跌幅</th>
                <th className="py-1.5 pl-3 text-left font-medium">上榜原因</th>
              </tr>
            </thead>
            <tbody>
              {top.map((x, i) => (
                <tr key={`${x.code}-${i}`} className="border-b border-border/40 last:border-0">
                  <td className="py-1.5 pr-3 font-semibold">{plain(x.name)}<span className="ml-1 text-[11px] font-normal text-muted-foreground">{x.code}</span></td>
                  <td className="px-2 py-1.5 text-right">{yi(x.net_buy)}</td>
                  <td className="px-2 py-1.5 text-right">{pctText(x.change_pct)}</td>
                  <td className="py-1.5 pl-3 text-[11px] text-muted-foreground">{plain(x.reason) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {l.inst_note && <p className="mt-2 text-[11px] text-muted-foreground">{plain(l.inst_note)}</p>}
    </Section>
  );
}

function EtfSection({ e }: { e: FlowsEtf }) {
  // 展示按 |变化幅度| 降序:份额动得最狠的排最前;没取到的行不进表
  const rows = safeArray<FlowsEtf["rows"][number]>(e.rows)
    .slice()
    .sort((a, b) => Math.abs(finite(b.change_pct) ?? 0) - Math.abs(finite(a.change_pct) ?? 0));
  const excluded = safeArray<FlowsEtf["excluded"][number]>(e.excluded);
  const sz = e.sz ?? MISSING_ETF.sz;
  return (
    <Section icon={PieChart} title="ETF 份额变化(沪市)"
      hint={e.date ? `数据日 ${e.date},对比前一个份额日 ${e.prev_date ?? "—"};份额单位万份。` : "数据日没取到。"}
      available={e.available} reason={e.reason != null ? cleanReason(e.reason) : undefined}>
      <p className="mb-2 text-[12px] tabular-nums">
        按变化幅度降序 · 覆盖率 <b className="text-foreground">{rate(e.coverage)}</b>
        <span className="ml-1 text-[11px] text-muted-foreground">(本次给出份额证据的沪市 ETF 里 join 上的比例)</span>
      </p>
      {rows.length === 0 ? <p className="text-[13px] text-muted-foreground">这天没有份额变化的 ETF。</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-[12px] tabular-nums">
            <thead>
              <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
                <th className="py-1.5 pr-3 text-left font-medium">ETF</th>
                <th className="px-2 py-1.5 text-right font-medium">份额(万份)</th>
                <th className="px-2 py-1.5 text-right font-medium">前一日(万份)</th>
                <th className="px-2 py-1.5 text-right font-medium">变化</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.code} className="border-b border-border/40 last:border-0">
                  <td className="py-1.5 pr-3 font-semibold">{plain(x.name)}<span className="ml-1 text-[11px] font-normal text-muted-foreground">{x.code}</span></td>
                  <td className="px-2 py-1.5 text-right">{x.shares_10k.toLocaleString("zh-CN")}</td>
                  <td className="px-2 py-1.5 text-right text-muted-foreground">{x.prev_shares_10k.toLocaleString("zh-CN")}</td>
                  <td className="px-2 py-1.5 text-right font-semibold">{signed(x.change_pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {excluded.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">排除 {excluded.length} 只(带原因)</summary>
          <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
            {excluded.map((x) => <li key={x.code}>{plain(x.name)}({x.code}):{plain(x.reason)}</li>)}
          </ul>
        </details>
      )}
      <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
        深市快照:{sz.available ? <>{sz.count ?? "—"} 只 · {plain(sz.note)}</> : <>{cleanReason(sz.reason ?? "") || "没取到"}{sz.note && <> · {plain(sz.note)}</>}</>}
      </p>
    </Section>
  );
}

export function FlowView({ r, direction }: { r: FlowsResult; direction?: DirectionRead | null }) {
  const gaps = safeArray<string>(r.gaps);
  if (!r.available) {
    return (
      <div className="space-y-4">
        <Section icon={Landmark} title="资金与杠杆动向" available={false} reason={cleanReason(r.reason ?? "")}>{null}</Section>
        <GapsAndSource gaps={gaps} source={r.source} />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed">
        <p className="font-semibold text-foreground">{NOT_SIGNAL}</p>
        <p className="mt-0.5"><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5 text-muted-foreground">{plain(r.note)}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground/70">页面数据日 {r.date} · 三榜数据日不同,逐块标注 · {plain(r.timeliness)}</p>
      </div>
      {/* 市场级方向读数:tpo 端点按基准指数(沪深300)日 K 算的条件命中率;没取到 / 样本不成形 → 卡如实不出现 */}
      <DirectionReadCard direction={direction} note={DIRECTION_CARD_NOTE} />
      <MarginSection m={r.margin ?? MISSING_MARGIN} />
      <LhbSection l={r.lhb ?? MISSING_LHB} />
      <EtfSection e={r.etf ?? MISSING_ETF} />
      <GapsAndSource gaps={gaps} source={r.source} />
    </div>
  );
}

/** AI 页面上下文:只放市场读数与缺口,不带任何买卖措辞;三榜各自标数据日 */
export function flowsSummary(r: FlowsResult): string {
  const out = [`资金与杠杆动向:页面数据日 ${r.date}。${plain(r.summary)}`, plain(r.note)];
  if (!r.available) {
    out.push(`整页没算出来:${cleanReason(r.reason ?? "") || "原因不明"}`);
  } else {
    const m = r.margin ?? MISSING_MARGIN;
    if (!m.available) out.push(`两融:没算出来(${cleanReason(m.reason ?? "") || "原因不明"})`);
    else {
      const l = m.latest;
      out.push(`两融(数据日 ${m.data_date ?? "—"},T+1):余额 ${l ? yi(l.rzrqye) : "—"},融资 ${l ? yi(l.rzye) : "—"},融券 ${l ? yi(l.rqye) : "—"},净买入 ${l ? yi(l.rzjme) : "—"};`
        + `融资余额占流通市值比 ${l ? pctText(l.rzye_float_pct) : "—"}${m.float_pct_percentile != null ? `(分位 ${percentileText(m.float_pct_percentile, m.float_pct_sample_note)},样本 ${m.float_pct_sample_days} 天)` : m.float_pct_sample_note ? `(${plain(m.float_pct_sample_note)})` : ""};`
        + `累计买入净额:5 日 ${yi(m.rzjme_5d)},20 日 ${yi(m.rzjme_20d)}`);
    }
    const lh = r.lhb ?? MISSING_LHB;
    if (!lh.available) out.push(`龙虎榜:没算出来(${cleanReason(lh.reason ?? "") || "原因不明"})`);
    else {
      const top = safeArray<FlowsLhb["top"][number]>(lh.top)
        .map((x) => `${x.name}(${x.code})净买 ${yi(x.net_buy)}${x.change_pct != null ? `,涨跌幅 ${pctText(x.change_pct)}` : ""}${x.reason ? `,${plain(x.reason)}` : ""}`)
        .join(";");
      out.push(`龙虎榜(数据日 ${lh.date ?? "—"}):上榜 ${lh.count ?? "—"} 家;净买前列:${top || "没有名单"}${lh.inst_note ? `;${plain(lh.inst_note)}` : ""}`);
    }
    const e = r.etf ?? MISSING_ETF;
    if (!e.available) out.push(`ETF 份额:没算出来(${cleanReason(e.reason ?? "") || "原因不明"})`);
    else {
      const sz = e.sz ?? MISSING_ETF.sz;
      const rows = safeArray<FlowsEtf["rows"][number]>(e.rows)
        .map((x) => `${x.name}(${x.code})${x.shares_10k.toLocaleString("zh-CN")}→对比 ${x.prev_shares_10k.toLocaleString("zh-CN")} 万份 ${signed(x.change_pct)}`)
        .join(";");
      out.push(`ETF 份额变化(数据日 ${e.date ?? "—"},对比 ${e.prev_date ?? "—"}):覆盖率 ${rate(e.coverage)};${rows || "没有变化行"};`
        + `排除 ${safeArray<FlowsEtf["excluded"][number]>(e.excluded).map((x) => `${x.name}(${x.reason})`).join(";") || "无"};深市:${sz.available ? `${sz.count ?? "—"} 只,${plain(sz.note)}` : cleanReason(sz.reason ?? "") || "没取到"}`);
    }
  }
  if (r.timeliness) out.push(`时效:${plain(r.timeliness)}`);
  if (safeArray<string>(r.gaps).length) out.push(`缺口:${safeArray<string>(r.gaps).join(";")}`);
  return out.join("\n");
}

export function FlowTab({ refreshNonce, onBusy }: { refreshNonce: number; onBusy?: (busy: boolean) => void }) {
  const [st] = useNowView<FlowsResult>("quant_flows", undefined, refreshNonce, onBusy);
  // 市场级方向读数与三榜并行取:同一个 tpo_profile 端点的 direction 键(基准指数日 K)
  const direction = useTpoDirection(DIRECTION_BENCHMARK, refreshNonce);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: "quant:flows",
    title: `资金与杠杆动向 ${r.date}`,
    context: flowsSummary(r),
    suggestions: SUGGESTIONS,
  } : null);
  return <ViewSlot st={st} label="资金与杠杆动向">{(d) => <FlowView r={d} direction={direction} />}</ViewSlot>;
}
