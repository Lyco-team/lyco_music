# Lyco Music 客户端统一登录

手机沿用设备码，桌面沿用回环地址与 PKCE，客户端无需保存主站密码。授权从现有 lain42.top OAuth 入口开始，经过 Lilyco 主站验证，返回浏览器后还要本人确认。设备码与桌面授权请求使用独立的 10 分钟会话。

- 墨页签发方的 music_native 回调固定为 https://lain42.top/studio/api/oauth/lilyco/callback 。
- 音乐 Worker 的 install-native.mjs 在已有的音乐服务中注册 /api/account/native 。它使用独立客户端兑换一次性授权码，并验证已有会员关联。没有关联的用户可以登录。旧会员只需在音乐网页上关联一次，在客户端重新授权即可刷新关联。
- 在 studio-billing 中先备份数据库和 oauth_server.py，在测试副本执行 `patch -p1 < oauth.patch`，将 lilyco_native.py 与 oauth_server.py 放在同一目录。使用服务环境执行 `python3 test_native.py`，测试使用独立的临时 SQLite 和模拟签发方。服务启动时自动建表。
- 启用 lyco-music-resolver 并检查 https://lain42.top/musicapi/health 以及已关联账号的只读会员状态。解析器停机时，用户可能仍能登录，但无法查询权益。

原有正数用户编号保留给旧账本。新授权使用独立音乐资料，在 OAuth 表中以负数标记，只返回音乐权益。关联依据签发方的稳定 ID 和经过校验的会员引用。未设置跨站通用 Cookie，不会按用户名或邮箱合并账号。
