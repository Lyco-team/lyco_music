# LX 音源目录同步

设置页自动收录 [pdone/lx-music-source](https://github.com/pdone/lx-music-source) 的活跃条目。客户端首次启动及运行期间每 6 小时检查一次，也可手动刷新。自动检查每 15 分钟判断一次是否到期。关闭定期同步后仍可手动操作。删除记录保存在当前设备，恢复后可重新同步。个人导入的音源独立保留。

## 目录和播放

- 从上游 CreateLatest.py 提取 VERSIONS，排除归档。按仓库与目录名去重，比较 Git blob 和内容摘要，单独显示 health-status 分支的探测结果。上游的健康标记不能证明特定歌曲能播放。
- Web 通过同源 GET /api/lx-catalog/pdone 获取元数据，边缘缓存 30 分钟并支持 ETag。上游不可用时保留已有目录。首次离线且能够访问本站时，服务端可返回带 stale 标记的内置快照。桌面客户端直接访问上游。
- 目录中的脚本默认禁用。静态检查不构成安全隔离。客户端只允许经人工审核并列入 reviewedHashes 的精确版本进入启用流程，还需用户确认，加载前重新校验 SHA-256。发现内容变更需重新审核。当前没有批准的上游脚本。
- 现有脚本运行器通过 Function 执行，遮蔽部分全局变量，不能用来隔离不可信代码。不要把自动下载的代码直接交给它。同步接口不分发脚本源码。

## 构建和验证

在仓库根目录运行以下命令。生成快照只读上游 Git 中的文件，不运行其代码。更新快照前确认目标提交，检查元数据差异。
```sh
pnpm exec esbuild deploy/lx-catalog/seed.mjs --bundle --platform=node --format=esm --outfile=/tmp/lyco-seed.mjs
node /tmp/lyco-seed.mjs /path/to/lx-music-source >deploy/lx-catalog/seed.json
pnpm exec esbuild deploy/lx-catalog/worker.js --bundle --format=esm --platform=browser --outfile=/tmp/lx-worker.mjs
pnpm exec vitest run tests/lx-repo-sync.test.ts tests/lx-catalog-worker.test.ts
```
将打包的 Worker 模块放在音乐站 Worker 的 src 目录，入口在通用账号路由之前将上述固定路径交给 catalog(request)。只接受 GET，忽略查询参数。部署时保留站点其他绑定和静态资源。
