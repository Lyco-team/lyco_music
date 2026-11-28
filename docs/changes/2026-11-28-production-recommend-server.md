# 变更记录：生产级推荐服务器（lyco_dev 规范）

## Goal（目标）
把可用原型 `server/recommend-server.mjs` 重构成商业级独立后端：
零信任强类型输入、配置零硬编码、结构化错误、模块硬边界、优雅退出、可独立部署。
不换技术栈（保持 TS 以共享 `packages/recommender` 内核，避免复制算法）。

## Principle（原理）

### 架构（≤4×4 目录，前后端硬隔离）
```
server/
├── recommend.py            # FastAPI 侧转发（官方服务）
├── vendor/                 # zod(MIT) / smol-toml(BSD-3) 成熟库，不重造轮子
└── recommender/            # 生产级独立二进制
    ├── config/             # recommend.toml 外置配置
    ├── config.ts           # 强类型配置加载（zod 校验，缺字段启动即失败）
    ├── dto.ts              # 零信任 DTO（拒绝未声明字段，严格类型/边界）
    ├── errors.ts           # 结构化错误（错误码 + 上下文 + 修复提示）
    ├── handler.ts          # 薄路由（DTO 校验 → service，无业务逻辑）
    ├── index.ts            # 进程入口（注入 + 优雅退出 + fail-fast）
    └── build.sh            # 编译 + 拷贝依赖 → 自包含产物
```

### 六铁律落地
1. **稳定性/零信任**：所有 HTTP 入参过 zod DTO；`RECOMMEND_TOKEN` 缺失直接拒绝启动；
   错误统一 `RecommendError`（code/message/hint/status），不吞错、不泄露堆栈。
2. **可维护性/四原则**：函数参数 ≤4（依赖注入用 options 对象）；领域类型字段收敛；
   业务参数全在 TOML；配置/文档随提交。
3. **模块化**：内核 `packages/recommender` 零依赖、不反向依赖 server；
   server 只做数据处理，不画 UI；算法参数由 config 注入，代码零硬编码。
4. **ROI**：复用 zod/smol-toml 成熟生态；算法内核零重复（双端 + 服务端共享）。
5. **安全性**：Bearer 白名单；refresh 体积上限；limit 上限裁决；未声明字段拒绝；
   令牌只在环境变量、不入配置文件。
6. **生态复用**：TOML 解析器与 schema 校验器都选 MIT/BSD，许可证干净（拒绝 AGPL 传染）。

### 异常 Fallback
- 配置非法 → 启动阶段 CONFIG_INVALID，进程起不来。
- DTO 非法 → 400 BAD_REQUEST，带具体字段路径。
- 令牌错误 → 401 UNAUTHORIZED。
- 请求体超限 → 413 PAYLOAD_TOO_LARGE。
- 未知端点/方法 → 404/405。
- 未知异常 → 500 INTERNAL，客户端不泄露堆栈。

### 验证（不造假过测）
- 654 测试全绿（新增 15 个生产级端到端：鉴权/DTO/业务/边界/配置）。
- 4 个工程 tsc/vue-tsc 全干净。
- 生产二进制真实启动 + curl 实测：refresh 注入 3 文档 → ALICE 推荐出 wy:3；
  无令牌 401、有令牌 200、缺令牌启动 fail-fast —— 均实测确认。

## 运行
```
bash server/recommender/build.sh
RECOMMEND_TOKEN=<强令牌> node server/recommender/dist/recommender/index.js
```
