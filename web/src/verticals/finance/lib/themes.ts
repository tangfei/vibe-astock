// 主题登记表：四套完整 token（两深两浅），与 index.css 里的 .theme-* 块一一对应。
// 加一套主题 = index.css 加一块 token + 这里加一条登记；组件代码一行不改。
// 色板角色（background / card / primary / chart-* …）跨主题不变，变的只是每格的值——
// 红涨绿跌、面板方框、字阶层级在每个主题里都保留。

export type ThemeKind = "dark" | "light";

export interface ThemeDef {
  id: string;
  label: string;
  kind: ThemeKind;
  blurb: string;
  /** 设置页三色小签（页面底 / 面板 / 主色）的近似 hex：只做预览，颜色真源在 index.css */
  swatch: { bg: string; card: string; accent: string };
}

export const THEME_STORAGE_KEY = "vr-theme";
export const DEFAULT_THEME_ID = "moye";
/** 深浅切换按钮回落的两个默认：暗 ↔ 亮 */
export const DARK_DEFAULT_ID = "moye";
export const LIGHT_DEFAULT_ID = "xuanzhi";

export const THEMES: ThemeDef[] = [
  {
    id: "moye", label: "墨夜", kind: "dark", blurb: "石墨底 + 品牌橙，默认",
    swatch: { bg: "#0E0F11", card: "#141519", accent: "#FF5A1F" },
  },
  {
    id: "dailan", label: "靛蓝", kind: "dark", blurb: "蓝调中性底 + 青色主色",
    swatch: { bg: "#111318", card: "#181A20", accent: "#0DA2E7" },
  },
  {
    id: "xuanzhi", label: "宣纸", kind: "light", blurb: "暖白纸底 + 深橙，原来的亮色",
    swatch: { bg: "#F7F7F8", card: "#FFFFFF", accent: "#AD390B" },
  },
  {
    id: "qingci", label: "青瓷", kind: "light", blurb: "青调白底 + 青瓷主色",
    swatch: { bg: "#F4F6F6", card: "#FCFDFD", accent: "#207379" },
  },
];

/** 认不出的 id（旧值、手改的坏值）一律回默认主题，不抛错 */
export function themeById(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
}

/** 旧 localStorage 里的 "dark" / "light" 映射到对应主题；其余坏值回默认 */
export function migrateThemeId(saved: string | null | undefined): string {
  if (saved === "dark") return DARK_DEFAULT_ID;
  if (saved === "light") return LIGHT_DEFAULT_ID;
  return THEMES.some((t) => t.id === saved) ? saved! : DEFAULT_THEME_ID;
}