/**
 * 同花顺金融数据 API(扶摇)的密钥(设置页选填,机器级共享的数据源凭据)。
 *
 * 这个 key 换来什么:涨停池 / 炸板池 / 跌停池 / 连板天梯 / 涨停统计 / 异动监控六个短线端点,
 * 以及涨停原因、交易日历两条降级链的扶摇优先。没配时这些端点按「缺 key」报 failed 并明示原因,
 * 原因与日历回落现有源(问财 / 同花顺涨停揭秘 / 深交所日历),其余页面不受影响。
 *
 * 存放:数据根下的 `fuyao-key.json`(权限 0600,临时文件 + 改名,不留写一半的),机器级共享——
 * 🔴 远程模式下取数 / 工具子进程的 dataRoot 是每用户空间(`users/<id>`),读的一律经
 *    `installationDataRoot` 回到机器级文件;设置接口写的也是机器级根。两边落在同一份。
 * 优先级:**设置页保存的 > 环境变量 HITHINK_FINANCE_API_KEY**。环境变量是部署者兜底
 * (CLI / health 探针 / 免重启场景),页面保存后以页面值为准,两者并存、互不锁死。
 * 页面只看得到打码后的样子;原文只交给声明了 auth_env 的取数子进程,不进日志、不回传浏览器。
 * 每次取数现读这个小文件:设置页保存 / 清除后,已经开着的后台、MCP 进程不用重启就能用上。
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { restrictPrivateFile } from "../fsutil.ts";
import { installationDataRoot } from "../data_scope.ts";
import type { SavedCredential } from "../plugin.ts";
import { CredentialError } from "../saved_credentials.ts";

export const FUYAO_KEY_VAR = "HITHINK_FINANCE_API_KEY";
export const FUYAO_KEY_FILE = "fuyao-key.json";
const MAX_KEY = 200;

/** 校验不通过:Core 认 CredentialError,把 code 与提示原样交给页面 */
export class FuyaoKeyError extends CredentialError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = "FuyaoKeyError";
  }
}

export interface FuyaoKeyStatus {
  /** saved = 设置页保存的(优先);env = 环境变量指定(页面没值时的兜底);none = 没配 */
  source: "saved" | "env" | "none";
  /** 打码后的样子(录屏、截图不露全 key);没配为 null */
  masked: string | null;
  /** 环境变量也设着(saved 时才有意义:页面值优先,页面提示一句) */
  env_also_set: boolean;
  /** 格式对不对(环境变量是部署者自己写的,可能不对;不对的当没设) */
  valid: boolean;
}

/** 去首尾空白;key 里不许有空白或换行(有就是贴坏了);只收可打印 ASCII */
export function normalizeFuyaoKey(input: string): string {
  const v = String(input).trim();
  if (!v) throw new FuyaoKeyError("bad_fuyao_key", "密钥是空的");
  if (v.length > MAX_KEY) throw new FuyaoKeyError("bad_fuyao_key", `密钥太长(最多 ${MAX_KEY} 个字符)`);
  if (/\s/.test(v)) throw new FuyaoKeyError("bad_fuyao_key", "密钥里不能有空格或换行——请重新完整粘贴一次");
  if (!/^[\x21-\x7E]+$/.test(v)) throw new FuyaoKeyError("bad_fuyao_key", "密钥只能包含英文字母、数字和常见符号");
  return v;
}

const validKey = (v: string): string | null => { try { return normalizeFuyaoKey(v); } catch { return null; } };
const envKey = (env: NodeJS.ProcessEnv) => String(env[FUYAO_KEY_VAR] ?? "").trim();

/** 设置页保存的密钥(机器级文件)。文件没有、读不懂或内容不合格一律当没配:坏文件不能拖垮取数。 */
export function readSavedFuyaoKey(dataRoot: string): string | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(installationDataRoot(dataRoot), FUYAO_KEY_FILE), "utf8"));
    const v = parsed && typeof parsed === "object" ? (parsed as { key?: unknown }).key : undefined;
    return typeof v === "string" ? validKey(v) : null;
  } catch {
    return null;
  }
}

/** 实际交给取数 / 工具进程的值:设置页保存的优先,其次环境变量。不合格或空白 = null。 */
export function fuyaoKeyValue(dataRoot: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const saved = readSavedFuyaoKey(dataRoot);
  if (saved) return saved;
  const e = envKey(env);
  return e ? validKey(e) : null;
}

/** 「fk-abcd12345678wxyz」→「fk-a***wxyz」;短到不好打码的只露头两个字符 */
export function maskFuyaoKey(v: string): string {
  return v.length > 12 ? `${v.slice(0, 4)}***${v.slice(-4)}` : `${v.slice(0, 2)}***`;
}

export function fuyaoKeyStatus(dataRoot: string, env: NodeJS.ProcessEnv = process.env): FuyaoKeyStatus {
  const e = envKey(env);
  const saved = readSavedFuyaoKey(dataRoot);
  if (saved) return { source: "saved", masked: maskFuyaoKey(saved), env_also_set: e !== "", valid: true };
  if (e) return { source: "env", masked: maskFuyaoKey(e), env_also_set: false, valid: validKey(e) !== null };
  return { source: "none", masked: null, env_also_set: false, valid: false };
}

/**
 * 设置页保存 / 清除(input 为 null 或空白 = 清除,回到「没配」;请求体没带字段 = 按类型不对拒)。
 * 环境变量不锁页面(和 SEC 联系方式不同):保存后页面值优先,环境变量留作部署者兜底。
 * 先写同目录临时文件(创建时就是 0600)再改名:不会留下写了一半的文件,也没有一段时间是别人可读的。
 */
export function saveFuyaoKey(dataRoot: string, input: unknown, env: NodeJS.ProcessEnv = process.env): FuyaoKeyStatus {
  const root = installationDataRoot(dataRoot);
  const file = path.join(root, FUYAO_KEY_FILE);
  if (input === null || (typeof input === "string" && !input.trim())) {
    fs.rmSync(file, { force: true });
    return fuyaoKeyStatus(root, env);
  }
  if (typeof input !== "string") throw new FuyaoKeyError("bad_fuyao_key", "密钥必须是文字");
  const key = normalizeFuyaoKey(input);
  fs.mkdirSync(root, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ key, saved_at: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  // Windows 上 mode 不起作用:用和 api.token 同一套办法收紧成只有自己可读
  try { restrictPrivateFile(tmp); fs.renameSync(tmp, file); }
  catch (error) { fs.rmSync(tmp, { force: true }); throw error; }
  return fuyaoKeyStatus(root, env);
}

/**
 * 交给 Core 的设置项(Plugin.savedCredentials):接口 /settings/fuyao-key,请求体 {"key": "…"}。
 * 远程访问模式:管理员可在页面改(adminEditableInRemote)——这是机器级共享凭据,
 * 成员和拿到分享链接的人不能替部署者换掉;部署者也可用环境变量兜底。
 */
export const FUYAO_KEY_CREDENTIAL: SavedCredential = {
  id: "fuyao-key",
  envVar: FUYAO_KEY_VAR,
  bodyField: "key",
  adminEditableInRemote: true,
  remoteLockedMessage: "远程访问模式下只有管理员能在页面里修改数据源密钥;部署者也可用环境变量 HITHINK_FINANCE_API_KEY 指定后重启",
  status: (dataRoot, env) => fuyaoKeyStatus(dataRoot, env),
  value: (dataRoot, env) => fuyaoKeyValue(dataRoot, env),
  save: (dataRoot, input, env) => saveFuyaoKey(dataRoot, input, env),
};