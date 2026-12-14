import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigation } from "react-router-dom";
import {
  Activity, Bell, BookOpenCheck, Flame, Gavel, Zap, CalendarDays, CandlestickChart, ChevronsLeft, ChevronsRight, Eye, EyeOff, FileText, FlaskConical, Home, LayoutGrid, Library, ListFilter, ListChecks, Menu, X, Moon, NotebookPen, Radar, Settings, Star, Sun, Swords, Thermometer, Wallet,
  Atom, BatteryCharging, BatteryFull, Bot, BrainCircuit, Cable, Car, CircuitBoard, Cpu, Database, Dna, Glasses, MemoryStick, Microchip, Pickaxe, Pill, Plane, Rocket, Shield, UtilityPole, Users, LogOut,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PhoenixTreeLogo } from "@/components/ui/PhoenixTreeLogo";
import { AiPageProvider } from "../../../../core/ai/pageContext";
import { FinanceAiDock } from "@/components/ui/FinanceAiDock";
import { ConfirmHost } from "@/components/ui/ConfirmDialog";
import { useTheme } from "@/hooks/useTheme";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { storageGet, storageSet } from "@/lib/storage";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { aiConnectionLabel, aiDotClass } from "@/lib/aiConnection";
import { useNotifyUnread } from "@/hooks/useNotifyUnread";
import { NAV_SECTIONS, isGroup, navPageOf, navTitle, sectionHome, withSectors, type NavIcon, type NavSection } from "@/lib/nav";
import sectorsData from "@/data/sectors.json";
import { backend, type BrandingConfig, type AccessMe } from "@/lib/backend";
import { BRAND_MARK, PRODUCT_TAGLINE } from "@/lib/brand";
import { toast } from "sonner";

const ICONS: Record<NavIcon, LucideIcon> = {
  Home, Swords, Activity, Flame, Zap, Gavel, Radar, Thermometer, LayoutGrid, CandlestickChart, FlaskConical, ListFilter, ListChecks, Star, Wallet, CalendarDays, Bell, Library, FileText, NotebookPen, Settings, BookOpenCheck, Users,
  Bot, Cpu, MemoryStick, Cable, CircuitBoard, Microchip, BatteryFull, Plane, Car, Pill,
  UtilityPole, Shield, Atom, Rocket, Dna, Pickaxe, BrainCircuit, Glasses, BatteryCharging, Database,
};

/** 一级栏目的展开按钮：实心三角，收起时朝下（点开往下展开），展开后朝上（点它收回）。Simon 10-09：不要往右的箭头。 */
const Caret = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 10 10" aria-hidden="true" className={cn("h-2.5 w-2.5 transition-transform", open && "rotate-180")}>
    <path d="M1.5 3.25h7L5 7.5z" fill="currentColor" />
  </svg>
);

// 一级栏目的展开状态，按栏目名各存一个键。
// 🔴 键名带版本号（v3 = 2026-10 合并成两级之后）：旧版三个组（资讯雷达 / 产业信号 / 板块中心）的记忆不再适用。
//    没存过 = 跟着当前页走：当前页在这组里就展开，否则收起 —— 一打开先看到一层干净的总览。
const groupKey = (label: string) => `vr-nav3-${label}`;
const hasInbox = (s: NavSection) => s.pages.some((p) => p.to === "/inbox");
// 产业研究的二级接上各板块（名单和图标就是产业研究页读的那份）
const SECTIONS = withSectors(NAV_SECTIONS, sectorsData.sectors);
const MAIN_SECTIONS = SECTIONS.filter((s) => !s.pinned);

