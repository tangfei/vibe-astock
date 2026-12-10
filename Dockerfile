# Vibe AStock 容器镜像 —— 可选部署路径,详见 docs/docker-deployment.md。
# (故意不带 `# syntax=docker/dockerfile:1`:BuildKit 会先从那拉前端镜像,
#  本文件只用内建语法就够,少一个网络依赖。)
# 日常入口仍是 scripts/deploy.sh + systemd(见 docs/fork-maintenance.md);
# 想要容器化隔离、或迁移到 Docker 主机时用这份。
#
# 两段构建:① node 打包浏览器页面(web/dist);② 运行时 = node 22 + Python 3.11 + 取数依赖。
# 安全姿势与 scripts/start --remote 一致:
#   - 页面 5940 是唯一对外端口(远程模式下 vite preview 绑 0.0.0.0,并把 /api 带令牌转给 API);
#   - API 8770 只监听容器回环,compose 不映射它;
#   - 访问口令与全部私有数据在 /app/.local(compose 挂宿主的 .local/)。

# ── 第一段:打包页面 ─────────────────────────────────────────────────────────
# 页面构建要读 ../orchestrator/src 的几个模块(vite.config / remote-access / vite-token
# 直接 import 它),所以构建段拿全源码树,不能只拷 web/。
FROM node:22-bookworm-slim AS webbuild
WORKDIR /build
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci --no-audit --no-fund
COPY . .
RUN cd web && npm run build

# ── 第二段:运行时 ───────────────────────────────────────────────────────────
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Python 依赖(bookworm 的 python3 = 3.11,满足产品要求);按 requirements.txt 层缓存
COPY .agents/skills/data-access/scripts/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /app/.venv \
 && /app/.venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt

# orchestrator 依赖:运行时依赖全在 dependencies(devDeps 只有 tsc/@types),--omit=dev 即可
COPY orchestrator/package.json orchestrator/package-lock.json ./orchestrator/
RUN cd orchestrator && npm ci --omit=dev --no-audit --no-fund

# 源码树(.git / .local / .venv / node_modules / web/dist / docs 由 .dockerignore 排除)
COPY . .

# 页面运行时产物:vite(preview)与打包结果直接取构建段,覆盖上面的 COPY . .
COPY --from=webbuild /build/web/node_modules ./web/node_modules
COPY --from=webbuild /build/web/dist ./web/dist

RUN chmod +x scripts/docker-entrypoint.sh

# 健康检查:页面端口可连即算健康(远程模式页面要过访问口令,这里只做 TCP 探测)
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "const n=require('net');const s=n.connect(5940,'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))"

ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]
CMD ["--remote", "--no-open", "--prebuilt"]