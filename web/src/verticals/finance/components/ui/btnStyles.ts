/**
 * 共享按钮样式常量。产品没有共享的 <Button> 组件 —— 各页自己拼按钮,样式统一收在这里。
 * 🔴 2026-12 的可点击元素排查:33 个文件约 40 处「该是按钮却渲染成纯文字 / 裸图标」,
 *    收敛到这五个常量;改观感改这里,别再往各文件里抄新的类串。
 * 取值与 journal/bits.tsx 原 BTN_GHOST、各页本地 BTN 常量一致(bits.tsx 的 BTN_GHOST 从这里转发)。
 */

/** 描边幽灵按钮:PageHeader / Panel 的 actions 槽、行内动作、取消类的默认样式 */
export const BTN_GHOST = "inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-[12px] text-muted-foreground hover:text-foreground disabled:opacity-50";

/** 危险动作的幽灵按钮:悬停时描边与文字变红(清空、删除确认旁) */
export const BTN_GHOST_DANGER = "inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-[12px] text-muted-foreground hover:border-destructive/40 hover:text-destructive disabled:opacity-50";

/** 纯图标按钮(关闭、折叠、刷新):悬停出底色;没有可见文字时要配 aria-label */
export const ICON_BTN = "rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground";

/** 纯图标的危险按钮(删除 / 垃圾桶):悬停出底色、图标变红 */
export const ICON_BTN_DESTRUCTIVE = "rounded-lg p-1.5 text-muted-foreground/60 hover:bg-muted hover:text-destructive";

/** 段头小按钮(刷新 / 全屏 / 重试):11px 描边幽灵,和资金流各段的 RefreshButton 同一形状;有可见文字,不再配 aria-label */
export const BTN_MINI = "inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50";