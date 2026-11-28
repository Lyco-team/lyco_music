# 推荐系统 —— 网易云 / 抖音式个性化推荐

> 状态：已实现并落地到桌面端 + 移动端首页「每日推荐 · 为你而选」。
> 验证：639 个测试全绿（含 12 个推荐引擎/HTTP 端到端测试）。

## 它解决什么

原来的首页 7 张频道卡和「相似推荐」全是写死的关键词跳搜索页（`热门` / `华语流行` …），
跟用户口味毫无关系。现在首页第一行是真实的个性化推荐，收藏/听歌后会自动变化，
播放器的相似推荐也换成基于协同过滤 + 内容相似度的结果。

## 架构（召回 → 排序 → 重排，借鉴 fun-rec 的三层框架）

```
桌面端 / 移动端  ──同步收藏/播放记录──▶  同步数据库 (sync_documents)
      │                                          │
      │ 每日推荐请求                              │ 聚合所有用户的口味
      ▼                                          ▼
RecommendClient (packages/core)  ◀──HTTP──  RecommendService (server)
  ├─ 登录会员：服务端全局协同过滤               └─ packages/recommender
  └─ 未登录/断网：本地同款引擎兜底                  ├─ item-based CF（网易云式）
                                                  ├─ user-based CF
                                                  ├─ 内容相似度兜底
                                                  ├─ 时间衰减（抖音式：越近越重）
                                                  └─ 多样性打散 + 可解释理由
```

- **多路召回**：item-based CF + 冷启动热门兜底 + 内容相似度
- **排序**：时间衰减加权（半衰期 45 天）+ CF 得分
- **重排**：同歌手/同标签不连续刷屏（避免信息茧房）+ 推荐理由

## 为什么这样选型（build-vs-buy）

| 候选 | 结论 | 原因 |
|---|---|---|
| `@fizm/nano-recommender` (MIT) | ✅ 内联采用 | 零运行时依赖、TS 类型、CF + 内容兜底齐全，实测包内无 WASM 二进制 |
| `datawhalechina/fun-rec` (7.5k★) | 📖 仅作设计参考 | 入门教程、Python 栈、**无 license**（不可进 Apache-2.0 项目）；其「召回→排序→重排」三层框架被借鉴 |
| `recommendtf` | ❌ | 强依赖 TensorFlow.js，对本地播放器过重 |
| 网易云官方推荐 API | ❌ | 依赖用户网易云 cookie，不稳定且非自有能力 |

算法内核源码来自 `Fizm00/Lightweight-Recommendation-Engine` (MIT)，
版权声明见 `packages/recommender/LICENSE-nano-recommender`。

## 服务端接入

**官方服务器**（lain42.top）：`server/recommend.py` 提供
- `GET /api/recommend/daily?limit=20`（Bearer 鉴权）
- `GET /api/recommend/similar?seed=<source:songmid>&limit=12`
- `POST /api/recommend/refresh`

需配置 `RECOMMENDER_URL` 指向 Node 推荐服务，并在 FastAPI 启动时
`Recommend(db).install(app)`。

**自建部署（生产级，推荐）**：按 lyco_dev 规范重构的独立二进制
```bash
# 1. 构建（编译 TS + 拷贝运行时依赖与配置）
bash server/recommender/build.sh
# 2. 启动（令牌来自环境变量，不入配置文件）
RECOMMEND_TOKEN=<强令牌> node server/recommender/dist/recommender/index.js
# 3. 用 RECOMMEND_CONFIG 可覆盖默认配置路径
```
配置全在 `server/recommender/config/recommend.toml`（半衰期/权重/TTL/上限），
缺令牌或缺配置项启动即失败（fail-fast）。

**旧版原型**：`server/recommend-server.mjs` 仍可用（零依赖单文件），
但生产请用上面的生产级版本。

## 关键文件

- `packages/recommender/src/engine.ts` — 核心算法（时间衰减 / CF / 多样性打散）
- `packages/recommender/src/service.ts` — 多用户文档聚合
- `packages/core/src/recommend/client.ts` — 双端共享客户端（服务端优先 + 本地兜底）
- `apps/desktop/src/lib/recommend.ts` + `views/Home.vue` — 桌面端接入
- `apps/mobile/src/recommend.ts` + `screens/HomeScreen.tsx` — 移动端接入
- `tests/recommender.test.ts` / `tests/recommend-server.test.ts` — 测试

## 可解释性

每条推荐带 `reason`（如 "Because you liked item wy:2"）与 `strategy`
（`item-based` / `popular`），UI 上直接展示，让推荐「说得清为什么」。
