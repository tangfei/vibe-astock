# 容器化部署(可选路径)

> 仓库根目录的 `Dockerfile` + `docker-compose.yml` 是**可选**部署路径。
> spark 上的日常入口仍然是 `scripts/deploy.sh` + systemd 用户服务(见 [fork-maintenance.md](fork-maintenance.md));
> 两条路径不冲突——共用同一个 `.local/` 数据层,换路径不用迁数据。
> 适合:想试容器、要迁到 Docker 主机、或想把产品与宿主机的 Node / Python 隔离开。
> 容器路径默认自带一个 PostgreSQL `db` 服务(见下文「数据库(PostgreSQL)」一节);产品持久化后端默认是 SQLite,设了 `VRA_PG_URL` 才切 pg。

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

## 镜像加速(国内网络)

直连 docker.io / npmjs / PyPI / Debian 源慢或被掐时,两类加速**都可选项**,不设就走官方默认源:

**① daemon 级 registry 加速**(基础镜像 `node:22-bookworm-slim`、`postgres:17-alpine` 是 daemon 拉的,构建参数管不到它们):

- Docker Desktop:Settings → Docker Engine,给 `registry-mirrors` 加镜像站后 Apply & Restart;
- Linux(如 spark):`/etc/docker/daemon.json`:

```json
{ "registry-mirrors": ["https://docker.m.daocloud.io"] }
```

改完 `systemctl restart docker`。镜像站地址随可用性变,以当下能拉通的为准。

**② 构建参数**(镜像内部的网络活动):仓库根建 `.env`,`docker compose up -d --build` 自动读:

```dotenv
NODE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim
NPM_REGISTRY=https://registry.npmmirror.com
PIP_INDEX_URL=https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple
APT_MIRROR=mirrors.tuna.tsinghua.edu.cn/debian
POSTGRES_IMAGE=docker.m.daocloud.io/library/postgres:17-alpine
```

| 参数 | 作用 | 备注 |
|---|---|---|
| `NODE_IMAGE` | 两段构建的基础镜像 | 填镜像站里的同标签镜像 |
| `NPM_REGISTRY` | 构建里 `npm ci` 的源 | web 与 orchestrator 两处 |
| `PIP_INDEX_URL` | 构建里 `pip install` 的源 | 取数依赖(pandas / akshare 等) |
| `APT_MIRROR` | Debian 源前缀(主机+路径,如 `…​/debian`) | security 源自动变 `<前缀>-security` |
| `POSTGRES_IMAGE` | compose `db` 服务的镜像 | 只影响拉哪个 postgres |

单独 `docker build` 时用 `--build-arg NODE_IMAGE=… --build-arg NPM_REGISTRY=…` 传同样的值。
注意:构建参数里 **没传值的 ARG 是「未定义」不是空串**,Dockerfile 里已给显式 `=""` 默认(`set -u` 下引用未定义变量会直接炸)。

## 数据与备份

- 全部私有数据(配置、运行产物、对话、台账、上传资料)在 `.local/`,compose 绑定挂载 `./.local:/app/.local`。
- 备份 = 复制宿主仓库目录下那个 `.local/`;升级重建镜像不动它。
- 容器内以 root 运行(简单省事);宿主的 `.local/` 文件会显示为 root 所有。介意就在 compose 里加 `user: "1000:1000"`(要求宿主 `.local/` 对该 uid 可写)。

## 数据库(PostgreSQL)

- 产品的安装级持久化(设置类小字符串,第一个住户是主题 `vr-theme`)有**两种后端、同一套迁移契约**(`orchestrator/src/persist/db.ts`):**默认 SQLite**(`<dataRoot>/state.db`,Node ≥ 22 自带、零第三方依赖);**设了 `VRA_PG_URL` 切 PostgreSQL**(pg 驱动懒加载,不配就不加载)。
- compose 默认自带 `db` 服务(postgres:17-alpine,数据卷 `pgdata`),并给应用设好 `VRA_PG_URL` 指向它 —— 容器路径开箱就是 pg。
- 库名 / 用户 / 密码在 `.env` 里改:`VRA_PG_USER` / `VRA_PG_PASSWORD` / `VRA_PG_DB`(默认 `vra` 是本机容器的投喂值,**真对外暴露前换强的**)。
- 想指自己的库:`.env` 里设完整的 `VRA_PG_URL`(优先于拼出来的地址),再把 compose 里的 `db` 服务与 `depends_on` 删掉。
- 迁移走 `schema_migrations` 表,两边同一套 SQL;**切后端不搬数据** —— 两边的 settings 各自独立(切过去等于安装级默认从头记,页面功能不受影响)。
- **怎么加一条新迁移**:往 `orchestrator/src/persist/db.ts` 的 `MIGRATIONS` 数组追加一条 `{version, sql}`;SQL 写成两种后端通用(占位符 SQLite `?` / PG `$1`,分后端由 `db.ts` 换);老库重开时自动补跑没见过的版本(记进 `schema_migrations`,幂等)。改完把 `VRA_PG_TEST_URL` 指向一个真库跑门控测试(`orchestrator/test/settings_db.test.ts`,断言版本逐条对上、重开不重复插)——没设变量时 pg 侧跳过,「没跑」不等于「过了」。
- systemd / 免安装包 / 本机开发路径不设 `VRA_PG_URL`,继续用 SQLite,不需要装任何数据库。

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
- 2026-12-10 第二轮(镜像加速参数 + compose 带 pg):
  - 带 `ARG NODE_IMAGE / NPM_REGISTRY / PIP_INDEX_URL / APT_MIRROR` 的 Dockerfile `docker build` 通过(参数全不给 = 官方默认源)。
  - compose `db` 服务(postgres:17-alpine)+ `VRA_PG_URL` 路径实测:迁移幂等、settings 写读、重开库都在真库上过(`VRA_PG_TEST_URL` 门控测试,见 `orchestrator/test/settings_db.test.ts`)。
- 构建分层:页面构建段(要**全源码树**——页面构建会读 `../orchestrator/src` 的模块)→ Python 依赖段(`requirements.txt`)→ orchestrator 依赖段(`package-lock.json`)→ 源码段。改了哪段就只重建哪段之后的层。
- Dockerfile 故意不带 `# syntax=docker/dockerfile:1`:BuildKit 会先从 docker.io 拉前端镜像(本机这条连接会被掐断),本文件只用内建语法就够。