/**
 * 量化研究 · 拥挤与趋同:成交额集中度、拥挤分位与风格超额,全是市场结构读数。
 * 🔴 结构读数 + 条件命中率方向读数 —— 拥挤是风险状态描述,不等于价格一定反转;每个数字带算式,口径见 Caliber;
 * 方向读数是历史频率读数,不是买卖建议(条件 / 样本数,算式见 calc/SPEC.md §2e,统一渲染 DirectionReadCard)。
 * 当下口径(useNowView,不发 date):后端自己定最近定稿交易日;取不到写原因,不显示成 0。
 */
import { Gauge, Layers3 } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { DirectionReadCard, type DirectionRead } from "../components/DirectionReadCard";
import { DIRECTION_BENCHMARK, DIRECTION_CARD_NOTE, useTpoDirection } from "../lib/direction";
import { cleanReason } from "../shortline/api";
import { Section } from "../shortline/FactsPanels";
import { finite, plain, safeArray } from "../shortline/format";
import { useNowView } from "../shortline/useView";
import { GapsAndSource, ViewSlot } from "../shortline/ViewBits";
import type { CrowdingReading, CrowdingResult, CrowdingStyleRow } from "./viewTypes";

/** 面板头那句钉死的话:测试对着它查(与后端 CROWDING_NOTE 同一口径 —— 方向读数报出来,不藏) */
export const NOT_SIGNAL = "结构读数 + 条件命中率方向读数(条件 / 样本数,算式见 calc/SPEC.md §2e);拥挤是风险状态描述,不等于价格一定反转;历史频率读数,不是买卖建议";

/** 拥挤读数的口径弹窗:单日单源、成交额口径不混比、分位按快照累计、高换手占比是缺口(测试对着查) */
export const CROWD_CALIBER =
  "单日单源:通达信盘后包,一个交易日一套数。\n" +
  "成交额口径不混比:本页的成交额都来自同一口径,不与别页的成交额混比。\n" +
  "分位从上线日起按每日快照累计:样本不足时照写 sample_note,不硬算。\n" +
  "高换手占比是缺口:盘后包没有换手率字段,不造数、不显示成 0。\n" +
  "风格池成分成交额占比没取到时写明原因,不显示成 0。";

const SUGGESTIONS = [
  "成交额集中度这几个读数,和情绪复盘的赚钱效应、涨停结构对得上吗",
  "小微盘风格代理(国证2000 / 中证1000)的 20 / 60 / 120 日超额最近是什么走向,说明了什么已发生的现象",
  "哪个读数的分位最高,这种结构状态通常怎么读(只看风险状态,不看买卖)",
];

/** 读数按 kind 写值:没取到画「—」不画 0;pct / score / count 已是数,带单位;
 *  HHI 常年在 0.00x 量级,两位小数会显示成 0.00 —— 它单独给四位 */
export function crowdingValue(r: Pick<CrowdingReading, "key" | "value" | "kind" | "unit">): string {
  const n = finite(r.value);
  if (n == null) return "—";
  const unit = r.unit || (r.kind === "pct" ? "%" : "");
  const digits = r.key === "hhi" ? 4 : r.kind === "pct" || r.kind === "score" ? 2 : 1;
  const num = Number.isInteger(n) ? String(n) : n.toFixed(digits);
  return `${num}${unit}`;
}

/** 分位一格:上线的分位是 0~1(口径同 history.ts 的 percentile),照页面表头的「0~100」×100 取整,照 HistoryTab 的写法;
 *  样本不足照写 sample_note 原文;都没有画「—」。表格、AI 上下文共用这一份,口径不分叉 */
export function percentileText(p: number | null | undefined, fallback: string | null | undefined): string {
  return p != null ? `${Math.round(p * 100)}` : plain(fallback) || "—";
}

