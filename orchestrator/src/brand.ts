/**
 * 产品名与仓库地址:页面标题、启动提示、AI 自称、MCP 服务名、新版提示查哪个仓库,都从这里取。
 *
 * Vibe AStock 和 Vibe Research 是同一套代码(VR 是上游),两边只有这里不同 ——
 * 合并上游修复时这个文件保留本仓库的值。
 */
export const PRODUCT_NAME = "Vibe AStock";
export const LOGIN_WELCOME = "向阳而行";
/** 侧栏左上角的字标:前半段常规色、后半段主题色(和 web 的 brand.ts 同值;品牌配置的默认值也从这里来) */
export const BRAND_MARK = ["短线", "罗盘"] as const;
/** 侧栏字标下面那行小字:默认空 = 不显示那行小字(字标本身是 BRAND_MARK);系统配置页可自填标语(和 web 的 brand.ts 同值;市场名不进 Core —— 纯净度词表会拦) */
export const PRODUCT_TAGLINE = "";
/** 机器用的短名:MCP 服务名、默认 Agent 标签 */
export const PRODUCT_SLUG = "vibe-astock";
/** GitHub 仓库(owner/name):新版提示查它的 Releases */
export const REPO_SLUG = "simonlin1212/vibe-astock";
/**
 * 本机端口:页面 / API。和 Vibe Research(5930 / 8765)错开,两个能同时开;浏览器本地存储按「地址 + 端口」分开,
 * 错开以后两边的接入 AI 设置、对话记录也不会混在一起。启动脚本、页面服务器、免安装包、提示文字都从这里取。
 */
export const UI_PORT = 5940;
export const API_PORT = 8770;
/**
 * 登录 cookie 名:远程访问口令(页面服务器)和本机 API 的 /login。
 * 🔴 cookie 只按主机名和路径分,**不看端口**:和 VR 同名的话,同一台主机上两个产品会互相顶掉登录。
 */
export const ACCESS_COOKIE = "vibe_astock_access";
export const API_COOKIE = "vibe_astock_token";
