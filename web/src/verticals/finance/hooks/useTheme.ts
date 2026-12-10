import { useEffect, useSyncExternalStore } from "react";

import { backend } from "@/lib/backend";
import { storageGet, storageSet } from "@/lib/storage";
import {
  SCHEME_STORAGE_KEY, THEMES, THEME_STORAGE_KEY,
  migrateScheme, migrateThemeId, themeById, type Scheme, type ThemeDef,
} from "@/lib/themes";

// 模块级小仓库：顶栏的模式切换按钮和系统配置里的风格族选择器是两个入口，
// 共享同一份「当前族 + 当前模式」和同一组监听者，两边显示不会各说各话。
// 两个键各管一件事：vr-theme 记族（安装级 + 本机），vr-scheme 记模式（只本机）。
let currentId: string | null = null;
let rememberedScheme: Scheme | null = null;
const listeners = new Set<() => void>();

function getFamilyId(): string {
  if (currentId === null) {
    currentId = migrateThemeId(storageGet(THEME_STORAGE_KEY));
  }
  return currentId;
}

function getScheme(): Scheme {
  if (rememberedScheme === null) {
    rememberedScheme = migrateScheme(storageGet(SCHEME_STORAGE_KEY), getFamilyId());
  }
  return rememberedScheme;
}

/** 订阅族 / 模式变化（顶栏按钮、设置页选择器、界面测试都用它；返回取消订阅） */
export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 把「族 + 模式」挂到 <html>：主题类（theme-<id>）管整套配色，
    模式类（dark / light）管 color-scheme、AI 面板的取色范围和 .theme-<id>.dark 的黑暗叠加。
    图表调色板（usePalette）盯着类名变化重算，所以必须走类名，不能只改 data 属性。 */
function applyThemeClasses(id: string, scheme: Scheme): void {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  el.classList.toggle("dark", scheme === "dark");
  el.classList.toggle("light", scheme === "light");
  for (const t of THEMES) el.classList.toggle(`theme-${t.id}`, t.id === id);
}

/** 安装级默认族：拉后端设置(state.db)，这台浏览器没有本地选择时才跟安装级的走；
    改族时两边都写（本地 localStorage + 安装级），见 setThemeId。模式不写安装级。 */
let serverAdopted = false;
function adoptServerTheme(): void {
  if (serverAdopted || typeof window === "undefined") return;
  serverAdopted = true;
  backend
    .settings()
    .then((s) => {
      const v = s?.[THEME_STORAGE_KEY];
      // 走 migrateThemeId：旧后端里可能存着 "dark" / "light"，分别落墨夜 / 宣纸，不再错进默认族
      if (typeof v === "string" && storageGet(THEME_STORAGE_KEY) === null) {
        currentId = migrateThemeId(v);
        applyThemeClasses(currentId, getScheme());
        for (const fn of listeners) fn();
      }
    })
    .catch(() => { /* 后端没起：用这台浏览器的本地选择 */ });
}

/** 唯一改族的入口：认不出的值回默认；写本机存储、挂类名、通知订阅者。
    换族不翻模式：已存的 vr-scheme 保留；没存过取新族的默认模式。 */
export function setThemeId(id: string): void {
  const next = themeById(id).id;
  if (next === getFamilyId()) return;
  currentId = next;
  storageSet(THEME_STORAGE_KEY, next);
  if (storageGet(SCHEME_STORAGE_KEY) === null) rememberedScheme = null;
  applyThemeClasses(next, getScheme());
  void backend.settingPut(THEME_STORAGE_KEY, next).catch(() => { /* 安装级写失败不影响本浏览器生效 */ });
  for (const fn of listeners) fn();
}

/** 唯一翻模式的入口（族内切换）：只写本机 localStorage，不动安装级 —— 模式是这台浏览器的偏好 */
export function setScheme(scheme: Scheme): void {
  const next = scheme === "light" || scheme === "dark" ? scheme : getScheme();
  if (next === getScheme()) return;
  rememberedScheme = next;
  storageSet(SCHEME_STORAGE_KEY, next);
  applyThemeClasses(getFamilyId(), next);
  for (const fn of listeners) fn();
}

/** 当前族 id（测试与调试用；渲染请走 useTheme） */
export function currentThemeId(): string {
  return getFamilyId();
}

/** 当前模式（测试与调试用；渲染请走 useTheme） */
export function currentScheme(): Scheme {
  return getScheme();
}

export function useTheme(): { theme: ThemeDef; scheme: Scheme; dark: boolean; setTheme: (id: string) => void; setScheme: (s: Scheme) => void; toggle: () => void } {
  // 服务端快照与客户端快照同一个函数：Node 里渲染（界面测试）拿不到存储，自然回默认族 + 族默认模式
  const id = useSyncExternalStore(subscribeTheme, getFamilyId, getFamilyId);
  const scheme = useSyncExternalStore(subscribeTheme, getScheme, getScheme);
  // 首屏 / 刷新后：把记住的族 + 模式挂到 <html>（SSR 不跑 effect，也不挡渲染）
  useEffect(() => { applyThemeClasses(id, scheme); adoptServerTheme(); }, [id, scheme]);
  const theme = themeById(id);
  return {
    theme,
    scheme,
    dark: scheme === "dark",
    setTheme: setThemeId,
    setScheme,
    toggle: () => setScheme(scheme === "dark" ? "light" : "dark"),
  };
}