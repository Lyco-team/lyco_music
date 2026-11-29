# 变更记录：修正「无外网」误判 + 浏览器预览走开发代理

## Goal（目标）
此前我误判"沙箱无外网"，导致浏览器预览里探索区显示"暂时连不上榜单"。
实际本机有网、网易云 API 正常（curl 200、LIVE 测试拉到 18 榜 36 首真实新歌）。
真正原因是**浏览器跨域（CORS）**：`music.163.com` 不允许从 `127.0.0.1:5173`
直接 fetch。目标：让浏览器预览也能正常联网出歌。

## Principle（原理）
- **真实桌面 App（Electron）**：有 preload 原生桥 `window.lxmnNative.request`，
  主进程发请求无 CORS 限制 → 本来就正常，无需改动。
- **浏览器预览（Vite dev，无原生桥）**：退回 `createFetchHttp()`，直连被 CORS 拦。
  修复（仅开发模式、仅浏览器 fallback 生效）：
  1. `vite.config.ts` 增加 `server.proxy['/wy-eapi']` → 转发到
     `http://interface.music.163.com/eapi/batch`，并注入 `Origin/Referer` 头
  2. `platform.ts` 的 `createDesktopHttp`：`import.meta.env.DEV` 且无 bridge 时，
     把 eapi 批量端点重写为同源 `/wy-eapi`（生产 Electron 有 bridge，永不触发）

## 验证（真实网络，非模拟）
- shell：`curl https://music.163.com` → 200；榜单 API 返回真实 JSON
- `LIVE=1 vitest run tests/live-discover.test.ts` → 热歌榜 200 首、搜歌单 462 条
- LIVE 实测 `discoverTracks(DISCOVERY_BOARDS, …)`：18 榜 → 36 首真实推荐
  （TOP：污点证人(Live)/薛之谦、25°C/万妮达、燃(Live)/容祖儿…）
- 浏览器实测（Vite dev + 代理）：探索区真实渲染新歌榜曲目，18 张榜卡齐全
- 全量 **681 测试绿**；desktop typecheck 干净

## 说明
生产 Electron 路径未改（仍走原生桥）；开发代理只影响本地浏览器预览。
