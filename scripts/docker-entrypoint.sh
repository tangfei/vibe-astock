#!/bin/sh
# 容器入口:幂等初始化(.local 目录骨架 + config.json;python 取 /app/.venv)→ 交给 startup.ts。
# init.ts 对已存在的用户配置一律不改,重复执行安全。
# exec 让 startup.ts 成为 PID 1:docker stop 的 SIGTERM 由它直接处理,页面与 API 一起收。
set -eu
node "$(dirname "$0")/check-node.mjs"
node /app/orchestrator/src/init.ts --python "${VRA_PYTHON:-/app/.venv/bin/python}"
exec node /app/orchestrator/src/startup.ts "$@"