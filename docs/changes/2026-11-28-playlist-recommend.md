# 变更记录：歌单推荐算法（口味驱动，替换写死列表）

## Goal（目标）
首页「推荐歌单」以前是写死的 9 个名字（华语流行精选/轻音乐助眠…），
移动端点卡片只是拿词去搜歌曲，封面靠搜歌凑。本轮让**歌单推荐随用户口味真实变化**，
与单曲「每日推荐」「相似推荐」一起构成完整的个性化体系。

## Principle（原理）

### 数据源（已选定）
- 口味来源：用户本地曲库（收藏 + 历史）的歌手频次，playCount 提升权重
- 候选来源：网易云歌单搜索 `/api/cloudsearch/pc` type=1000（`searchWyPlaylists`）
- 服务端单曲 CF 已有；歌单是内容对象无 CF 矩阵，走「口味匹配 + 热度」重排

### 分层（模块化硬边界）
1. `packages/recommender/src/playlist.ts`（零依赖纯函数，可单测，双端共享）
   - `extractTastes`：歌手频次 → 带权重的口味关键词
   - `rankPlaylists`：候选歌单按「口味匹配 0.7 + 相对热度 0.3」重排，
     创建者窗口打散，不足按分数补齐（永不空白）
2. `packages/core/src/recommend/playlists.ts`（编排层）
   - `recommendPlaylists`：口味关键词并发搜歌单 → 按 id 去重 → 重排
   - 搜索函数**注入**（core 不绑定音源），单关键词失败降级，全失败返回空（不造假数据）
   - 冷启动用兜底关键词（华语流行/轻音乐/治愈/摇滚）
3. 桌面 `apps/desktop/src/lib/recommend.ts` + `Home.vue`：注入 `searchWyPlaylists`，
   展示真实封面与播放量，空/失败回退静态列表；刷新按钮重拉
4. 移动 `apps/mobile/src/recommend.ts` + `HomeScreen.tsx`：同款编排，封面用真实歌单封面

### 四原则与零信任
- 函数参数 ≤4：`recommendPlaylists(library, search, opts)`、`rankPlaylists(candidates, tastes, limit, opts)`
- 类型字段：DTO 例外已注明理由（`PlaylistCandidate` 兼容 `WyPlaylistBrief` 避免反向依赖）
- 异常 fallback：搜索全失败返回空由 UI 兜底；单个失败不影响整批；打散不足补齐

### 测试铁律（不造假过测）
- 新增 11 个歌单推荐测试：口味提取、匹配优先、冷启动热度、创建者打散、补齐、空候选、
  并发去重、单关键词失败降级、全失败返空、冷启动兜底
- 测试真抓到一个 bug：多样性打散的 `?? -1` 默认值导致首次出现误判被跳过，已修复
- parity 测试的 `v-for` 断言随变量重命名同步更新（需求已确认变更，非削弱断言）
- 全量 670 测试绿，recommender/core/server/desktop/mobile 全 typecheck 干净

## 运行效果
首页歌单来自真实搜索，按用户口味排序，显示真实封面与「匹配你喜欢的「周杰伦」」理由。
收藏/历史变化自动重拉；无网络/无口味时回退静态列表，首页永不空白。
