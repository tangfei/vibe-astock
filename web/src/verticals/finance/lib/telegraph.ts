/**
 * 全市场快讯的证据 note 解析与外链守卫(Intel 快讯页与测试共用)。
 * 取数层 text_items 把 extra_keys 拼成 note「k=v; k=v」(每值截 120 字符);
 * 原文链接 url= 固定在最后一位(cls_telegraph_map / em_global_news 都是 content|summary 在前、url 在后)。
 * 摘要本身可能含「; 」,所以 url 按结尾锚定取,剩下的去掉前缀键当摘要 —— 不按「; 」盲切。
 */

export interface TelegraphNote {
  /** 源站正文开头的摘要(content= / summary= 前缀已去掉);没有就是空串 */
  summary: string;
  /** 原文页链接;条目没带 url= 就是空串 */
  url: string;
}

export function telegraphNote(note: unknown): TelegraphNote {
  if (typeof note !== "string" || !note.trim()) return { summary: "", url: "" };
  const s = note.trimEnd();
  const m = /(?:^|; )url=(\S+)$/.exec(s);
  const url = m ? m[1]! : "";
  const rest = m ? s.slice(0, m.index) : s;
  return { summary: rest.replace(/^(content|summary)=/, "").trim(), url };
}

/** 外链只放行 https —— 快讯链接来自源站接口,这里防的是万一混进 javascript: / data: / http: 的串。
 *  大小写敏感是有意的:RFC 里 scheme 不分大小写,但真实链接全是小写,大写 HTTP:// 当可疑处理更稳 */
export function safeExternalUrl(u: unknown): string {
  const s = typeof u === "string" ? u.trim() : "";
  return /^https:\/\//.test(s) ? s : "";
}