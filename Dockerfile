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
#
# 镜像加速(docker.io / npm / PyPI / Debian 源直连慢或被掐的网络):四个构建参数全给镜像地址,
# 例(参数表与 daemon 级加速见 docs/docker-deployment.md「镜像加速」):
#   docker build --build-arg NODE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim \
#                --build-arg NPM_REGISTRY=https://registry.npmmirror.com \
#                --build-arg PIP_INDEX_URL=https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple \
#                --build-arg APT_MIRROR=mirrors.tuna.tsinghua.edu.cn/debian .
# 一个都不给 = 全部走官方默认源。

# 全局 ARG:声明在第一个 FROM 之前才能用于 FROM 行 —— 基础镜像可换镜像站地址
ARG NODE_IMAGE=node:22-bookworm-slim

# ── 第一段:打包页面 ─────────────────────────────────────────────────────────
# 页面构建要读 ../orchestrator/src 的几个模块(vite.config / remote-access / vite-token
# 直接 import 它),所以构建段拿全源码树,不能只拷 web/。
FROM ${NODE_IMAGE} AS webbuild
# 空默认值必须显式写:不带 = 的 ARG 在没传 --build-arg 时是「未定义」,set -u 下一引用就炸
ARG NPM_REGISTRY=""
WORKDIR /build
COPY web/package.json web/package-lock.json ./web/
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi; \
    cd web && npm ci --no-audit --no-fund
COPY . .
RUN cd web && npm run build

# ── 第二段:运行时 ───────────────────────────────────────────────────────────
FROM ${NODE_IMAGE}
ARG NPM_REGISTRY=""
ARG PIP_INDEX_URL=""
ARG APT_MIRROR=""
# APT_MIRROR = 镜像站主机 + 路径前缀(如 mirrors.tuna.tsinghua.edu.cn/debian),替换 debian.sources 里的 URI;
# security 源自动变成 <前缀>-security(tuna / 阿里云都是这个布局)。bookworm-slim 用 deb822 格式的 debian.sources。
RUN set -eu; \
    if [ -n "$APT_MIRROR" ] && [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i "s|http://deb.debian.org/debian|http://${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3 python3-venv; \
    rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Python 依赖(bookworm 的 python3 = 3.11,满足产品要求);按 requirements.txt 层缓存
COPY .agents/skills/data-access/scripts/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /app/.venv; \
    if [ -n "$PIP_INDEX_URL" ]; then \
      /app/.venv/bin/pip install -i "$PIP_INDEX_URL" --no-cache-dir -r /tmp/requirements.txt; \
    else \
      /app/.venv/bin/pip install --no-cache-dir -r /tmp/requirements.txt; \
    fi

# orchestrator 依赖:运行时依赖全在 dependencies(devDeps 只有 tsc/@types),--omit=dev 即可
COPY orchestrator/package.json orchestrator/package-lock.json ./orchestrator/
RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi; \
    cd orchestrator && npm ci --omit=dev --no-audit --no-fund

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