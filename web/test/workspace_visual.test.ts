import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NAV_SECTIONS } from "../src/verticals/finance/lib/nav.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
test("侧栏两级：一级栏目固定顺序、二级收进组里、系统配置固定在底部，保留真实 AI 入口", () => {
  const layout = read("verticals/finance/components/layout/Layout.tsx");
  // 2026-10 Simon：左侧栏目太多要合并成两级（方案与 Codex gpt-6-astra 讨论定稿）；
  // 10-09 Simon 重排：先看自己的股票（首页）→ 复盘 → 产业资讯 → 产业研究 → 研究工具（候选池放最后）
  // 10-10 Vibe AStock 偏短线：复盘一组，情绪复盘排第一；首页和复盘之间加盯盘一组
  // 10-10 复盘后面接交易日志（一个页面，页内分页），复完盘对照自己的单子
  // 12-10 策略筛选是候选池的打分延伸，放在研究工具最后（候选池之后）
  // 12-11 量化研究加在研究工具末位（策略筛选之后）：纯市场读数，分页在页内切、不占侧栏
  // 12-12 四度空间（TPO）加在研究工具末位（量化研究之后）：分钟 K 线时间价格分布，范围 / 档位走查询参数、不占侧栏
  assert.deepEqual(NAV_SECTIONS.map((s) => s.label), ["首页", "盯盘", "复盘", "交易日志", "产业资讯", "产业研究", "研究工具", "我的股票", "资料库", "系统配置"]);
  assert.deepEqual(NAV_SECTIONS.map((s) => s.pages.map((p) => p.label)), [
    ["首页"], ["实时动态", "竞价与盘中", "市场云图"], ["情绪复盘", "每日复盘"], ["交易日志"], ["资讯雷达", "产业信号"], [], ["个股深挖", "多空辩论", "回测", "候选池", "策略筛选", "量化研究", "四度空间"],
    ["自选与持仓", "事件日历", "提醒"], ["我的研报", "研究记录", "共享空间"], ["系统配置"],
  ]);
  assert.deepEqual(NAV_SECTIONS.filter((s) => s.pinned).map((s) => s.label), ["系统配置"]);
  assert.match(layout, /\{MAIN_SECTIONS\.map\(renderSection\)\}[\s\S]*?\{PINNED_SECTIONS\.map\(renderSection\)\}/, "系统配置在导航下面单独一块，不随导航滚动");
  // 页面里的小分类（资讯来源、GPU 租金）只在页面里切，不占侧栏 —— 但页面里必须真的能切到
  assert.doesNotMatch(layout, /\/intel\/|\/signals\//);
  // 例外：产业研究的各板块列在侧栏二级里（Simon 10-09），名单读产业研究页同一份数据
  assert.match(layout, /const SECTIONS = withSectors\(NAV_SECTIONS, sectorsData\.sectors\);/);
  assert.match(layout, /navPageOf\(pathname, SECTIONS\)/, "当前页按接上板块后的栏目认，板块页高亮它自己");
  assert.match(layout, /navTitle\(pathname, SECTIONS\)/, "顶栏显示板块名");
  assert.match(layout, /max-h-\[calc\(100dvh-16px\)\][^"]*overflow-y-auto/, "收起侧栏时弹出的二级（产业研究 20 项）超高自己滚动");
  assert.match(layout, /<Link to=\{sectionHome\(s\)\}/, "点「产业研究」进总览页，不在二级里重复列一项");
  assert.match(layout, /flyoutSection\.overview\s*\?\s*<Link to=\{flyoutSection\.overview\.to\}/, "收起侧栏时，弹出层的标题能点回总览");
  for (const icon of ["Bot", "Cpu", "MemoryStick", "CircuitBoard", "Rocket", "Database"]) assert.match(layout, new RegExp(`\\b${icon}\\b`), `板块图标 ${icon} 要接进图标表`);
  // 一级栏目的展开按钮是实心三角：收起朝下、展开朝上，不再是往右的箭头
  assert.match(layout, /<path d="M1\.5 3\.25h7L5 7\.5z" fill="currentColor" \/>/);
  assert.match(layout, /open && "rotate-180"/);
  assert.doesNotMatch(layout, /ChevronDown|ChevronRight|-rotate-90/);
  assert.match(read("verticals/finance/pages/Intel.tsx"), /navigate\(`\/intel\/\$\{key\}`\)/);
  assert.match(read("verticals/finance/pages/Signals.tsx"), /navigate\(`\/signals\/\$\{key\}`\)/);
  assert.match(read("verticals/finance/pages/Sectors.tsx"), /to=\{`\/sectors\/\$\{s\.key\}`\}/);
  // 一级行 = 二级的开关（2026-12-12 Simon：开着点收起、关着点弹开，组外弹开时进总览页、已在组里只弹开不拽回去）；三角同语义不跳页；展开状态按栏目记住，没点过就跟着当前页走
  assert.match(layout, /const isOpen = \(s: NavSection\) => openGroups\[s\.label\] \?\? here\?\.section === s;/);
  assert.match(layout, /const groupKey = \(label: string\) => `vr-nav3-\$\{label\}`;/);
  assert.match(layout, /const openGroup = \(s: NavSection\) => \{/, "弹开而不跳页：openGroup 只管「开」半边，「关」半边走 toggleGroup");
  assert.match(layout, /if \(isOpen\(s\)\) \{ e\.preventDefault\(\); toggleGroup\(s\); return; \}/, "点一级行：开着就收起、留在当前页（不跳页也不关手机抽屉）");
  assert.match(layout, /openGroup\(s\);\s*\n\s*if \(here\?\.section === s\) e\.preventDefault\(\);\s*\n\s*else picked\(\);/, "关着就弹开：已在组里只弹开，组外才跟 Link 进总览页");
  // 当前页所在的模块保持打开（2026-12-12 Simon：打开到某页、它挂在某个模块下，菜单模块也得是展开的）：
  // 进入组（含刷新首屏）把「手动关过」的它带回打开；组里的手动关闭在换页前仍算数，别的组不动
  assert.match(layout, /const hereLabel = here\?\.section\.label;/);
  assert.match(layout, /if \(openGroups\[hereLabel\] === false\) \{[\s\S]*?setOpenGroups\(\(prev\) => \(\{ \.\.\.prev, \[hereLabel\]: true \}\)\);[\s\S]*?storageSet\(groupKey\(hereLabel\), "open"\);/, "换组时纠正：手动关过的当前组带回打开并记住");
  assert.match(layout, /if \(!sec \|\| !isGroup\(sec\)\) return;/, "单页栏目没有二级，不参与");
  const toggle = layout.slice(layout.indexOf("const toggleGroup ="), layout.indexOf("};", layout.indexOf("const toggleGroup =")));
  assert.doesNotMatch(toggle, /setMobileOpen/, "手机抽屉里展开 / 收起组不关抽屉");
  // 侧栏收成图标时，点一级图标弹出二级；Escape 关掉并把焦点还给图标
  assert.match(layout, /e\.key === "Escape"\) \{ e\.preventDefault\(\); setFlyout\(null\); flyoutOpener\.current\?\.focus\(\); \}/);
  assert.match(layout, /aria-haspopup="true" aria-expanded=\{flyout\?\.label === s\.label\}/);
  assert.match(layout, /const currentTitle = navTitle\(pathname, SECTIONS\);/);
  assert.doesNotMatch(layout, /FinanceAiConsole|consoleOpen|vr-ai-console|openAgent|打开普通对话/);
  assert.doesNotMatch(layout, /phoenixtree\.ai|X_URL|REPO_URL/, "侧栏左下角只留折叠按钮:推广入口随 fork 移除");
  assert.ok(layout.includes("收起侧栏"));
  assert.match(layout, /const \[collapsed, setCollapsed\] = useState\(\(\) => storageGet\("vr-sidebar"\) === "collapsed"\);/, "没点过收起就是展开的文字栏目");
  assert.match(layout, /compact \? "w-14" : "w-\[216px\]"/);
  assert.match(layout, /workspace-topbar flex h-12/, "顶栏 48px,与侧栏头同高(2026-12-12 Simon:顶部高度一致)");
  assert.match(layout, /flex h-12 shrink-0 flex-col justify-center border-b/, "侧栏头与顶栏同高,两条边线对齐");
  // 给右上角「问 Agent」让位：按按钮实际宽度让（系统字体放大、文案变长都不压住主题按钮），按钮不在（首页）就不让
  assert.match(layout, /style=\{\{ marginRight: "var\(--ai-trigger-space, 0px\)" \}\}/);
  assert.doesNotMatch(layout, /"mr-2[48]"/, "不再写死让位宽度");
  const dock = read("core/ai/AiDock.tsx");
  assert.match(dock, /ref=\{triggerRef\}/);
  assert.match(dock, /setProperty\("--ai-trigger-space", `\$\{Math\.ceil\(el\.getBoundingClientRect\(\)\.width\) \+ TRIGGER_GAP\}px`\)/);
  assert.match(dock, /new ResizeObserver\(apply\);\s*ro\?\.observe\(el\);/, "字号变了按钮变宽，让位跟着变");
  assert.match(dock, /root\.style\.removeProperty\("--ai-trigger-space"\)/, "按钮卸载（回首页）就撤掉让位");
  assert.match(layout, /<FinanceAiDock/);
  assert.match(layout, /workspace-sidebar/);
  assert.match(layout, /aria-expanded=\{open\} onClick=\{\(\) => toggleGroup\(s\)\}/);
  assert.match(layout, /aria-label=\{label\}/);
  assert.match(layout, /const closeMobileNav = \(\) => \{\s*setMobileOpen\(false\);[\s\S]*?requestAnimationFrame\(\(\) => menuRef\.current\?\.focus\(\)\)/);
  assert.equal((layout.match(/onClick=\{closeMobileNav\}/g) ?? []).length, 2);
  assert.match(layout, /event\.key === "Escape"[^\n]*closeMobileNav\(\)/);
});
test("静默数据台（2026-10 方向 B）：石墨底、橙色主色、方框面板，不用玻璃和光晕，保留可访问性", () => {
  const css = read("index.css");
  // 中性石墨底（饱和度低、不带蓝），亮 / 暗两套橙色主色
  assert.match(css, /--background: 220 10% 6%/);
  assert.match(css, /--card: 228 11% 9%/);
  assert.match(css, /--primary: 16 100% 56%/);
  assert.match(css, /--primary: 17 88% 36%/);
  assert.match(css, /--radius: 8px/);
  // 红涨绿跌：danger 是红、success 是绿
  assert.match(css, /--danger: 359 87% 62%/);
  assert.match(css, /--success: 151 71% 42%/);
  // 每块数据一个方框：面板底色 + 1px 线框，不投影、不模糊、不加光晕
  assert.match(css, /\.glass \{\s*background-color: hsl\(var\(--card\)\);\s*border: 1px solid hsl\(var\(--border\)\);\s*border-radius: var\(--radius\);\s*\}/);
  assert.doesNotMatch(css, /radial-gradient|blur\(|glass-fill|text-shadow: 0 0/);
  // 面板标题条与紧凑表格
  assert.match(css, /\.workspace-panel-head \{[^}]*min-height: 34px;/);
  assert.match(css, /\.data-table :where\(th\) \{/, "表格默认样式用 :where()，单元格上的 text-right / px-* 才能覆盖");
  assert.doesNotMatch(css, /--workspace-grid|217 92% 72%|263 78% 78%|Songti|STSong|Georgia/);
  assert.match(css, /focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /@media \(forced-colors: active\)/);
});
test("左上角使用官网凤凰原始矢量图，不增加外部请求或品牌跳转", () => {
  const layout = read("verticals/finance/components/layout/Layout.tsx");
  const logo = read("verticals/finance/components/ui/PhoenixTreeLogo.tsx");
  assert.match(layout, /<PhoenixTreeLogo/);
  assert.doesNotMatch(layout, /LineChart/);
  assert.match(layout, /to="\/" aria-label=\{`\$\{brandName\} 首页`\}/);
  assert.match(logo, /viewBox="0 0 674\.547814 1040\.507203"/);
  assert.match(logo, /aria-hidden="true" focusable="false"/);
  assert.match(logo, /fill="currentColor"/);
  assert.doesNotMatch(logo, /<image|<script|<foreignObject|href=|fetch\(/);
});
test("首页以 Agent 为首屏，不自动取数或启动任务", () => {
  const home = read("verticals/finance/pages/Home.tsx");
  assert.doesNotMatch(home, /backend\.fetch|backend\.research/);
  assert.match(home, /<FinanceHomeAgent/);
});
