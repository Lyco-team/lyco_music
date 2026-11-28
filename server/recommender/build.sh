#!/usr/bin/env bash
# 构建生产级推荐服务器：tsc 编译 TS → 拷贝运行时依赖与配置 → 产物自包含可运行。
# 用法：bash server/recommender/build.sh && node server/recommender/dist/recommender/index.js
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

npx tsc -p server/recommender/tsconfig.json

DIST="$ROOT/server/recommender/dist"
# vendor（zod / smol-toml，BSD/MIT 协议，随包分发保留 LICENSE）
mkdir -p "$DIST/vendor"
cp -R "$ROOT/server/vendor/zod" "$DIST/vendor/"
cp -R "$ROOT/server/vendor/smol-toml" "$DIST/vendor/"
# 外置配置：默认配置随产物分发，运维可用 RECOMMEND_CONFIG 覆盖
mkdir -p "$DIST/recommender/config"
cp "$ROOT/server/recommender/config/recommend.toml" "$DIST/recommender/config/"

echo "built: $DIST/recommender/index.js"
