/**
 * 模型回来的 JSON 先直接 parse;parse 不动就先剥一层代码围栏再试;
 * 还不行就交给 jsonrepair 修形状(尾逗号、单引号、截断、弯引号这类)再 parse 一次。
 *
 * 为什么是这个顺序:模型(尤其订阅 Agent)常把结构化结果包进 ```json … ``` 里,
 * 一个裸 JSON.parse 就把整轮对话打回;这是最常见也最无争议的坏法。第二档的坏法
 * 交给 jsonrepair(Joschlia/jsonrepair,零依赖成熟库):它只修 JSON 形状、不猜语义,
 * JSON 后面还跟着散文时直接抛(「后面带散文不猜」原样保住)。修复段只认对象 / 数组
 * 开头的形状 —— jsonrepair 会把纯散文修成一个字符串,那不是「修好了」,是猜。
 *
 * 🔴 只修「形状」:修出来的 value 还要过调用方自己的结构与红线校验
 * (受控工具约束、validator、数字三级核对一个都不省)。修不出形状就返回 null,
 * 让调用方走原来的报错路径 —— 不悄悄猜一个值出来。`repaired` 标记让调用方
 * (和日志)看得出这一轮是原样解析、剥了围栏还是修了形状。
 */
import { jsonrepair } from "jsonrepair";

/** 整段被 ```xxx 围栏包住(允许围栏带语言名、前后有空行)→ 取出围栏里的正文 */
export function stripCodeFence(text: string): string {
  const m = text.match(/^[ \t]*```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```[ \t]*$/);
  return m ? m[1]! : text;
}

export interface LooseJson { value: unknown; repaired: "fence" | "repair" | null }

/** 直接 parse → 剥围栏再 parse → jsonrepair 修形状再 parse;都不行返回 null(调用方自己报错) */
export function parseModelJson(text: string): LooseJson | null {
  const t = text.trim();
  if (!t) return null;
  try { return { value: JSON.parse(t), repaired: null }; } catch { /* 往下看 */ }
  const stripped = stripCodeFence(t);
  if (stripped !== t) {
    try { return { value: JSON.parse(stripped), repaired: "fence" }; } catch { /* 往下 */ }
  }
  for (const candidate of stripped !== t ? [stripped, t] : [t]) {
    // 只修调用方要的形状(对象 / 数组):纯散文进 jsonrepair 会被包成字符串,那不是修形状是猜
    if (!/^[[{]/.test(candidate)) continue;
    try { return { value: JSON.parse(jsonrepair(candidate)), repaired: "repair" }; } catch { /* 往下 */ }
  }
  return null;
}