/**
 * 个股范围的公告(巨潮公开披露)—— 四度空间个股范围的「综合信息」。
 * 取数复用资讯雷达「A股公告」同一条链路(`api.announcements` → 端点 cninfo_announcements),不新增上游来源;
 * 端点要 6 位代码,四度空间的标的是带前缀写法(sh600519),这里用 `normalizeMarketSymbol` 过一道规范形。
 *
 * 🔴 列表摆出来是为了让人看得见 AI 拿着什么去解读上面的分布:公告与分布都只描述已发生的事,
 *    合起来读也只是事后对照 —— 不判断方向、不给买卖建议、不出目标价。
 * 🔴 没取到 / 没给条目照实说(缺、不足),不拿空列表冒充「没有公告」,也不写成 0 条。
 */
import { useEffect, useRef, useState } from "react";
import { FileText } from "lucide-react";
import { api, type Announcement } from "@/lib/api";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { cleanReason } from "../shortline/api";
import { Section } from "../shortline/FactsPanels";
import { plain } from "../shortline/format";

/** 页面与 AI 上下文共用同一个条数:读的人看到的 = 模型拿到的,不分叉 */
const SHOW = 12;

export type StockNotes =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "done"; items: Announcement[] }
  | { state: "failed"; why: string };

/** 新→旧;日期缺失的排后面(取数层拿不到日期时会退回当天,正常不会走到) */
const byDateDesc = (a: Announcement, b: Announcement) => (b.date || "").localeCompare(a.date || "");

/** 个股范围的公告取数:换代码重取,段头刷新(refreshNonce)才带 refresh=1;慢请求回来时代码已经换了就丢掉 */
export function useStockNotes(symbol: string | null, refreshNonce: number): StockNotes {
  const [st, setSt] = useState<StockNotes>(() => (symbol ? { state: "loading" } : { state: "idle" }));
  const seenNonce = useRef(refreshNonce);
  const code = symbol ? normalizeMarketSymbol(symbol) : null;
  useEffect(() => {
    const refresh = seenNonce.current !== refreshNonce;
    seenNonce.current = refreshNonce;
    if (!code) { setSt({ state: "idle" }); return; } // 大盘范围 / 认不出的代码:不取,也不摆假数
    let dropped = false;
    setSt({ state: "loading" });
    api.announcements(code, refresh)
      .then((items) => { if (!dropped) setSt({ state: "done", items: [...items].sort(byDateDesc) }); })
      .catch((e: unknown) => { if (!dropped) setSt({ state: "failed", why: cleanReason(e instanceof Error ? e.message : String(e)) }); });
    return () => { dropped = true; };
    // code 是字符串、refreshNonce 是数字,都是原始值;api.announcements 是模块级函数,不会变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, refreshNonce]);
  return st;
}

/** AI 上下文里的公告段:标题 + 日期照给,没取到照实说没取到;和分布读数拼在一起进上下文 */
export function stockNotesSummary(n: StockNotes): string {
  if (n.state === "idle") return "";
  const tail = "\n(公告与分布都只描述已发生的事:合起来读也只是事后对照 —— 不预示后续走势、不构成买卖建议。)";
  if (n.state === "loading") return `个股范围补充 —— 近期公告:还在取,这次没带上;别当成「没有公告」作答,也别凭一般知识补。${tail}`;
  if (n.state === "failed") return `个股范围补充 —— 近期公告:这次没取到(${n.why});别当成「没有公告」,也别凭一般知识补。${tail}`;
  if (!n.items.length) return `个股范围补充 —— 近期公告:巨潮这次没给条目(可能 orgId 没解析到,也可能近期确实没有);不当成「没有公告」作答,也不判断方向。${tail}`;
  const out = [`个股范围补充 —— 近期公告(巨潮公开披露,只给标题与日期;公告里的数字要以原文为准,不当事实引用):`];
  for (const it of n.items.slice(0, SHOW)) out.push(`- ${it.date || "日期不明"} ${plain(it.title)}${it.type ? `(${it.type})` : ""}`);
  if (n.items.length > SHOW) out.push(`(只列最近 ${SHOW} 条,这次取到 ${n.items.length} 条)`);
  return out.join("\n") + tail;
}

/** 公告列表:取数中 / 没取到 / 没给条目 / 有条目四种样子各写各的,缺就说缺 */
export function StockNotesView({ notes }: { notes: StockNotes }) {
  const items = notes.state === "done" ? notes.items : [];
  return (
    <Section icon={FileText} title="近期公告"
      hint="巨潮公开披露的标题与日期(与「资讯雷达 → A股公告」同一条链路);只有标题,正文与数字以公告原文为准。摆在这里是为了让人看得见 AI 拿着什么解读上面的分布 —— 公告与分布都只描述已发生的事,合起来读也只是事后对照,不是信号。">
      {notes.state === "idle" && (
        <p role="status" className="text-[13px] text-muted-foreground">还没认出一只沪深股票,没取公告。</p>
      )}
      {notes.state === "loading" && (
        <p role="status" className="text-[13px] text-muted-foreground">公告加载中…</p>
      )}
      {notes.state === "failed" && (
        <p role="status" className="text-[13px] text-muted-foreground">公告这次没取到:{notes.why}。不代表没有公告,可点右上角刷新重试。</p>
      )}
      {notes.state === "done" && !items.length && (
        <p role="status" className="text-[13px] text-muted-foreground">巨潮这次没给公告条目(可能 orgId 没解析到,也可能近期确实没有)。不当成「没有公告」。</p>
      )}
      {notes.state === "done" && items.length > 0 && (
        <>
          <ul className="space-y-1 border-l border-border/60 pl-3 text-[12px] leading-relaxed">
            {items.slice(0, SHOW).map((it, i) => (
              <li key={`${it.date}-${i}`} className="flex flex-wrap gap-x-2">
                <span className="font-mono text-muted-foreground">{it.date || "日期不明"}</span>
                <span>{plain(it.title)}</span>
                {it.type && <span className="text-[11px] text-muted-foreground/70">{it.type}</span>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground/80">
            {items.length > SHOW ? `只列最近 ${SHOW} 条;这次取到 ${items.length} 条。` : `这次取到 ${items.length} 条;AI 上下文里就是这几条。`}
          </p>
        </>
      )}
    </Section>
  );
}