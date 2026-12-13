#!/usr/bin/env bash
# 服务器一键部署:拉最新代码 → 只给变了的装依赖 / 重打包页面 → 重启服务 → 健康检查。
# 在服务器上仓库的 checkout 里跑(spark 例:/home/admin/projects/vibe-astock):
#   scripts/deploy.sh                 # 拉 origin/main;有新提交就部署;没有也走到重启 + 健康检查
#   scripts/deploy.sh --force         # 没有新提交也重部署(重装依赖 + 重打包 + 重启)
#   scripts/deploy.sh --ref <branch>  # 拉哪个分支(默认 main)
# 环境变量:SERVICES(空格分隔的 systemd 用户服务名)、VRA_UI_PORT、VRA_API_PORT、SKIP_RESTART=1、SKIP_HEALTH=1。
# 只拉提交、只重启已起好的服务;首次安装仍然走 scripts/setup(建 .venv、装依赖、体检)。
set -euo pipefail
# 仓库根三级解析:显式 VRA_DEPLOY_REPO(自更新重执行时带的原路径)→ git 顶层
# (exec 继承 cwd,从 mktemp 重执行那份也在原仓库里)→ 脚本自身位置推。
# (2026-12-13 两踩:mktemp 那份的 $0 在 /tmp,dirname/.. 推成 /;旧版重执行不带 env,过渡期靠 git 顶层兜底)
ROOT_DIR="${VRA_DEPLOY_REPO:-}"
[ -n "$ROOT_DIR" ] || ROOT_DIR="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[ -n "$ROOT_DIR" ] || ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

REF=main
LOCAL_DEPLOY=0
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF="${2:?--ref 需要分支名}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --local) LOCAL_DEPLOY=1; shift ;;
    *) echo "deploy: 不认识的参数 $1" >&2; exit 2 ;;
  esac
done
SERVICES=${SERVICES:-"vibe-astock.service vibe-astock-qwen.service"}
UI_PORT=${VRA_UI_PORT:-5940}
API_PORT=${VRA_API_PORT:-8770}

log() { printf '[deploy] %s\n' "$*"; }
die() { printf '[deploy] %s\n' "$*" >&2; exit 1; }

command -v git >/dev/null 2>&1 || die "没有 git"
git rev-parse --git-dir >/dev/null 2>&1 || die "不在 git 仓库里:$PWD"

OLD=$(git rev-parse HEAD)
log "仓库:$PWD(当前 $(git rev-parse --short "$OLD"))"

# 1) 拉最新
if [ "$LOCAL_DEPLOY" -eq 1 ]; then
  NEW="$OLD"
  log "使用已检出的本地提交(不拉取或公开推送)"
else
  git fetch --prune origin
  NEW=$(git rev-parse "origin/$REF" 2>/dev/null) || die "找不到 origin/$REF"
  if [ "$NEW" != "$OLD" ] && git merge-base --is-ancestor "$NEW" "$OLD"; then
    log "当前提交领先远端:保留已部署版本,不以旧脚本替换新脚本"
    NEW="$OLD"
    LOCAL_DEPLOY=1
  fi
fi
PULLED=0
STASHED=0
if [ "$OLD" != "$NEW" ] || [ "$FORCE" -eq 1 ]; then
  # 2) 拉之前把本地已跟踪文件的改动收进 stash:spark 的 web/index.html 有一处
  #    未提交的注入脚本,别让它挡 pull,也别拉完丢它(部署完 pop 回来;pop 冲突留给人处理)。
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    log "有本地已跟踪文件改动,先 stash(部署完还原)"
    git stash push -m "deploy $(date +%Y%m%d-%H%M%S)" >/dev/null
    STASHED=1
  fi
  # bash 按 inode 握着正在跑的脚本:合并把文件换掉之后,在跑的这一份仍是旧版 ——
  # 健康探针就是不带令牌的旧版,会把活着的 API 报成死(2026-12-10 踩过一次)。
  # 合并前先比 origin 里的版本:脚本自己也变了就拷出去重执行一次,别让旧字节跑完后半程。
  if [ "$LOCAL_DEPLOY" -ne 1 ] && [ "${DEPLOY_REEXEC:-0}" != 1 ] && ! git show "origin/$REF:scripts/deploy.sh" 2>/dev/null | cmp -s - "$0"; then
    NEXT_SELF="$(mktemp)"
    git show "origin/$REF:scripts/deploy.sh" > "$NEXT_SELF"
    log "deploy.sh 自己也被这次合并更新:用新版本重执行"
    exec env DEPLOY_REEXEC=1 VRA_DEPLOY_REPO="$PWD" bash "$NEXT_SELF" "$@"
  fi
  if [ "$LOCAL_DEPLOY" -ne 1 ]; then git merge --ff-only "origin/$REF" || die "快进到 origin/$REF 失败(本地分叉了,手动处理)"; fi
  PULLED=1
  log "更新:$OLD -> $(git rev-parse --short HEAD)"
else
  log "已是最新($(git rev-parse --short HEAD))"
fi

