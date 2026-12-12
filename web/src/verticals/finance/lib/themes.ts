// 风格族登记表：一套「风格族」= 明亮 + 黑暗两套完整 token，与 index.css 里的
// .theme-<id> / .theme-<id>.dark 块一一对应。加一族 = index.css 加两块 token + 这里加一条登记；
// 组件代码一行不改。
// 模式（明亮 / 黑暗）是族的属性，不是族的名字：vr-theme 记族、vr-scheme 记模式（见 useTheme），
// 顶栏按钮在族内翻模式，系统配置里换族。
// 色板角色（background / card / primary / chart-* …）跨族不变，变的只是每格的值——
// 红涨绿跌、面板方框、字阶层级在每个族里都保留。

export type Scheme = "light" | "dark";

export interface ThemeDef {
  id: string;
  label: string;
  blurb: string;
  /** 这台浏览器没存过模式（vr-scheme 缺失或坏值）时，这一族落在哪一边 */
  defaultScheme: Scheme;
  /** 设置页双色小签（明亮 / 黑暗各三格：页面底 / 面板 / 主色）的近似 hex：只做预览，颜色真源在 index.css */
  swatch: { light: { bg: string; card: string; accent: string }; dark: { bg: string; card: string; accent: string } };
}

export const THEME_STORAGE_KEY = "vr-theme";
/** 模式键：只进这台浏览器的 localStorage，不写安装级 —— 新浏览器打开 = 族 + 族的默认模式 */
export const SCHEME_STORAGE_KEY = "vr-scheme";
export const DEFAULT_THEME_ID = "moye";
/** 顶栏模式切换按钮的两端回落族：旧 localStorage 里的 "dark" / "light" 也按这两个值迁移 */
export const DARK_DEFAULT_ID = "moye";
export const LIGHT_DEFAULT_ID = "xuanzhi";

export const THEMES: ThemeDef[] = [
  {
    id: "moye", label: "墨夜", defaultScheme: "dark",
    blurb: "石墨夜底 + 品牌橙，默认族；明亮侧是冷灰纸底 + 压深橙",
    swatch: {
      light: { bg: "#F3F4F6", card: "#FFFFFF", accent: "#C93C08" },
      dark: { bg: "#0E0F11", card: "#141519", accent: "#FF5A1F" },
    },
  },
  {
    id: "dailan", label: "靛蓝", defaultScheme: "dark",
    blurb: "蓝调夜底 + 电光青；明亮侧是靛调纸底 + 深蔚蓝，青身份两模式一致",
    swatch: {
      light: { bg: "#F3F4F7", card: "#FFFFFF", accent: "#0D6696" },
      dark: { bg: "#111318", card: "#181A20", accent: "#0DA2E7" },
    },
  },
  {
    id: "xuanzhi", label: "宣纸", defaultScheme: "light",
    blurb: "暖白宣纸底 + 深朱橙，原来的亮色；夜侧是暖炭墨 + 朱橙提亮",
    swatch: {
      light: { bg: "#F7F7F8", card: "#FFFFFF", accent: "#AD390B" },
      dark: { bg: "#161413", card: "#1E1C1A", accent: "#F46A34" },
    },
  },
  {
    id: "qingci", label: "青瓷", defaultScheme: "light",
    blurb: "青调白底 + 青瓷釉色；夜侧是深青炭 + 亮青瓷",
    swatch: {
      light: { bg: "#F4F6F6", card: "#FCFDFD", accent: "#207379" },
      dark: { bg: "#121617", card: "#191E1F", accent: "#45C2C4" },
    },
  },
  {
    id: "yuebai", label: "月白", defaultScheme: "light",
    blurb: "月白素纸底 + 墨蓝，安静的阅读面；夜侧是午夜蓝 + 月光钢蓝",
    swatch: {
      light: { bg: "#F3F5F6", card: "#FFFFFF", accent: "#2A5692" },
      dark: { bg: "#12161C", card: "#191D24", accent: "#5A9EE2" },
    },
  },
  {
    id: "xiangye", label: "缃叶", defaultScheme: "light",
    blurb: "丝绢象牙底 + 深金，旧书的暖光；夜侧是暖土炭 + 鎏金",
    swatch: {
      light: { bg: "#F5F4EF", card: "#FDFDFB", accent: "#906A09" },
      dark: { bg: "#171512", card: "#1F1D19", accent: "#EEB82F" },
    },
  },
  // 2026-12-12 加三族(Simon:有设计感、去 ai 味 —— 中性底都带一点倾向的色,不配紫罗兰白底那套默认感)
  {
    id: "songyan", label: "松烟", defaultScheme: "dark",
    blurb: "松烟墨绿夜底 + 松青提亮,林间的安静;明亮侧是雾松纸底 + 深松绿",
    swatch: {
      light: { bg: "#F1F4F2", card: "#FAFCFB", accent: "#26644D" },
      dark: { bg: "#101614", card: "#18201D", accent: "#52B48E" },
    },
  },
  {
    id: "jianghong", label: "绛红", defaultScheme: "light",
    blurb: "绛红压暖纸底,庄重的阅读面;夜侧是绛墨炭 + 亮绯",
    swatch: {
      light: { bg: "#F6F2F1", card: "#FCFAFA", accent: "#8E3039" },
      dark: { bg: "#171112", card: "#201718", accent: "#C75F6E" },
    },
  },
  {
    id: "ziwan", label: "紫菀", defaultScheme: "dark",
    blurb: "紫菀灰紫夜底 + 藕荷提亮,安静不甜;明亮侧是灰紫纸底 + 干玫瑰紫",
    swatch: {
      light: { bg: "#F4F1F4", card: "#FBFAFB", accent: "#6E4468" },
      dark: { bg: "#151115", card: "#1E181E", accent: "#A87BA0" },
    },
  },
];

/** 认不出的 id（旧值、手改的坏值）一律回默认族，不抛错 */
export function themeById(id: string | null | undefined): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME_ID)!;
}

/** 旧 localStorage / 旧后端里的 "dark" / "light" 映射到对应族；其余坏值回默认 */
export function migrateThemeId(saved: string | null | undefined): string {
  if (saved === "dark") return DARK_DEFAULT_ID;
  if (saved === "light") return LIGHT_DEFAULT_ID;
  return THEMES.some((t) => t.id === saved) ? saved! : DEFAULT_THEME_ID;
}

/** 模式只认 dark / light；没存过或坏值取族的默认模式 */
export function migrateScheme(saved: string | null | undefined, familyId: string): Scheme {
  if (saved === "dark" || saved === "light") return saved;
  return themeById(familyId).defaultScheme;
}