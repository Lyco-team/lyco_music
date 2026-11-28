# 变更记录：修复本地冷启动推荐永远为空（真实浏览器实测发现）

## Goal（目标）
本机实测时发现：桌面首页「每日推荐」在只有本地曲库（未登录会员）时**永远是空的**，
即使有收藏/歌单数据。这与「本地兜底，推荐永不空白」的设计承诺矛盾。

## Principle（原理）

### 排查链条（逐层排除，不猜）
1. HTTP 层：curl 实测服务端全局 CF 正常（ALICE→wy:3）→ 排除算法/服务端
2. 浏览器 Vue 状态实测：Home 的 `recommendItems` 为空、`library.snapshot()` 为空
3. 插桩 `library.load().then(...)` 实测：`fav=2` → 排除「load 没读到 localStorage」
4. 隔离测试引擎：单用户 5 首收藏、无跨用户共现 → `recommend()` 返回 `[]`
   → **根因定位：nano-recommender 的 item-based CF 需要跨用户共现信号，
   单用户本地库无共现，hybrid/most-rated 也无候选，必然空。**

### 修复（两层）
1. **引擎层** `packages/recommender/src/engine.ts`：
   - `load()` 记录每个用户正向互动过的 itemId
   - `recommend()` / `similar()` 在 CF 为空时追加**内容兜底**：
     按用户喜欢的歌手/标签（及种子曲元数据）从 `meta` 召回未听过的同类曲目
2. **客户端层** `packages/core/src/recommend/client.ts`：
   - `RecommendSource` 新增 `playlistItems`：歌单曲目作为本地候选池
   - 原因：favorites+history 既是 meta 又是 seen，内容兜底「无米下锅」；
     歌单里未被收藏/播放的曲目是天然候选
   - 桌面/移动/播放器相似推荐三处调用方都传入歌单曲目
3. **首屏响应式竞态修复** `apps/desktop/src/lib/sync.ts`：
   - `useSync()` 首次调用时主动 `library.load().then(pull)`，
     避免 load 的 emit 早于 watch 注册导致 ref 永远空
4. `refresh()` / `refreshPlaylists()` 改为 `await library.load()` + 读 `library.snapshot()`
   （以数据源为准，不依赖 Vue ref 的 pull 时机）

### 测试铁律（真实环境验证，不造假过测）
- 新增 2 个引擎测试：单用户稀疏库内容兜底、相似歌曲内容兜底
- 全量 672 测试绿，recommender/core/desktop/mobile 全 typecheck 干净
- **真实浏览器实测**（ego-browser + Vite dev server + seed 页预置本地库）：
  首页「每日推荐」显示 3 首真实推荐（稻香/青花瓷/听妈妈的话），
  理由「和你喜欢的「周杰伦」同类」，策略 `content-based` —— 修复前为空，修复后正常。
- 清理了测试用的临时 seed 页与插桩代码。
