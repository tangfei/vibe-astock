/**
 * 模型回来的 JSON 先直接 parse;parse 不动就先剥一层代码围栏再试。
 *
 * 为什么只有剥围栏:模型(尤其订阅 Agent)常把结构化结果包进 ```json … ``` 里,
 * 一个裸 JSON.parse 就把整轮对话打回;这是最常见也最无争议的坏法。
 * 更花的坏法(尾逗号、单引号、截断)交给 jsonrepair 一类成熟的修复库 —— 本仓库
 * 现在装不了依赖(本机 npm 源不通),等源通了在 parseModelJson 里接上,调用方不用动。
 *
 * 🔴 只修「形状」:修出来的 value 还要过调用方自己的结构与红线校验
 * (受控工具约束、validator、数字三级核对一个都不省)。剥不出结构就返回 null,
 * 让调用方走原来的报错路径 —— 不悄悄猜一个值出来。
 */

/** 整段被 ```xxx 围栏包住(允许围栏带语言名、前后有空行)→ 取出围栏里的正文 */
export function stripCodeFence(text: string): string {
  const m = text.match(/^[ \t]*```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```[ \t]*$/);
  return m ? m[1]! : text;
}

export interface LooseJson { value: unknown; repaired: "fence" | null }

/** 直接 parse → 剥围栏再 parse;都不行返回 null(调用方自己报错) */
export function parseModelJson(text: string): LooseJson | null {
  const t = text.trim();
  if (!t) return null;
  try { return { value: JSON.parse(t), repaired: null }; } catch { /* 往下看 */ }
  const stripped = stripCodeFence(t);
  if (stripped !== t) {
    try { return { value: JSON.parse(stripped), repaired: "fence" }; } catch { /* 往下 */ }
  }
  return null;
}