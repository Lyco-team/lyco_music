# 上游 LX 音源目录同步与安全审核机制 (`pdone/lx-music-source`)

## 目标（Goal）

为 Lyco Music 提供面向 [`https://github.com/pdone/lx-music-source`](https://github.com/pdone/lx-music-source) 的**首次导入 + 定期增量同步 + 手动刷新**能力，自动收录并去重上游活跃音源目录，展示来源、版本、上游探测状态与合规审核结论，并在全链路严格执行零执行收录、哈希固定、凭据隔离与许可合规红线。

## 上游核实结果（2026-12-13）

- **目标仓库**：`pdone/lx-music-source`（默认分支 `main`，HEAD `2792bff9`，无 GitHub Releases）。
- **真实更新渠道**：
  1. `main` 分支 `CreateLatest.py`（`VERSIONS` 字典维护 17 个活跃源）；
  2. GitHub Git Trees API（`git/trees/main?recursive=1`，支持 `If-None-Match` ETag 与文件级 `blobSha` 增量比对）；
  3. `main/<slug>/latest.js`（仅用于静态提取 `@name`/`@version`/`@author`/`@license`、计算 SHA-256 与合规扫描，绝不执行）；
  4. `health-status` 独立数据分支 `health-state.json`（每日 01:00 CST 自动探测并更新各源 `可用 / 异常 / 失效` 状态）；
  5. `archive/` 目录（`ikun`、`sixyin`）已归档，同步时自动排除。
- **许可与合规边界**：
  - 仓库根目录无 `LICENSE` 文件（`licenseInfo: null`），因此 Lyco Music 与 Cloudflare Worker **不打包、不镜像、不分发**任何上游第三方脚本源码，仅同步目录元数据与哈希。
  - 17 个活跃脚本中：4 个在头部声明 `@license MIT`（`hyw`、`jiexiang`、`qingliang`、`xinglan`），1 个声明非商用学习提示（`xinghai`），12 个未声明开源许可；且存在 5 个混淆脚本、3 个酷我车机 OEM 伪装脚本、1 个 HTTP 303 远端指令转发脚本，以及全部 17 个均指向非官方第三方解析中转或缺少清晰可商用许可。
  - 因此当前默认**目录收录 17 个、上游探针可用 12 个、合规自动启用 0 个**，全部条目默认禁用并附带精确拦截原因。

## 架构与实现原理（Design & Why）

1. **纯 JS SHA-256（`packages/core/src/crypto/hash.ts`）**：
   - 新增全平台 `sha256Bytes` / `sha256Hex`，不依赖 DOM `crypto.subtle` 或 `node:crypto`，保证桌面、Web、React Native 与测试环境逐字节一致。
2. **零执行静态审核器（`packages/core/src/sources/lxscript/audit.ts`）**：
   - 解析头部注释标签与许可类型，检测混淆代码、动态 `eval`/`Function`、车机 OEM 伪装、远端 303 指令请求、硬编码中转密钥、非官方第三方中转域名、敏感存储/Cookie 访问与缺失 OSI 许可。
3. **增量目录同步状态机（`packages/core/src/sources/lxscript/repo-sync.ts`）**：
   - 规范化去重键 `pdone:<slug>` + 规范化 `rawUrl`；
   - 支持 ETag 304 与单文件 `blobSha` 增量缓存；
   - **失败/离线回退**：任何网络或解析错误均完整保留上次可用快照并标注 `usingSnapshotFallback`；
   - **尊重用户删除与自有源**：删除条目写入 `deletedIds` 墓碑表，后续同步绝不复活；用户自有源独立存放于 `user-sources.ts`，永不覆盖或篡改；
   - **哈希固定与变更重审**：仅合规条目允许在核对当前 SHA-256 后显式启用；上游内容一旦变化（哪怕 1 字节），立即自动禁用并转为 `needs-re-review`。
4. **隔离沙箱加固（`packages/core/src/sources/lxscript/runtime.ts`、`pool.ts`）**：
   - 加载前强校验 `expectedSha256`，失配直接拒绝执行；
   - 遮蔽 `document`、`localStorage`、`sessionStorage`、`indexedDB`、`fetch`、`XMLHttpRequest`、`WebSocket`、`process`、`require`、`Function` 等宿主全局对象；
   - 外发 HTTP 仅放行 `http/https`，剥离 `Cookie` / `Authorization` / `X-Auth-Token` 等凭据请求头并强制 `credentials: 'omit'`。
5. **桌面/Web 集成与只读元数据代理**：
   - `apps/desktop/src/lib/lx-repo-sync.ts` 在启动时执行首次导入与每 6 小时定期增量同步，并向 `source-pool.ts` 仅注入已审核且哈希匹配的脚本；
   - `apps/desktop/src/components/settings/LxRepoSyncPanel.vue` 在设置页展示来源、版本、上游状态、合规状态、禁用/删除与手动刷新（支持完整中/繁/英/韩四语国际化）；
   - `lyco-music-live` 提供可选只读元数据接口 `GET /api/lx-catalog/pdone`（边缘缓存、支持 `If-None-Match`、仅返回元数据与 SHA-256，绝不分发脚本源码）。