# 3) 只给变了的装依赖 / 重打包 —— 全量每次部署太慢,漏装又会在运行时报错
CHANGED=""
if [ "$PULLED" -eq 1 ]; then CHANGED=$(git diff --name-only "$OLD" HEAD); fi
has() { [ "$FORCE" -eq 1 ] && return 0; [ -n "$CHANGED" ] && printf '%s\n' "$CHANGED" | grep -qx "$1"; }
has_prefix() { [ "$FORCE" -eq 1 ] && return 0; [ -n "$CHANGED" ] && printf '%s\n' "$CHANGED" | grep -q "^$1"; }

if has "orchestrator/package-lock.json"; then
  log "npm ci:orchestrator"
  (cd orchestrator && npm ci --no-audit --no-fund)
fi
if has "web/package-lock.json" || has_prefix "web/"; then
  log "npm ci + build:web"
  (cd web && npm ci --no-audit --no-fund && npm run build)
fi
if has ".agents/skills/data-access/scripts/requirements.txt"; then
  if [ -x .venv/bin/python ]; then
    log "pip install:取数依赖"
    .venv/bin/python -m pip install --quiet -r .agents/skills/data-access/scripts/requirements.txt
  else
    log "没有 .venv,跳过 Python 依赖(先跑 scripts/setup)"
  fi
fi

# 4) 还原 stash
if [ "$STASHED" -eq 1 ]; then
  if git stash pop >/dev/null 2>&1; then log "stash 已还原"; else log "stash pop 有冲突:看 git status 与 git stash list"; fi
fi

# 4.5) qwen4 浏览器预配置自愈:spark 的 web/index.html 注入块是未提交改动,stash/pop 或合并
#      都可能把它弄丢(2026-12-12 丢过一次,页面变「未配置」)。connect_ai.py 先真实探测
#      网关再幂等注入(标记块);模型没起就跳过不挡部署 —— 页面照常,只是 AI 显示未配置。
#      必须在重启前跑:远程模式启动时 startup.ts 会重新打包页面,注入要赶上那一趟。
if [ -f web/src/bootstrap.ts ]; then
  # Runtime defaults now come from an authenticated, tested server endpoint.
  # Remove the legacy seed after stash restore; never print its content.
  python3 - <<'PY'
from pathlib import Path
import re
p = Path('web/index.html')
s = p.read_text(encoding='utf-8')
clean = re.sub(r'<!-- vra-qwen4-seed -->.*?</script>', '', s, flags=re.S)
if clean != s:
    p.write_text(clean, encoding='utf-8')
PY
  log "模型默认配置:使用运行时接口"
elif [ -f .runtime/connect_ai.py ]; then
  if python3 .runtime/connect_ai.py >.runtime/connect_ai.log 2>&1; then
    log "qwen4 预配置:$(tail -1 .runtime/connect_ai.log)"
  else
    log "qwen4 预配置跳过(不挡部署):$(tail -1 .runtime/connect_ai.log)"
  fi
fi

# 5) 重启服务
if [ "${SKIP_RESTART:-0}" -eq 1 ]; then
  log "SKIP_RESTART=1:不重启"
elif command -v systemctl >/dev/null 2>&1; then
  # shellcheck disable=SC2086
  systemctl --user restart $SERVICES || die "systemctl --user restart 失败:$SERVICES"
  log "已重启:$SERVICES"
else
  log "没有 systemctl:不重启(手动起服务)"
fi

# 6) 健康检查:API 的 /health 与页面根路径都通了才算部署成功
#    /health 跟其余路由一样在 Bearer 鉴权后面(见 orchestrator/src/api.ts),
#    探针不带令牌会一直 401、把活着的 API 报成死:令牌读 VRA_API_TOKEN 或 .local/api.token。
api_token() {
  if [ -n "${VRA_API_TOKEN:-}" ]; then printf '%s' "$VRA_API_TOKEN"; else tr -d '\n' < .local/api.token 2>/dev/null; fi
}
health() { curl -fsS -o /dev/null -H "Authorization: Bearer $(api_token)" "http://127.0.0.1:$1$2" 2>/dev/null; }
if [ "${SKIP_HEALTH:-0}" -eq 1 ]; then
  log "SKIP_HEALTH=1:不检查"
else
  ok=0
  for _ in $(seq 1 30); do health "$API_PORT" /health && { ok=1; break; }; sleep 1; done
  [ "$ok" -eq 1 ] || die "API 健康检查失败(127.0.0.1:$API_PORT/health,等了 30s)"
  log "API 健康:127.0.0.1:$API_PORT"
  # 远程模式下未带凭据的 GET / 回 401 登录页 —— 有 HTTP 响应就算页面服务活着,401 恰恰说明门在站岗
  ok=0
  for _ in $(seq 1 15); do
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 "http://127.0.0.1:$UI_PORT/" 2>/dev/null || true)
    if [ "$code" = "200" ] || [ "$code" = "401" ]; then ok=1; break; fi
    sleep 1
  done
  [ "$ok" -eq 1 ] || die "页面健康检查失败(127.0.0.1:$UI_PORT/,等了 15s)"
  log "页面健康:127.0.0.1:$UI_PORT(有响应即活;401 = 登录门在站岗)"
fi

log "部署完成:$(git rev-parse --short HEAD)"
