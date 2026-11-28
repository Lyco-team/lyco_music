# 变更记录：播放器「相似推荐」接入推荐引擎

## Goal（目标）
把桌面播放器写死的「歌名+歌手搜一遍」相似推荐，换成真正的推荐引擎结果
（item-based CF + 内容相似度），实现抖音式「越听越准」的连播体验。

## Principle（原理）

### 架构缺口与解法
推荐引擎返回的是 `itemId`（source:songmid），但播放器需要可播放的 `MusicItem`
（封面/歌名/播放信息）。音源只有 `musicSearch(keyword)`，没有「按 ID 取详情」。
解法：**推荐结果自携带元数据** + **三级 fallback 解析器**。

### 强类型契约变更
`RecommendResult` 扩展可选字段：`title` / `artist` / `source` / `songId`
（rule-of-4 例外：API 契约 DTO，字段由推荐解释需求决定）。

`RecommendClient.toItems(results, resolver?)` 改为 async，三级 fallback：
1. 本地曲目索引命中 → 直接用（含封面/播放信息）
2. 注入的 resolver（用 title/artist 去音源搜索解析）
3. 用推荐元数据构造最小可播放项（音源按需取流）

### 零信任与异常 Fallback
- 单个 resolver 抛错 → core 内部捕获降级，不影响整批（不吞错也不崩溃）
- 无任何元数据的推荐项 → 不产出幻影项（宁缺毋滥）
- 桌面 resolver：player.search；移动 resolver：多音源并发搜索

### 测试铁律
新增 5 个测试覆盖三级 fallback + resolver 抛错 + 无元数据边界，
全量 659 测试绿，4 工程 typecheck 干净。
