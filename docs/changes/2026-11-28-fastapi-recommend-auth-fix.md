# 变更记录：修复 FastAPI → Node 推荐服务的服务间鉴权

## Goal（目标）
让服务端全局 CF 在官方 FastAPI 侧真正生效。上一轮 Node 推荐服务器加了
「缺 RECOMMEND_TOKEN 即 fail-fast + Bearer 鉴权」，但 `server/recommend.py`
的转发函数 `_call` 没有携带令牌 → 所有 daily/similar/refresh 都会被 Node 拒为 401，
服务端全局 CF 实际不可用。

## Principle（原理）
- 令牌只在环境变量 `RECOMMEND_TOKEN`，不下发客户端、不入配置文件（最小攻击面）。
- `_call` 构造请求时若配置了令牌则加 `Authorization: Bearer <token>` 头。
- 会员鉴权（license_key）与服务间令牌（RECOMMEND_TOKEN）职责分离：
  FastAPI 先用 `_entitlement` 校验会员身份，再用服务间令牌访问 Node。

## 验证（贴近生产真实环境，不造假过测）
- 真实起生产级 Node 二进制（带鉴权）+ FastAPI TestClient + sqlite 内存库造 4 个会员/同步文档。
- 4 个集成测试全绿：
  1. 未授权 401
  2. 非会员 token 401
  3. daily 全链路返回真实 CF 推荐 wy:3（证明令牌转发生效）
  4. refresh 端点 200
- **回归证据**：临时移除令牌转发后，测试 3 立刻失败（Node 502/401），恢复后全绿。
- 全量 vitest 670 测试绿，无回归。

## 部署
```bash
export RECOMMEND_TOKEN=<与 Node 服务器相同的强令牌>
export RECOMMENDER_URL=http://127.0.0.1:23332
# 在官方 FastAPI app 上：Recommend(db).install(app)
```
