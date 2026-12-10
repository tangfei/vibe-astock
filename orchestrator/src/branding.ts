/**
 * 品牌配置:侧栏左上角的字标、强调词、标语小字和 logo。
 *
 * 存在数据目录的 `branding.json`(和本机其他服务端设置同一层);读不到或某个字段坏了就逐字段回退 brand.ts 的默认值。
 * 视图 `branding`:run 只读当前配置;写走 act(POST /view/branding,和台账写入同一套防护:只认 POST + JSON + Bearer)。
 * logo 以 data URL 字符串保存(类型与解码后大小都校验),页面原样渲染,不另落二进制文件。
 * 这一层是垂类无关的品牌位:文件里不含垂类词,字标默认值来自 brand.ts。
 */
import fs from "node:fs";
import path from "node:path";
import { BRAND_MARK, PRODUCT_TAGLINE } from "./brand.ts";
import { registerView } from "./views.ts";
import { ServiceError, type ServiceContext } from "./service.ts";

export interface BrandingConfig {
  /** 侧栏字标;默认是 brand.ts 字标两段拼起来 */
  name: string;
  /** name 里涂主题色的那段(必须是 name 的子串);空串 = 单色 */
  accent: string;
  /** 字标下面那行小字 */
  tagline: string;
  /** logo 的 data URL(png / jpeg / svg+xml);null = 用内置标识 */
  logo: string | null;
}

export const NAME_MAX = 24;
export const TAGLINE_MAX = 60;
export const LOGO_MAX = 256 * 1024;
/** branding 视图 POST 的请求体上限(字节):logo 是 256KB 原图 → base64 后 ~342KB → 加 JSON 包装与其余字段,
    1MB 留足余量。真正的守门是 checkedLogo 的解码后字节数(LOGO_MAX),这里只是 HTTP 层的天花板 ——
    两者对不上就会出现「页面说 ≤256KB、后端却先回 413 请求体过大」。 */
export const BRANDING_BODY_MAX = 1024 * 1024;
const LOGO_PREFIX = /^data:image\/(png|jpeg|svg\+xml);base64,/;
const LOGO_B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function brandingFile(ctx: ServiceContext): string {
  return path.join(ctx.dataRoot, "branding.json");
}

export function defaultBranding(): BrandingConfig {
  return { name: `${BRAND_MARK[0]}${BRAND_MARK[1]}`, accent: BRAND_MARK[1], tagline: PRODUCT_TAGLINE, logo: null };
}

/** 清洗字符串:去控制字符、trim;空或超长回退 fallback(只用于读坏文件) */
function cleanStr(v: unknown, max: number, fallback: string): string {
  if (typeof v !== "string") return fallback;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s.length > 0 && s.length <= max ? s : fallback;
}

/** 写路径上的校验:给了就校验,坏了直接报错(不悄悄回退,用户在页面上看得到原因) */
function checkedStr(v: unknown, max: number, what: string): string {
  if (typeof v !== "string") throw new ServiceError("bad_request", `${what}必须是文字`);
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (s.length === 0) throw new ServiceError("bad_request", `${what}不能为空`);
  if (s.length > max) throw new ServiceError("bad_request", `${what}最长 ${max} 个字`);
  return s;
}

/** 标语可空:空(或纯空格)= 侧栏不显示那行小字;其余字段照旧必填 */
function checkedOptStr(v: unknown, max: number, what: string): string {
  if (typeof v !== "string") throw new ServiceError("bad_request", `${what}必须是文字`);
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (s.length > max) throw new ServiceError("bad_request", `${what}最长 ${max} 个字`);
  return s;
}

function checkedLogo(v: unknown): string | null {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || !LOGO_PREFIX.test(v)) {
    throw new ServiceError("bad_request", "Logo 只收 png / jpeg / svg+xml 的 data URL");
  }
  const comma = v.indexOf(",");
  const b64 = v.slice(comma + 1);
  if (!LOGO_B64.test(b64)) throw new ServiceError("bad_request", "Logo 的 base64 段不合法");
  const bytes = Buffer.from(b64, "base64").length;
  if (bytes === 0) throw new ServiceError("bad_request", "Logo 是空文件");
  if (bytes > LOGO_MAX) throw new ServiceError("bad_request", `Logo 不超过 ${Math.floor(LOGO_MAX / 1024)} KB`);
  return v;
}

/** 读当前配置;文件坏了逐字段回退默认,不让一页坏配置挡住整个侧栏 */
export function readBranding(ctx: ServiceContext): BrandingConfig {
  const base = defaultBranding();
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(brandingFile(ctx), "utf8"));
  } catch {
    return base;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return base;
  const rec = raw as Record<string, unknown>;
  const name = cleanStr(rec.name, NAME_MAX, base.name);
  const accent = typeof rec.accent === "string" ? rec.accent.trim() : base.accent;
  let logo: string | null = null;
  try {
    logo = checkedLogo(rec.logo ?? null);
  } catch {
    logo = null;
  }
  return { name, accent: accent && name.includes(accent) ? accent : "", tagline: cleanStr(rec.tagline, TAGLINE_MAX, base.tagline), logo };
}

/** 写配置:patch 语义(只改给到的字段);`reset: true` 回默认。校验不过抛 ServiceError,不写盘 */
export function writeBranding(ctx: ServiceContext, body: Record<string, unknown>): BrandingConfig {
  const cur = readBranding(ctx);
  let next: BrandingConfig = cur;
  if (body.reset === true) {
    next = defaultBranding();
  } else {
    const name = "name" in body ? checkedStr(body.name, NAME_MAX, "字标名称") : cur.name;
    // 强调词:给了就校验子串(不是子串是用户写错,报出来);没给就跟着名字走 ——
    // 新名字里没有旧强调词时清成单色,而不是让一次改名把整个写入打回。
    let accent: string;
    if ("accent" in body) {
      if (typeof body.accent !== "string") throw new ServiceError("bad_request", "强调词必须是文字");
      accent = body.accent.trim();
      if (accent && !name.includes(accent)) throw new ServiceError("bad_request", "强调词必须是字标名称的子串");
    } else {
      accent = name.includes(cur.accent) ? cur.accent : "";
    }
    const tagline = "tagline" in body ? checkedOptStr(body.tagline, TAGLINE_MAX, "标语") : cur.tagline;
    const logo = "logo" in body ? checkedLogo(body.logo) : cur.logo;
    next = { name, accent, tagline, logo };
  }
  fs.mkdirSync(ctx.dataRoot, { recursive: true });
  fs.writeFileSync(brandingFile(ctx), JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

registerView({
  id: "branding",
  label: "品牌配置",
  bodyMax: BRANDING_BODY_MAX,
  run: async (ctx) => readBranding(ctx),
  act: async (ctx, body) => writeBranding(ctx, body ?? {}),
});