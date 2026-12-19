/**
 * 量化研究 · 风格检测:风格池(中证500 / 中证1000 / 国证2000)对基准沪深300 的
 * 20 / 60 / 120 交易日窗口收益与超额(百分点)—— 全是历史价格事实。
 * 🔴 窗口收益与超额不是信号、不荐股;日期对齐后公共交易日不够的窗口如实留空,不硬算、不显示成 0;
 * 指数日 K 只有价格维度:成交额 / 换手率口径是缺口,写明原因。
 * 当下口径(useNowView,不发 date):后端自己定最近定稿交易日;取不到写原因。
 */
import { Scale } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { cleanReason } from "../shortline/api";
import { Section } from "../shortline/FactsPanels";
import { finite, plain, safeArray } from "../shortline/format";
import { useNowView } from "../shortline/useView";
import { GapsAndSource, ViewSlot } from "../shortline/ViewBits";
import type { StyleResult, StyleRow, StyleWindowRead } from "./viewTypes";

/** 面板头那句钉死的话:测试对着它查(与后端同一口径 —— 历史价格事实,不是信号) */
export const STYLE_NOT_SIGNAL = "风格窗口收益与超额是历史价格事实,不是信号:超额 = 风格窗口收益 − 基准同窗口收益(百分点);窗口收益是事后事实,对齐公共日不够的窗口如实留空;不写成买卖建议或择时";

/** 风格检测的口径弹窗:窗口对齐、超额单位、留空规则、缺口、池的口径(测试对着查) */
export const STYLE_CALIBER =
  "窗口 = 交易日(20 / 60 / 120):日期对齐后,两条序列落在同一批公共交易日上取数。\n" +
  "超额(百分点)= 风格窗口收益 − 基准同窗口收益;% 与百分点不混写。\n" +
  "对齐公共日不够的窗口照实留空(「—」+ 原因),不硬算、不显示成 0。\n" +
  "指数日 K 只有价格维度:成交额 / 换手率的风格口径是缺口,不造数。\n" +
  "池是指数代理(中证500 / 中证1000 / 国证2000),不是持仓归属;单个风格没取到只写那一行的原因,不拖垮整页。";

const SUGGESTIONS = [
  "三个风格指数(中证500 / 中证1000 / 国证2000)的 20 / 60 / 120 日超额最近是什么走向,说明了什么已发生的现象",
  "窗口收益与超额的口径:公共交易日对齐、超额 = 风格窗口收益 − 基准同窗口收益(百分点),哪里容易读错",
  "指数日 K 只有价格维度:成交额、换手率的风格口径缺在哪(只看事实,不看买卖)",
];

/** 一个风格一行:每窗口「N日 收益 · 超额 百分点」;没算出来画「—」不画 0;超额带符号写「个百分点」,不借 % 的写法 */
export function styleWindowText(row: StyleRow): string {
  return safeArray<StyleWindowRead>(row.windows)
    .map((w) => {
      const ret = finite(w.ret_pct);
      const pp = finite(w.spread_pp);
      const retTxt = ret == null ? "—" : `${ret > 0 ? "+" : ""}${ret.toFixed(2)}%`;
      const ppTxt = pp == null ? "—" : `${pp > 0 ? "+" : ""}${pp.toFixed(2)} 个百分点`;
      return `${w.window}日 ${retTxt} · 超额 ${ppTxt}`;
    })
    .join(" · ");
}

export function StyleView({ r }: { r: StyleResult }) {
  const gaps = safeArray<string>(r.gaps);
  if (!r.available) {
    return (
      <div className="space-y-4">
        <Section icon={Scale} title="风格检测" available={false} reason={cleanReason(r.reason ?? "")}>{null}</Section>
        <GapsAndSource gaps={gaps} source={r.source} />
      </div>
    );
  }
  const rows = safeArray<StyleRow>(r.rows);
  const bench = r.benchmark ?? { code: "", name: "" };
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12px] leading-relaxed">
        <p className="font-semibold text-foreground">{STYLE_NOT_SIGNAL}</p>
        <p className="mt-0.5"><b className="text-foreground">{plain(r.summary)}</b></p>
        <p className="mt-0.5 text-muted-foreground">{plain(r.note)}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground/70">数据日 {r.date} · {plain(r.timeliness)}{r.settled === false ? " · 盘中口径,末根数字还会变" : ""}</p>
      </div>
      <Section icon={Scale} title={`风格窗口收益与超额(基准 ${plain(bench.name)} ${plain(bench.code)})`}
        hint={`窗口 ${safeArray<number>(r.windows).join(" / ")} 交易日;基准与风格日期对齐后公共交易日 ${r.common_days ?? "—"} 天。超额 = 风格窗口收益 − 基准同窗口收益(百分点)。`}
        caliber={STYLE_CALIBER}>
        {rows.length === 0 ? <p className="text-[13px] text-muted-foreground">没有可比对的风格。</p> : (
          <div className="space-y-1.5">
            {rows.map((row) => (
              <div key={row.code} className="border-b border-border/40 pb-1.5 text-[12px] last:border-0 last:pb-0">
                <div className="flex flex-wrap items-baseline gap-2">
                  <b>{plain(row.name)}</b><span className="text-[11px] text-muted-foreground">{row.code}</span>
                  {!row.available && <span className="text-[11px] text-muted-foreground">没算出来:{cleanReason(row.reason ?? "") || "原因不明"}</span>}
                </div>
                {row.available && (
                  <>
                    <div className="mt-0.5 tabular-nums text-foreground/80">{styleWindowText(row)}</div>
                    {safeArray<StyleWindowRead>(row.windows).filter((w) => w.note).map((w) => (
                      <div key={w.window} className="mt-0.5 text-[11px] text-muted-foreground">{w.window} 日窗口:{plain(w.note)}</div>
                    ))}
                  </>
                )}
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
export function styleSummary(r: StyleResult): string {
  const out = [`风格检测:数据日 ${r.date}。${plain(r.summary)}`, plain(r.note)];
  if (!r.available) {
    out.push(`整页没算出来:${cleanReason(r.reason ?? "") || "原因不明"}`);
  } else {
    out.push(`风格窗口收益与超额(基准 ${plain(r.benchmark?.name ?? "")},窗口 ${safeArray<number>(r.windows).join(" / ")} 交易日):`);
    for (const row of safeArray<StyleRow>(r.rows)) {
      out.push(row.available
        ? `- ${row.name}(${row.code}):${styleWindowText(row).replace(/ · /g, " / ")}`
        : `- ${row.name}(${row.code})没算出来:${cleanReason(row.reason ?? "") || "原因不明"}`);
    }
  }
  if (r.timeliness) out.push(`时效:${plain(r.timeliness)}`);
  if (safeArray<string>(r.gaps).length) out.push(`缺口:${safeArray<string>(r.gaps).join(";")}`);
  return out.join("\n");
}

export function StyleTab({ refreshNonce, onBusy }: { refreshNonce: number; onBusy?: (busy: boolean) => void }) {
  const [st] = useNowView<StyleResult>("quant_style", undefined, refreshNonce, onBusy);
  const r = st.state === "done" ? st.data : null;
  useAiPage(r ? {
    key: "quant:style",
    title: `风格检测 ${r.date}`,
    context: styleSummary(r),
    suggestions: SUGGESTIONS,
  } : null);
  return <ViewSlot st={st} label="风格检测">{(d) => <StyleView r={d} />}</ViewSlot>;
}