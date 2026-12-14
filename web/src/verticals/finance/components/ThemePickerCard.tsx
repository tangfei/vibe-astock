import { GlassCard } from "@/components/ui/GlassCard";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { DEFAULT_THEME_ID, THEMES } from "@/lib/themes";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";

/**
 * 风格族 + 模式选择器:一族 = 明亮 + 黑暗两套完整 token,点一下立即生效,不用保存。
 *
 * 族写这台浏览器的 localStorage;`installLevel=true`(管理员)还写后端安装级默认,换浏览器打开会跟上;
 * member 的安装级写会被后端拒(403,静默吞掉),也就是族只记在这台浏览器里 —— 文案按 installLevel 调整。
 * 模式(明亮 / 黑暗)只记在这台浏览器里。顶栏的日 / 月按钮与这里共用同一份 useTheme 状态,不会各说各话。
 */
export function ThemePicker({ installLevel = true }: { installLevel?: boolean }) {
  const { theme, scheme, setTheme, setScheme } = useTheme();
  return (
    <div>
      <p className="mb-0.5 text-xs font-medium">风格与模式</p>
      <p className="mb-2 text-[11px] leading-relaxed text-muted-foreground">
        一族 = 明亮 + 黑暗两套配色，点一下立即生效，图表和图表里的字也跟着换。
        {installLevel
          ? "族记在这台浏览器里，也写进后端的安装级默认（换浏览器打开会跟上）；明亮 / 黑暗只记在这台浏览器里。"
          : "族和明亮 / 黑暗都只记在这台浏览器里；换一台浏览器打开，会跟上管理员定的安装级默认。"}
      </p>
      <div role="radiogroup" aria-label="风格族" className="grid gap-2 sm:grid-cols-2">
        {THEMES.map((t) => {
          const active = theme.id === t.id;
          return (
            <button key={t.id} type="button" role="radio" aria-checked={active} onClick={() => setTheme(t.id)}
              className={cn("flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors",
                active ? "border-primary bg-primary/10" : "border-border/60 hover:bg-muted/50")}>
              {/* 双签：明暗各三格（页面底 / 面板 / 主色），两个轴各自可见 */}
              <span className="flex shrink-0 flex-col gap-1" aria-hidden="true">
                <span className="flex items-center gap-1">
                  <span className="w-3 text-[9px] leading-none text-muted-foreground">明</span>
                  <span className="flex overflow-hidden rounded border border-border/60">
                    <span className="h-4 w-3" style={{ background: t.swatch.light.bg }} />
                    <span className="h-4 w-3" style={{ background: t.swatch.light.card }} />
                    <span className="h-4 w-3" style={{ background: t.swatch.light.accent }} />
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-3 text-[9px] leading-none text-muted-foreground">暗</span>
                  <span className="flex overflow-hidden rounded border border-border/60">
                    <span className="h-4 w-3" style={{ background: t.swatch.dark.bg }} />
                    <span className="h-4 w-3" style={{ background: t.swatch.dark.card }} />
                    <span className="h-4 w-3" style={{ background: t.swatch.dark.accent }} />
                  </span>
                </span>
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-medium">{t.label}
                  {t.id === DEFAULT_THEME_ID && (
                    <span className="ml-1.5 font-normal text-muted-foreground">默认 · {t.defaultScheme === "dark" ? "黑暗" : "明亮"}</span>
                  )}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">{t.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="text-[11px] text-muted-foreground">模式</span>
        <SegmentedToggle value={scheme} label="明亮 / 黑暗模式"
          options={[{ key: "light", label: "明亮" }, { key: "dark", label: "黑暗" }]}
          onChange={setScheme} />
      </div>
    </div>
  );
}

/** 普通用户的「外观」分页:只有风格族与模式,不带品牌表单(那是管理员的安装级配置) */
export function ThemePickerCard({ installLevel = false }: { installLevel?: boolean }) {
  return (
    <GlassCard className="mb-4">
      <ThemePicker installLevel={installLevel} />
    </GlassCard>
  );
}