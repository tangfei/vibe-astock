import { useEffect, useSyncExternalStore } from "react";

import { backend } from "@/lib/backend";
import { storageGet, storageSet } from "@/lib/storage";
import {
  DARK_DEFAULT_ID, LIGHT_DEFAULT_ID, THEME_STORAGE_KEY, THEMES,
  migrateThemeId, themeById, type ThemeDef,
} from "@/lib/themes";

// 模块级小仓库：顶栏的深浅切换按钮和系统配置里的主题选择器是两个入口，
// 共享同一份「当前主题」和同一组监听者，两边显示不会各说各话。
let currentId: string | null = null;
const listeners = new Set<() => void>();

function getThemeId(): string {
  if (currentId === null) {
    currentId = migrateThemeId(typeof window === "undefined" ? null : storageGet(THEME_STORAGE_KEY));
  }
  return currentId;
}

/** 订阅主题变化（顶栏按钮、设置页选择器、界面测试都用它；返回取消订阅） */
export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 把主题挂到 <html>：深浅类（dark / light）+ 主题类（theme-<id>）。
    图表调色板（usePalette）盯着类名变化重算，所以必须走类名，不能只改 data 属性。 */
function applyThemeClasses(id: string): void {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  const kind = themeById(id).kind;
  el.classList.toggle("dark", kind === "dark");
  el.classList.toggle("light", kind === "light");
  for (const t of THEMES) el.classList.toggle(`theme-${t.id}`, t.id === id);
}

/** 安装级默认主题:拉后端设置(state.db),这台浏览器没有本地选择时才跟安装级的走;
    改主题时两边都写(本地 localStorage + 安装级),见 setThemeId。 */
let serverAdopted = false;
function adoptServerTheme(): void {
  if (serverAdopted || typeof window === "undefined") return;
  serverAdopted = true;
  backend
    .settings()
    .then((s) => {
      const v = s?.[THEME_STORAGE_KEY];
      if (typeof v === "string" && storageGet(THEME_STORAGE_KEY) === null) {
        currentId = themeById(v).id;
        applyThemeClasses(currentId);
        for (const fn of listeners) fn();
      }
    })
    .catch(() => { /* 后端没起:用这台浏览器的本地选择 */ });
}

/** 唯一改主题的入口：认不出的值回默认；写本机存储、挂类名、通知订阅者 */
export function setThemeId(id: string): void {
  const next = themeById(id).id;
  if (next === getThemeId()) return;
  currentId = next;
  storageSet(THEME_STORAGE_KEY, next);
  applyThemeClasses(next);
  void backend.settingPut(THEME_STORAGE_KEY, next).catch(() => { /* 安装级写失败不影响本浏览器生效 */ });
  for (const fn of listeners) fn();
}

/** 当前主题 id（测试与调试用；渲染请走 useTheme） */
export function currentThemeId(): string {
  return getThemeId();
}

export function useTheme(): { theme: ThemeDef; dark: boolean; setTheme: (id: string) => void; toggle: () => void } {
  // 服务端快照与客户端快照同一个函数：Node 里渲染（界面测试）拿不到 window，自然回默认主题
  const id = useSyncExternalStore(subscribeTheme, getThemeId, getThemeId);
  // 首屏 / 刷新后：把记住的主题挂到 <html>（SSR 不跑 effect，也不挡渲染）
  useEffect(() => { applyThemeClasses(getThemeId()); adoptServerTheme(); }, [id]);
  const theme = themeById(id);
  return {
    theme,
    dark: theme.kind === "dark",
    setTheme: setThemeId,
    toggle: () => setThemeId(theme.kind === "dark" ? LIGHT_DEFAULT_ID : DARK_DEFAULT_ID),
  };
}