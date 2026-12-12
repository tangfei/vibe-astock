/**
 * 四度空间页的标的代码归一:台账规范形(6 位,无前缀)或常见前缀 / 后缀写法 → 腾讯分钟线的带前缀代码。
 * 号段规则与取数层 astock_ported.get_prefix 同一套(SH_INDEX 白名单区分 000xxx 沪指数 / 深个股;
 * 92x / 4x / 8x = 北交所)。🔴 北交所返回 null —— 腾讯分钟线不支持,页面如实写原因,不猜。
 */

/** 沪市指数白名单:与深市 000xxx 个股同段,需白名单区分(沪深300 / 上证50 / 中证500 / 科创50 / 中证1000 / 上证180) */
const SH_INDEX = new Set(["000300", "000905", "000016", "000688", "000852", "000010"]);

/** 6 位代码 → 市场前缀(sh / sz / bj);不认识或北交所 → null */
function prefixOfDigits(c: string): string | null {
  if (c.startsWith("92")) return "bj";        // 北交所 2024-10 起的新号段,先于 9x 判断
  if (/^[569]/.test(c)) return "sh";          // 5x 沪 ETF/LOF,6xx 沪个股,9xx 沪 B 股
  if (/^[48]/.test(c)) return "bj";           // 4x / 8x 北交所老号段
  if (SH_INDEX.has(c)) return "sh";           // 000xxx 里的沪指数
  return "sz";                                // 深市个股 / ETF,深指数 399xxx 亦走 sz
}

/** 任意常见写法 → 带前缀代码(sh000001 / sz300308);北交所、港美股、认不出的写法 → null */
export function cnTpoSymbol(raw: unknown): string | null {
  const c = String(raw ?? "").trim().toLowerCase();
  if (!c) return null;
  const prefixed = /^(sh|sz|bj)(\d{6})$/.exec(c);
  if (prefixed) return prefixed[1] === "bj" ? null : c;   // 显式前缀透传(000001 的歧义由写的人负责);北交所不支持
  const suffixed = /^(\d{6})\.(sh|sz|bj)$/.exec(c);
  if (suffixed) return suffixed[2] === "bj" ? null : `${suffixed[2]}${suffixed[1]}`;
  const jq = /^(\d{6})\.xshg$/.exec(c);
  if (jq) return `sh${jq[1]}`;
  const jqSz = /^(\d{6})\.xshe$/.exec(c);
  if (jqSz) return `sz${jqSz[1]}`;
  if (/^\d{6}$/.test(c)) {
    const p = prefixOfDigits(c);
    return p === "bj" ? null : `${p}${c}`;
  }
  return null;
}