export function Layout() {
  const [signingOut, setSigningOut] = useState(false);
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try { await backend.logout(); window.dispatchEvent(new Event("vra:logout")); window.location.replace("/"); }
    catch (e) { toast.error(e instanceof Error ? e.message : "退出失败，请重试"); setSigningOut(false); }
  };
  const [me, setMe] = useState<AccessMe | null>(null);
  useEffect(() => { let live = true; backend.accessMe().then((identity) => { if (live) setMe(identity); }).catch(() => { if (live) setMe(null); }); return () => { live = false; }; }, []);
  const PINNED_SECTIONS = SECTIONS.filter((s) => s.pinned && (!s.adminOnly || me?.role === "admin"));
  const { pathname } = useLocation();
  const navigation = useNavigation();
  const aiRuntime = useAiRuntime();
  const { theme, dark, toggle } = useTheme();
  const privacy = usePrivacyMode();
  const navRef = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobileNav = () => {
    setMobileOpen(false);
    // The opener is inert until React commits the closed state.
    requestAnimationFrame(() => menuRef.current?.focus());
  };
  const [collapsed, setCollapsed] = useState(() => storageGet("vr-sidebar") === "collapsed");
  /** 品牌配置(后端 branding.json):字标、强调词、标语、logo;拉不到就用 brand.ts 的默认值 */
  const [branding, setBranding] = useState<BrandingConfig | null>(null);
  /** 用户点过的展开 / 收起（没点过的组跟着当前页走） */
  const [openGroups, setOpenGroups] = useState<Record<string, boolean | undefined>>(() =>
    Object.fromEntries(SECTIONS.filter(isGroup).map((s) => {
      const v = storageGet(groupKey(s.label));
      return [s.label, v === "open" ? true : v === "closed" ? false : undefined];
    })));
  const here = navPageOf(pathname, SECTIONS);
  const isOpen = (s: NavSection) => openGroups[s.label] ?? here?.section === s;
  const toggleGroup = (s: NavSection) => {
    setOpenGroups((prev) => {
      const next = !(prev[s.label] ?? here?.section === s);
      storageSet(groupKey(s.label), next ? "open" : "closed");
      return { ...prev, [s.label]: next };
    });
  };
  /** 弹开一个组而不跳页：行点击的「开」半边（已在组里时）、三角收起后的回弹都用它。
      「关」半边走 toggleGroup。2026-12-12 Simon：一级行点击 = 二级开和关，不再只有三角能收 */
  const openGroup = (s: NavSection) => {
    setOpenGroups((prev) => (prev[s.label] === true ? prev : { ...prev, [s.label]: true }));
    storageSet(groupKey(s.label), "open");
  };
  // 当前页所在的模块保持打开（2026-12-12 Simon：打开到某页、它挂在侧栏某个模块下，菜单模块也得是展开的）：
  // 进入一个组（含刷新后首屏）就把「手动关过」的它带回打开；在组里手动关掉仍算数（这里只在换页 / 重载时纠正），
  // 别的组的手动开合不动。单页栏目（首页、交易日志、系统配置）没有二级，跳过。
  const hereLabel = here?.section.label;
  useEffect(() => {
    if (!hereLabel) return;
    const sec = SECTIONS.find((x) => x.label === hereLabel);
    if (!sec || !isGroup(sec)) return;
    setOpenGroups((prev) => {
      if (prev[hereLabel] !== false) return prev;
      storageSet(groupKey(hereLabel), "open");
      return { ...prev, [hereLabel]: true };
    });
  }, [hereLabel, pathname]);
  /** 侧栏收成图标时，点一级图标在旁边弹出它的二级栏目 */
  const [flyout, setFlyout] = useState<{ label: string; top: number } | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutOpener = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    storageSet("vr-sidebar", collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  // 品牌配置:挂载时拉一次,系统配置页保存后(vr-branding-changed 广播)再拉一次。
  // 后端没起或请求失败就保持 brand.ts 默认值 —— 品牌坏不了整个侧栏。
  useEffect(() => {
    let alive = true;
    const load = () => {
      backend.branding().then((b) => { if (alive) setBranding(b); }).catch(() => { /* 保持默认字标 */ });
    };
    load();
    window.addEventListener("vr-branding-changed", load);
    return () => { alive = false; window.removeEventListener("vr-branding-changed", load); };
  }, []);
  const brandName = branding?.name?.trim() || BRAND_MARK.join("");
  const brandAccent = branding?.accent?.trim() || "";
  const brandTagline = branding?.tagline?.trim() || PRODUCT_TAGLINE;
  // 浏览器标签页标题跟着品牌字标走:main.tsx 先写默认名(首帧不留空标题),
  // 拉到 branding.json 或系统配置页保存后(vr-branding-changed 广播)改写成配置的名字。
  useEffect(() => {
    document.title = brandName;
  }, [brandName]);

  // 品牌区、「系统配置」和底部链接固定，导航本身会滚动。窗口偏矮、二级栏目又展开时，
  // 当前页可能刚好落在可视区外 —— 路由变化后把当前项拉回视野。
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    const n = nav.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    const breathingRoom = 8;
    if (a.top < n.top + breathingRoom) nav.scrollTop -= n.top + breathingRoom - a.top;
    if (a.bottom > n.bottom - breathingRoom) nav.scrollTop += a.bottom - (n.bottom - breathingRoom);
  }, [pathname, collapsed]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const update = () => {
      setMobile(query.matches);
      setMobileOpen(false);
      if (query.matches && sidebarRef.current?.contains(document.activeElement)) {
        requestAnimationFrame(() => menuRef.current?.focus());
      }
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => { setMobileOpen(false); setFlyout(null); }, [pathname]);
  // 弹出的二级栏目：打开时焦点进第一项；Escape 关掉并把焦点还给图标；点别处关掉
  useEffect(() => {
    if (!flyout) return;
    flyoutRef.current?.querySelector<HTMLElement>("a")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setFlyout(null); flyoutOpener.current?.focus(); }
    };
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!flyoutRef.current?.contains(t) && !flyoutOpener.current?.contains(t)) setFlyout(null);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [flyout]);
  useEffect(() => {
    if (!mobileOpen || !mobile) return;
    sidebarRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeMobileNav(); }
      if (event.key !== "Tab") return;
      const items = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("a,button:not(:disabled)") ?? [])];
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [mobile, mobileOpen]);
  const compact = collapsed && !mobile;
  useEffect(() => { if (!compact) setFlyout(null); }, [compact]);
  const unread = useNotifyUnread();
  const currentTitle = navTitle(pathname, SECTIONS);

  /** 选中一个目的页：关掉弹出的二级；手机上关抽屉并把焦点交给正文。展开 / 收起组不走这里，抽屉不关。 */
  const picked = () => {
    setFlyout(null);
    if (mobile) { setMobileOpen(false); requestAnimationFrame(() => mainRef.current?.focus()); }
  };
  // 未读角标：「提醒」二级和它所在的「我的股票」一级都显示同一个数（组收起时也看得到）
  const unreadPill = (id: string) => unread > 0 && (
    <span id={id} className={compact ? "sr-only" : "ml-auto rounded-full bg-primary/15 px-1.5 text-[10px] font-medium leading-4 text-primary tabular-nums"}>
      {compact ? `${unread} 条未读` : <>{unread > 99 ? "99+" : unread}<span className="sr-only"> 条未读</span></>}
    </span>
  );
  const unreadDot = unread > 0 && compact && <span aria-hidden="true" className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-primary" />;
  // 一级栏目 14px、二级页面 13px(text-xs 的 12px 在小屏密度下偏小);层级差保持一档
  const linkBase = "workspace-nav-link flex min-w-0 items-center text-sm transition-colors";
  const idle = "text-muted-foreground hover:bg-muted/50 hover:text-foreground";

  const pageLinks = (s: NavSection, inFlyout: boolean) => s.pages.map(({ to, icon, label }) => {
    const PIcon = ICONS[icon];
    const inbox = to === "/inbox";
    return <Link key={to} to={to} aria-label={label} aria-current={here?.page.to === to ? "page" : undefined}
      aria-describedby={inbox && unread > 0 ? (inFlyout ? "nav-inbox-unread-flyout" : "nav-inbox-unread") : undefined}
      onClick={picked}
      className={cn("workspace-nav-link flex min-h-7 items-center gap-2 px-2 py-1 text-[13px]", here?.page.to === to ? "font-medium" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground")}>
      <PIcon className="h-3.5 w-3.5 shrink-0" /><span>{label}</span>
      {inbox && unread > 0 && <span id={inFlyout ? "nav-inbox-unread-flyout" : "nav-inbox-unread"}
        className="ml-auto rounded-full bg-primary/15 px-1.5 text-[10px] font-medium leading-4 text-primary tabular-nums">
        {unread > 99 ? "99+" : unread}<span className="sr-only"> 条未读</span>
      </span>}
    </Link>;
  });

  const renderSection = (s: NavSection) => {
    const Icon = ICONS[s.icon];
    const inSection = here?.section === s;
    if (!isGroup(s)) {
      const { to } = s.pages[0]!;
      return <Link key={s.label} to={to} aria-label={s.label} aria-current={inSection ? "page" : undefined} title={compact ? s.label : undefined}
        onClick={picked}
        className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : idle)}>
        <span className="relative shrink-0"><Icon className="h-4 w-4" /></span>{!compact && <span>{s.label}</span>}
      </Link>;
    }
    const inbox = hasInbox(s);
    const describedBy = inbox && unread > 0 ? "nav-section-unread" : undefined;
    if (compact) {
      return <button key={s.label} type="button" aria-label={`${s.label}（打开二级栏目）`} title={s.label}
        aria-haspopup="true" aria-expanded={flyout?.label === s.label} aria-describedby={describedBy}
        data-section-active={inSection ? "closed" : undefined}
        onClick={(e) => {
          if (flyout?.label === s.label) { setFlyout(null); return; }
          flyoutOpener.current = e.currentTarget;
          setFlyout({ label: s.label, top: e.currentTarget.getBoundingClientRect().top });
        }}
        className={cn(linkBase, "w-full justify-center p-2", inSection ? "font-medium" : idle)}>
        <span className="relative shrink-0"><Icon className="h-4 w-4" />{inbox && unreadDot}</span>
        {inbox && unreadPill("nav-section-unread")}
      </button>;
    }
    const open = isOpen(s);
    // 一行一个 hover 单元：整行（文字 + 三角）同一档 hover 底色，不闪半行；选中时选中底优先，不再加
    const rowHover = inSection ? "" : "group-hover:bg-muted/50 group-hover:text-foreground";
    return <div key={s.label}>
      <div className="group flex items-center">
        {/* 一级行 = 二级的开关（Simon 2026-12-12）：开着点就收起、留在当前页；关着点就弹开，
            还没进这组才跟 Link 去总览页，已在组里只弹开不拽回去；三角是独立开关，不跳页 */}
        <Link to={sectionHome(s)} aria-label={s.label} aria-describedby={describedBy}
          onClick={(e) => {
            if (isOpen(s)) { e.preventDefault(); toggleGroup(s); return; }
            openGroup(s);
            if (here?.section === s) e.preventDefault();
            else picked();
          }}
          aria-current={s.overview && here?.page.to === s.overview.to ? "page" : undefined}
          data-section-active={inSection ? (open ? "open" : "closed") : undefined}
          className={cn(linkBase, "flex-1 gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : cn(idle, rowHover))}>
          <span className="relative shrink-0"><Icon className="h-4 w-4" /></span><span>{s.label}</span>
          {inbox && unreadPill("nav-section-unread")}
        </Link>
        <button type="button" aria-label={`${open ? "收起" : "展开"}${s.label}的二级栏目`} aria-expanded={open} onClick={() => toggleGroup(s)}
          className={cn("rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground", rowHover)}>
          <Caret open={open} />
        </button>
      </div>
      {open && <div className="mb-2 mt-1 space-y-0.5 ml-[18px] border-l border-border/70 pl-2">{pageLinks(s, false)}</div>}
    </div>;
  };
  const flyoutSection = flyout ? SECTIONS.find((s) => s.label === flyout.label) ?? null : null;

  return (
    <AiPageProvider>
      <a className="workspace-skip" href="#workspace-main" onClick={e => {
        e.preventDefault(); setMobileOpen(false);
        requestAnimationFrame(() => mainRef.current?.focus());
      }}>跳到内容</a>
      <div className="flex h-dvh overflow-hidden">
        {mobile && mobileOpen && <button className="fixed inset-0 z-40 bg-black/60" tabIndex={-1}
          aria-label="关闭导航遮罩" onClick={closeMobileNav} />}
        <aside ref={sidebarRef} aria-label="产品侧栏" className={cn(
          "workspace-sidebar z-50 flex shrink-0 flex-col",
          mobile ? (mobileOpen ? "fixed inset-y-0 left-0 w-[216px]" : "hidden") : compact ? "w-14" : "w-[216px]",
        )}>
          {/* 侧栏头与顶栏同高(h-12 = 48px):logo 行 28 + 标语行 4+16 正好填满,没标语就居中 ——
              2026-12-12 Simon:顶部高度要一致,两条边线对齐 */}
          <div className={cn("flex h-12 shrink-0 flex-col justify-center border-b border-border", compact ? "px-1.5" : "px-4")}>
            <div className="flex items-center justify-between">
              <Link to="/" aria-label={`${brandName} 首页`} className="flex items-center gap-2.5">
                {branding?.logo
                  ? <img src={branding.logo} alt="" className="h-7 w-7 shrink-0 rounded object-contain" />
                  : <PhoenixTreeLogo className="h-7 w-5 shrink-0 text-primary" />}
                {!compact && (
                  <span className="workspace-brand text-base font-semibold tracking-tight">
                    {brandAccent && brandName.includes(brandAccent)
                      ? <>{brandName.slice(0, brandName.indexOf(brandAccent))}<span className="text-primary">{brandAccent}</span>{brandName.slice(brandName.indexOf(brandAccent) + brandAccent.length)}</>
                      : brandName}
                  </span>
                )}
              </Link>
              {mobile && <button aria-label="关闭导航" className="p-1" onClick={closeMobileNav}><X className="h-4 w-4" /></button>}
            </div>
            {!compact && brandTagline && <div className="mt-1">
              <p className="text-[11px] leading-4 text-muted-foreground">{brandTagline}</p>
            </div>}
          </div>
          <nav ref={navRef} aria-label="原产品板块导航" className={cn("min-h-0 flex-1 space-y-1 overflow-auto py-2", compact ? "px-1.5" : "px-2")}>
            {MAIN_SECTIONS.map(renderSection)}
          </nav>
          {/* 系统配置固定在导航下面，不随导航滚动 */}
          <div className={cn("border-t border-border py-1.5", compact ? "px-1.5" : "px-2")}>{PINNED_SECTIONS.map(renderSection)}</div>
          {flyoutSection && compact && (
            <div ref={flyoutRef} role="group" aria-label={`${flyoutSection.label}的二级栏目`}
              style={{ top: Math.max(8, Math.min(flyout!.top, window.innerHeight - 48 * flyoutSection.pages.length - 56)) }}
              className="glass fixed left-[60px] z-50 max-h-[calc(100dvh-16px)] w-44 space-y-1 overflow-y-auto p-2 shadow-lg">
              {flyoutSection.overview
                ? <Link to={flyoutSection.overview.to} onClick={picked} aria-current={here?.page.to === flyoutSection.overview.to ? "page" : undefined}
                    className="block rounded px-2 pb-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">{flyoutSection.label}</Link>
                : <p className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{flyoutSection.label}</p>}
              {pageLinks(flyoutSection, true)}
            </div>
          )}
          {/* 左下角:AI 接入状态(点进系统配置)+ 折叠按钮;收起时状态只留一个点 */}
          <div className={cn("border-t border-border", compact ? "p-1.5" : "px-3 py-2")}>
            <div className={cn("flex items-center text-muted-foreground", compact ? "flex-col gap-2" : "justify-between gap-2")}>
              <Link to="/settings" data-testid="ai-runtime-badge" data-ai-identity
                title={`${aiConnectionLabel(aiRuntime)} · 查看或更改已保存的 AI 接入`} aria-label={aiConnectionLabel(aiRuntime)}
                className={cn("flex min-w-0 items-center gap-1.5 text-[11px] leading-5 text-muted-foreground hover:text-primary",
                  compact && "justify-center rounded p-1.5 hover:bg-muted/50")}>
                {/* 状态点走语义色:绿=接上且可用、红=配置坏了 / 存储被拒、灰=没接过(aiDotClass) */}
                <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", aiDotClass(aiRuntime))} />
                {!compact && <span className="truncate">{aiConnectionLabel(aiRuntime)}</span>}
              </Link>
              {!mobile && <button onClick={() => setCollapsed(!collapsed)} aria-label={compact ? "展开侧栏" : "收起侧栏"} title={compact ? "展开侧栏" : "收起侧栏"}
                className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground">
                {compact ? <ChevronsRight className="h-3.5 w-3.5" /> : <ChevronsLeft className="h-3.5 w-3.5" />}
              </button>}
            </div>
          </div>
        </aside>
        <div inert={mobile && mobileOpen} className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="workspace-topbar flex h-12 shrink-0 items-center justify-between gap-3 px-4 md:px-5">
            <div className="flex min-w-0 items-center gap-2 text-[13px]">
              <button ref={menuRef} aria-label="打开导航" onClick={() => setMobileOpen(true)} className="rounded-lg p-1.5 hover:bg-muted md:hidden"><Menu className="h-4 w-4" /></button>
              <span className="hidden text-muted-foreground sm:inline">工作空间 /</span><strong className="truncate font-semibold">{currentTitle}</strong>
            </div>
            <div className="flex items-center gap-1.5" style={{ marginRight: "var(--ai-trigger-space, 0px)" }}>
              {me && me.spaceId !== "owner" && <button type="button" onClick={() => void signOut()} disabled={signingOut} aria-label="退出登录" title={`退出 ${me.actor} 的登录`} className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"><LogOut className="h-4 w-4" /><span className="hidden sm:inline">{signingOut ? "正在退出…" : "退出登录"}</span></button>}
              <button onClick={privacy.toggle} aria-pressed={privacy.on}
                aria-label={privacy.on ? "关闭隐私模式" : "打开隐私模式"}
                title={privacy.on
                  ? "隐私模式已打开：金额、股数显示成 ••••。点一下恢复显示"
                  : "隐私模式：录屏、截图前打开，金额和股数显示成 ••••，百分比照常。只遮屏幕显示，不影响计算和发给 AI 的内容；对话按措辞识别，个别说法可能遮不到"}
                className={cn("rounded p-1.5 hover:bg-muted", privacy.on ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
                {privacy.on ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
              <button onClick={toggle} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={dark ? "切换为明亮模式" : "切换为黑暗模式"} aria-pressed={dark}
                title={`风格：${theme.label} · 点一下在族内切换明亮 / 黑暗（风格族在系统配置里选）`}>
                {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </header>
          <main ref={mainRef} id="workspace-main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
            <div className="workspace-content" aria-busy={navigation.state !== "idle"}>
              {navigation.state !== "idle" && <p role="status" className="mb-3 text-sm text-muted-foreground">正在打开页面…</p>}
              <Outlet />
            </div>
          </main>
        </div>
        <div inert={mobile && mobileOpen}>{pathname !== "/" && pathname !== "/watch/ai-research" && <FinanceAiDock />}</div>
        <ConfirmHost />
      </div>
    </AiPageProvider>
  );
}
