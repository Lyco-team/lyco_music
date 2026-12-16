# Lyco 本机歌曲匹配

音乐站的 /tools/bili/ 和独立站都只需提供 public 里的静态文件。用户在搜索页输入歌名和歌手，或粘贴含 BV 号的链接。浏览器挑选视频并显示版本详情。选中视频的公开音轨由本机 yt-dlp 获取，FFmpeg 转换成 192 kbps MP3，支持 MediaSource 的网页可流式播放，转码完成后提供完整 MP3 保存。仅处理有权使用的内容。匹配结果可能是用户投稿，不能保证来自唱片公司。

## Linux 本机安装

需要 Node.js 22 以上、curl、yt-dlp、带 libmp3lame 的 FFmpeg 和用户级 systemd。进入 deploy/bili 后执行以下命令。

```sh
install -Dm644 client/lyco-bili.mjs ~/.local/share/lyco-bili/lyco-bili.mjs
cp -a public ~/.local/share/lyco-bili/
install -Dm644 client/lyco-bili.service ~/.config/systemd/user/lyco-bili.service
systemctl --user daemon-reload
systemctl --user enable --now lyco-bili.service
```

本机入口 http://127.0.0.1:17643/ 。停止并取消登录自启可执行 `systemctl --user disable --now lyco-bili.service`。更新本机代码后重启此服务。只接受本机入口、音乐站和工具站的 JSON 请求。搜索与音轨下载不使用浏览器登录信息。转换临时文件在请求结束时清理，最近两首音频在进程内复用十分钟，停止服务会释放缓存。

## 音乐站

到 https://music.lilyco42.top/tools/bili/ 展开「本机设置与来源说明」，勾选自动匹配。选项只在该浏览器的音乐站生效。浏览器可能提示授予本地网络访问权限。默认仅在其他版本失败后请求本机。勾选「优先本机匹配」后，每次播放都先在本机搜索。支持 MediaSource 的浏览器可边转码边播放，其他浏览器等待完整 MP3。曲目切换时取消旧请求，播放仍检查原账户权限。未开启本机选项的浏览器不请求本机服务。

本地文件批量转换继续使用浏览器解码与独立 Worker。public/lame.js 来自 @breezystack/lamejs 1.2.7 发布包 dist/lamejs.js，未修改，可单独替换。许可见 public/LICENSE-lame.txt。源码 https://www.npmjs.com/package/@breezystack/lamejs/v/1.2.7 。

运行 `node test.mjs` 验证筛选规则。上游暂时不可用时只用本地已有的匹配记录。可用 `node refresh.mjs` 更新公开候选快照，提交前请核查版本与时长。独立站通过 Wrangler 发布静态文件。音乐站还需复制 public 内容至 /tools/bili/。在 apps/desktop 里使用 `pnpm exec vite build --assetsDir direct-v2` 构建，先部署资源，再部署 index.html。