/** 超额一格:风格指数与基准的涨跌幅差,单位是百分点 —— 写明「个百分点」,不借 % 的写法(和个股涨跌幅区分) */
function excessText(row: CrowdingStyleRow): string {
  const pp = (v: number | null | undefined): string => {
    const n = finite(v);
    return n == null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)} 个百分点`;
  };
  return `20日 ${pp(row.excess.d20)} · 60日 ${pp(row.excess.d60)} · 120日 ${pp(row.excess.d120)}`;
}

type StylePool = CrowdingResult["style"]["pool"];
/** 后端契约钉死风格区在;只防版本错配时的裸 undefined —— 缺了照实写「没取到」,不造数 */
const MISSING_POOL: StylePool = { available: false, reason: "风格池结构没取到", share: null, share_percentile: null, sample_days: 0, sample_note: null, index_name: "" };

export function CrowdingView({ r, direction }: { r: CrowdingResult; direction?: DirectionRead | null }) {
  const gaps = safeArray<string>(r.gaps);
  if (!r.available) {
    return (
      <div className="space-y-4">
        <Section icon={Gauge} title="拥挤与趋同" available={false} reason={cleanReason(r.reason ?? "")}>{null}</Section>
        <GapsAndSource gaps={gaps} source={r.source} />
      </div>
    );
  }
  const readings = safeArray<CrowdingReading>(r.readings);
  const st = r.style ?? { pool: MISSING_POOL, excess: [], benchmark: "" };
  const pool = st.pool ?? MISSING_POOL;
  const excess = safeArray<CrowdingStyleRow>(st.excess);
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed">
        <p className="font-semibold text-foreground">{NOT_SIGNAL}</p>
        <p className="mt-0.5"><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5 text-muted-foreground">{plain(r.note)}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground/70">数据日 {r.date} · {plain(r.timeliness)}</p>
      </div>
      {/* 市场级方向读数:tpo 端点按基准指数(沪深300)日 K 算的条件命中率;没取到 / 样本不成形 → 卡如实不出现 */}
      <DirectionReadCard direction={direction} note={DIRECTION_CARD_NOTE} />
      <Section icon={Gauge} title="拥挤读数" hint="每个数都附算式与分位;分位是「这个读数在上线以来的快照里排到哪」,不是预测。" caliber={CROWD_CALIBER}>
        {readings.length === 0 ? <p className="text-[13px] text-muted-foreground">没有可显示的读数。</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-[12px] tabular-nums">
              <thead>
                <tr className="border-b border-border/60 text-[11px] text-muted-foreground">
                  <th className="py-1.5 pr-3 text-left font-medium">读数</th>
                  <th className="px-2 py-1.5 text-right font-medium">值</th>
                  <th className="px-2 py-1.5 text-right font-medium">分位(0~100)</th>
                  <th className="py-1.5 pl-3 text-left font-medium">口径(算式)</th>
                </tr>
              </thead>
              <tbody>
                {readings.map((x) => (
                  <tr key={x.key} className="border-b border-border/40 align-top last:border-0">
                    <td className="py-1.5 pr-3 font-semibold">{x.label}</td>
                    <td className="px-2 py-1.5 text-right font-semibold">{crowdingValue(x)}</td>
                    <td className="px-2 py-1.5 text-right">
                      {x.percentile != null
                        ? percentileText(x.percentile, x.sample_note)
                        : <span className="text-muted-foreground">{percentileText(x.percentile, x.sample_note)}</span>}
                    </td>
                    <td className="py-1.5 pl-3 text-[11px] leading-relaxed text-muted-foreground">{plain(x.formula)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
      <Section icon={Layers3} title={`风格拥挤与超额(基准 ${plain(st.benchmark)})`}
        hint="超额 = 风格相对基准的涨跌幅差(百分点);窗口不够的照写窗口说明,不硬算。池子没取到只写原因,下面的超额各行照各自的样子显示。">
        {pool.available ? (
          <p className="mb-2 text-[12px] tabular-nums">
            风格池成交额占比 <b className="text-foreground">{crowdingValue({ key: "pool_share", value: pool.share, kind: "pct", unit: "%" })}</b>
            {pool.share_percentile != null && <> · 分位 <b className="text-foreground">{percentileText(pool.share_percentile, pool.sample_note)}</b></>}
            {pool.share_percentile == null && pool.sample_note && <span className="text-muted-foreground"> · {plain(pool.sample_note)}</span>}
            <span className="ml-1 text-muted-foreground">({plain(pool.index_name)} · 样本 {pool.sample_days} 天)</span>
          </p>
        ) : (
          <p className="mb-2 text-[13px] text-muted-foreground">风格池成交额占比没算出来:{cleanReason(pool.reason ?? "") || "原因不明"}(不显示成 0)</p>
        )}
        {excess.length === 0 ? <p className="text-[13px] text-muted-foreground">没有可比对的风格。</p> : (
          <div className="space-y-1.5">
            {excess.map((row) => (
              <div key={row.code} className="border-b border-border/40 pb-1.5 text-[12px] last:border-0 last:pb-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <b>{plain(row.name)}</b><span className="text-[11px] text-muted-foreground">{row.code}</span>
                  {!row.available && <span className="text-[11px] text-muted-foreground">没算出来:{cleanReason(row.reason ?? "") || "原因不明"}</span>}
                </div>
                <div className="mt-0.5 tabular-nums text-foreground/80">{excessText(row)}</div>
                {row.window_note && <div className="mt-0.5 text-[11px] text-muted-foreground">{plain(row.window_note)}</div>}
              </div>
            ))}
          </div>
        )}
      </Section>
      <GapsAndSource gaps={gaps} source={r.source} />
    </div>
  );
}

/** AI 页面上下文:只放市场读数与缺口,不带任何买卖措辞 */
export function crowdingSummary(r: CrowdingResult): string {
  const out = [`拥挤与趋同:数据日 ${r.date}。${plain(r.summary)}`, plain(r.note)];
  if (!r.available) {
    out.push(`整页没算出来:${cleanReason(r.reason ?? "") || "原因不明"}`);
  } else {
    out.push("结构读数(成交额集中度与拥挤):");
    for (const x of safeArray<CrowdingReading>(r.readings)) {
      // 分位上线是 0~1(口径同 history.ts),上下文里照页面口径写 0~100 整数
      const p = x.percentile != null ? `分位 ${percentileText(x.percentile, x.sample_note)}` : plain(x.sample_note);
      out.push(`- ${x.label}:${crowdingValue(x)}${p ? `(${p})` : ""} · 算式:${plain(x.formula)}`);
    }
    const st = r.style ?? { pool: MISSING_POOL, excess: [], benchmark: "" };
    const pool = st.pool ?? MISSING_POOL;
    if (pool.available) {
      const p = pool.share_percentile != null ? `分位 ${percentileText(pool.share_percentile, pool.sample_note)}` : plain(pool.sample_note);
      out.push(`风格池(${pool.index_name})成交额占比 ${crowdingValue({ key: "pool_share", value: pool.share, kind: "pct", unit: "%" })}${p ? `,${p}` : ""} · 样本 ${pool.sample_days} 天`);
    } else out.push(`风格池成交额占比没算出来:${cleanReason(pool.reason ?? "") || "原因不明"}`);
    for (const row of safeArray<CrowdingStyleRow>(st.excess)) {
      out.push(row.available
        ? `- ${row.name}(${row.code})超额:${excessText(row).replace(/ · /g, " / ")}${row.window_note ? `,${plain(row.window_note)}` : ""}`
        : `- ${row.name}(${row.code})超额没算出来:${cleanReason(row.reason ?? "") || "原因不明"}`);
    }
  }
  if (r.timeliness) out.push(`时效:${plain(r.timeliness)}`);
  if (safeArray<string>(r.gaps).length) out.push(`缺口:${safeArray<string>(r.gaps).join(";")}`);
  return out.join("\n");
}

export function CrowdingTab({ refreshNonce, onBusy }: { refreshNonce: number; onBusy?: (busy: boolean) => void }) {
  const [st] = useNowView<CrowdingResult>("quant_crowding", undefined, refreshNonce, onBusy);
  // 市场级方向读数与拥挤读数并行取:同一个 tpo_profile 端点的 direction 键(基准指数日 K)
  const direction = useTpoDirection(DIRECTION_BENCHMARK, refreshNonce);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: "quant:crowding",
    title: `拥挤与趋同 ${r.date}`,
    context: crowdingSummary(r),
    suggestions: SUGGESTIONS,
  } : null);
  return <ViewSlot st={st} label="拥挤与趋同">{(d) => <CrowdingView r={d} direction={direction} />}</ViewSlot>;
}
