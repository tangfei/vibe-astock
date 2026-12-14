/**
 * 「共享模型」存量配置的重播判定(bootstrap 用)。
 *
 * 远程访问模式下,页面传来的回环 / 内网地址会被 API 的闸拒掉(remote_base_url_forbidden)。
 * 服务端已经认「服务器声明过的地址」(模板自带地址、安装默认模板地址,回环写法归一),
 * 这里再兜一层浏览器侧的自愈:**selfhosted 来源 + 私有地址**的存量配置(旧 seed 时代写下的,
 * 或手填的局域网地址)重播成「共享模型」—— 安装默认经过真实探针,重播后是同一个大脑、地址由服务端解析。
 *
 * 🔴 只认 `selfhosted` 来源:别家模板 / 自填端点指向本机(比如用户自己的 ollama)在本机模式是完全
 *    合法的配置,替用户换成安装默认就是悄悄换大脑。自填端点 + 网关地址的远程问题由服务端的
 *    「安装默认模板地址」等价放行解决,不在这里动用户的配置。
 */

/** 私有 / 回环地址:loopback + RFC1918 —— 存下来指向这里的 baseURL 在远程模式会被闸拒 */
const PRIVATE_BASE_RE = /^(?:https?:\/\/)?(?:\[?::1\]?|localhost|127(?:\.\d{1,3}){3}|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?(?:[/?#]|$)/i;

/** 这份存量配置要不要重播成「共享模型」(读不出 / 不是 selfhosted+私有地址 = 不动) */
export function needsSharedModelReseed(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const parsed = JSON.parse(raw) as {
      schemaVersion?: number;
      source?: { provider?: unknown; baseURL?: unknown };
      provider?: unknown;
      baseURL?: unknown;
    };
    const src = parsed.schemaVersion === 2 && parsed.source && typeof parsed.source === "object" ? parsed.source : parsed;
    const provider = typeof src?.provider === "string" ? src.provider : "";
    const baseURL = typeof src?.baseURL === "string" ? src.baseURL : "";
    return provider === "selfhosted" && baseURL !== "" && PRIVATE_BASE_RE.test(baseURL);
  } catch {
    // 根本解析不出 JSON 的旧块 —— 退回文本特征(selfhosted + 回环),与旧判定一致
    return /selfhosted/.test(raw) && /127\.0\.0\.1|localhost/.test(raw);
  }
}