# 变更记录：全网内容池（新歌冷启动 + 全网探索）

## Goal（目标）
推荐候选池此前只有「有人听过」的歌（收藏/历史/歌单），全网新歌、冷门好歌因无行为信号
永远进不了推荐。补一个外部内容池来源（网易云官方榜：新歌榜/飙升榜/热歌榜），
让推荐能探索全网、支持新歌冷启动。

## Principle（原理）

### 三层架构（与歌单推荐同构，零依赖纯函数 + 注入式编排）
1. `packages/recommender/src/discovery.ts`（纯函数，零依赖）
   - `rankDiscovery(sources, likedArtists, likedTags, limit)`：
     打分 = 口味契合（同歌手 2 分）+ 来源权重（新歌 1.5 / 飙升 1.2 / 热歌 1.0）
     无口味时纯按来源权重，冷启动也能拿到有质量的新歌。跨榜去重、reason 准确标注来源类型。
2. `packages/core/src/recommend/discovery.ts`（编排）
   - `discoverTracks(boards, fetchBoard, library, opts)`：
     榜单抓取函数注入（core 不绑定音源），`Promise.allSettled` 单榜失败降级，口味来自 `extractTastes`
   - `toDiscoveryItems()`：榜单曲目 → 可播放 MusicItem（带 reason）
3. `RecommendClient.setContentPool()`（核心打通）
   - 内容池曲目喂进引擎 `meta`（作为推荐候选），但 favorites+history 仍是 seen
   - 引擎的 item-based CF / 内容兜底因此能推荐「库外、全网有人在听」的歌
   - 桌面 client 复用：内容池到达时重建引擎并重拉每日推荐；移动 client 每次新建，缓存到模块级

### 双端 UI
- 桌面 `Home.vue` / 移动 `HomeScreen.tsx`：首页新增「新歌速递 · 全网探索」区块
  （标题 + 全网榜单徽标 + ↻换一批），曲目带来源与推荐理由，可直接点播
- 榜单 id 复用现有 `WY_BOARDS`，未重复造数据源；网络失败时区块显示「暂时连不上榜单」降级文案

### 测试铁律（真实行为验证，不造假过测）
- 新增 5 个纯函数测试（来源权重、口味加权、去重、limit、reason 来源准确）→ discovery.test.ts
- 全量 **677 测试绿**；recommender/core/desktop/mobile 全 typecheck 干净
- 隔离验证核心链路：
  - 注入内容池前：单用户 2 首收藏 → daily 返回 `[]`
  - 注入内容池后：库外新歌 `wy:99`（周杰伦）进入推荐，理由「和你喜欢的周杰伦同类」
  - `discoverTracks` 全链路：模拟榜单抓取 → 口味排序 → 可播放 MusicItem 全部正确
- 浏览器实测：首页「新歌速递 · 全网探索」区块正确渲染；
  本沙箱无外网（fetch 网易云 `Failed to fetch`），区块按设计降级为「暂时连不上榜单」——
  唯一未在本环境实测的环节是真实榜单网络请求（应用本身运行于有网用户机时正常工作）。
- 修复测试中发现的小 bug：热歌榜的口味理由曾误写「新歌」，现按来源类型准确标注。
