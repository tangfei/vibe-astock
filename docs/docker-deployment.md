# 容器化部署(可选路径)

> 仓库根目录的 `Dockerfile` + `docker-compose.yml` 是**可选**部署路径。
> spark 上的日常入口仍然是 `scripts/deploy.sh` + systemd 用户服务(见 [fork-maintenance.md](fork-maintenance.md));
> 两条路径不冲突——共用同一个 `.local/` 数据层,换路径不用迁数据。
> 适合:想试容器、要迁到 Docker 主机、或想把产品与宿主机的 Node / Python 隔离开。

## 安全姿势(与 `scripts/start --remote` 一致)

| 端口 | 对外? | 说明 |
|---|---|---|
| 页面 5940 | ✅ compose 唯一映射的端口 | 远程模式下 vite preview 绑 `0.0.0.0`,每个请求过访问口令,并把 `/api` 带令牌转给 API |
| API 8770 | ❌ 不映射 | 只监听容器回环;容器外要直连 API 得自己加映射并配 `VRA_API_TOKEN`(默认姿势不需要) |

- **访问口令**:首次启动自动生成,存 `.local/access.token`(挂载卷里,重启沿用);也可在 `.env` 里设 `VRA_ACCESS_TOKEN`(≥32 位)自己管。
- **链接即凭据**:`docker compose logs vibe-astock` 会打印「本机打开」和「发给使用者的链接」两行,**日志里有口令**,别贴到公开地方。
- 公网暴露时**只用 https**(平台代理或自己架反代):使用者在页面里填的模型 API key 经明文 http 会裸奔;给了 `VRA_PUBLIC_URL` 访问 cookie 才能确定带上 `Secure` 标记。
- 拿到链接的人能用这个容器里的全部功能;链接只交给本人。

## 快速开始

```bash
git clone https://github.com/tangfei/vibe-astock.git   # 或你的 fork
cd vibe-astock
docker compose up -d --build        # 首次构建约几分钟(node 打包页面 + pip 装 pandas/akshare)
docker compose logs vibe-astock     # 拿到「发给使用者的链接」
```

浏览器打开链接 → 左侧栏最下方「系统配置 → 接入 AI」选大脑并做真实对话测试。
容器里没有你本人的订阅 CLI 登录,**优先用模型 API**(页面里填自己的 key,只存浏览器 localStorage)。

## 数据与备份

- 全部私有数据(配置、运行产物、对话、台账、上传资料)在 `.local/`,compose 绑定挂载 `./.local:/app/.local`。
- 备份 = 复制宿主仓库目录下那个 `.local/`;升级重建镜像不动它。
- 容器内以 root 运行(简单省事);宿主的 `.local/` 文件会显示为 root 所有。介意就在 compose 里加 `user: "1000:1000"`(要求宿主 `.local/` 对该 uid 可写)。

## 升级

```bash
git pull
docker compose up -d --build    # 重建镜像;.local/ 里的数据与访问口令原样沿用
```

## 已知边界

- 远程模式的限制原样生效:页面里填的模型地址只收 https 公网域名(不能是 IP / localhost / 内网名字);页面不能改本机 CLI 程序的位置(容器里一般也不需要)。
- 页面只能挂在根地址(`http://主机:5940/`),不支持子路径。
- 免安装包(`scripts/portable/`)是另一条路:使用者本机双击运行,与容器互不影响。

## 验证状态

- 2026-12-10:**已实测**(Docker Desktop / Windows,基础镜像 `node:22-bookworm-slim`):
  - `docker compose build` 通过;镜像约 1.4 GB(大头是 pandas/akshare 与页面 devDependencies,有瘦身空间,够用即可)。
  - 容器启动约 6 秒页面就绪;访问门:无口令 → 401,带 `?access=` → 303 种 cookie 回首页 200(`<title>Vibe AStock</title>`);`/api/health` 经页面代理 → 200;容器 healthcheck → healthy。
- 构建分层:页面构建段(要**全源码树**——页面构建会读 `../orchestrator/src` 的模块)→ Python 依赖段(`requirements.txt`)→ orchestrator 依赖段(`package-lock.json`)→ 源码段。改了哪段就只重建哪段之后的层。
- Dockerfile 故意不带 `# syntax=docker/dockerfile:1`:BuildKit 会先从 docker.io 拉前端镜像(本机这条连接会被掐断),本文件只用内建语法就够。