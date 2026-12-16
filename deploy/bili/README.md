# Lyco B 站选曲与音频工具

独立站使用 Wrangler，入口为 worker.mjs。public 可以按原样部署到音乐站 /tools/bili/。音乐站网页播放器在在线歌曲自动换源全部失败时向 bili.lilyco42.top 发送歌名、主唱和时长，不附带音乐账号凭据。候选播放使用 B 站嵌入页，浏览器可能要求点击。音频进度仍归各自的播放器管理。

运行 `node test.mjs` 验证匹配。可用 `node refresh.mjs` 手动刷新公开候选快照，提交前请核查新增条目的歌名、歌手、版本和时长。上游失败时保留原文件。缓存点赞数随快照更新，无法确认上传者为版权方。搜索服务拒绝请求时，站点只使用已缓存的候选，其他视频可用 BV 号打开。

MP3 转换仅处理有权使用的本地文件，使用浏览器解码器和独立 Worker。public/lame.js 来自 @breezystack/lamejs 1.2.7 发布包 dist/lamejs.js，未修改，可单独替换。许可见 public/LICENSE-lame.txt。源码 https://www.npmjs.com/package/@breezystack/lamejs/v/1.2.7 。

分阶段部署音乐站时，在 apps/desktop 执行 `pnpm exec vite build --assetsDir bili-v1`。先上传资源并检查 CSS、入口和异步模块，再上传 index.html。保留上一个版本的资源以支持回退。
