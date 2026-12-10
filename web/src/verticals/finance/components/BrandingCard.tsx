import { ImagePlus, RotateCcw, Save, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { backend, type BrandingConfig } from "@/lib/backend";
import { BRAND_MARK, PRODUCT_TAGLINE } from "@/lib/brand";
import { DEFAULT_THEME_ID, THEMES } from "@/lib/themes";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";

/** 和后端 branding.ts 同口径:png / jpeg / svg+xml,解码前按 base64 估上限 */
const LOGO_MAX = 256 * 1024;
const DEFAULTS: BrandingConfig = { name: `${BRAND_MARK[0]}${BRAND_MARK[1]}`, accent: BRAND_MARK[1], tagline: PRODUCT_TAGLINE, logo: null };

/**
 * 系统配置里的「品牌与外观」:字标名称、强调词、标语、logo。
 * 存后端数据目录的 branding.json(本机);保存后广播事件,侧栏字标立即跟着换。
 * 首屏用默认值渲染(后端没起也不挡页面),useEffect 里再拉真实配置覆盖。
 */
export function BrandingCard() {
  const [name, setName] = useState(DEFAULTS.name);
  const [accent, setAccent] = useState(DEFAULTS.accent);
  const [tagline, setTagline] = useState(DEFAULTS.tagline);
  const [logo, setLogo] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 风格族与模式不走「保存」：点一下立即生效。族记在这台浏览器的 localStorage 里、也写进
  // 后端的安装级默认（换浏览器打开会跟上）；模式只记在这台浏览器里
  const { theme, scheme, setTheme, setScheme } = useTheme();

  useEffect(() => {
    backend.branding().then((b) => { setName(b.name); setAccent(b.accent); setTagline(b.tagline); setLogo(b.logo); }).catch(() => {});
  }, []);

  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(file.type)) { setMsg("Logo 只收 png / jpeg / svg+xml。"); return; }
    if (file.size > LOGO_MAX) { setMsg(`Logo 太大:不超过 ${Math.floor(LOGO_MAX / 1024)} KB。`); return; }
    const reader = new FileReader();
    reader.onload = () => setLogo(String(reader.result));
    reader.onerror = () => setMsg("读文件失败,换一个试试。");
    reader.readAsDataURL(file);
  };

  const save = async (reset = false) => {
    setBusy(true); setMsg("");
    try {
      const next = await backend.brandingSave(reset ? { reset: true } : { name, accent, tagline, logo });
      setName(next.name); setAccent(next.accent); setTagline(next.tagline); setLogo(next.logo);
      window.dispatchEvent(new Event("vr-branding-changed"));
      setMsg(reset ? "已恢复默认。" : "已保存,侧栏字标和 logo 立即生效。");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const INPUT = "w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-sm";
  return (
    <GlassCard className="mb-4">
      <h3 className="mb-1 font-semibold">品牌与外观</h3>
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        侧栏左上角的字标、强调词、标语小字和 logo,存在本机数据目录的 <span className="font-mono">branding.json</span>;保存后所有页面立即生效。
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-xs text-muted-foreground">
          字标名称
          <input className={INPUT} value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder="侧栏左上角显示的名字" />
        </label>
        <label className="block text-xs text-muted-foreground">
          强调词(名称里涂主题色的一段,留空 = 单色)
          <input className={INPUT} value={accent} maxLength={24} onChange={(e) => setAccent(e.target.value)} placeholder="例如名称的后两个字" />
        </label>
        <label className="block text-xs text-muted-foreground md:col-span-2">
          标语小字(字标下面那行)
          <input className={INPUT} value={tagline} maxLength={60} onChange={(e) => setTagline(e.target.value)} placeholder="留空 = 侧栏不显示这行小字" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {logo
          ? <img src={logo} alt="当前 logo 预览" className="h-10 w-10 rounded border border-border object-contain" />
          : <span className="inline-flex h-10 w-10 items-center justify-center rounded border border-dashed border-border text-muted-foreground"><ImagePlus className="h-4 w-4" /></span>}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml" className="hidden" onChange={(e) => pickFile(e.target.files?.[0])} />
        <button type="button" onClick={() => fileRef.current?.click()} className="rounded-lg border border-border/60 px-3 py-1.5 text-xs hover:bg-muted/50">选择 logo(png / jpeg / svg,≤ 256 KB)</button>
        {logo && <button type="button" onClick={() => setLogo(null)} className="inline-flex items-center gap-1 rounded-lg border border-border/60 px-3 py-1.5 text-xs hover:bg-muted/50"><X className="h-3 w-3" />清除</button>}
      </div>
      <div className="mt-4">
        <p className="mb-0.5 text-xs font-medium">风格与模式</p>
        <p className="mb-2 text-[11px] text-muted-foreground">一族 = 明亮 + 黑暗两套配色，点一下立即生效；族记在这台浏览器里，也写进后端的安装级默认（换浏览器打开会跟上），明亮 / 黑暗只记在这台浏览器里。图表和图表里的字也跟着换。</p>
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
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => void save()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary/15 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/25 disabled:opacity-50">
          <Save className="h-3.5 w-3.5" />保存配置
        </button>
        <button type="button" disabled={busy} onClick={() => void save(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/50 disabled:opacity-50">
          <RotateCcw className="h-3.5 w-3.5" />恢复默认
        </button>
        {msg && <p role="status" className="text-xs text-muted-foreground">{msg}</p>}
      </div>
    </GlassCard>
  );
}