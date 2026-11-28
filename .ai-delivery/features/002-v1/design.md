# DeonGame 对战游戏大厅技术方案

> 依据：意图第 2 版（G1 已确认，含 Q1–Q5、R1–R5）、规格 `spec.md`（FR-*、H-01～H-19、AC-1～AC-19）。本交付没有 `g2Decisions`，项目还没有系统现状（`.ai-delivery/system-current.md` 不存在），仓库中除交付文档与 `README.md` 外没有代码，因此本方案即项目的初始架构。
> 本文件只写架构层面的决定；单个服务内部的模块、函数与文件由编码在本文“Component 边界与项目结构”给出的目录结构内自行决定。

## 技术上下文（Technical Context）

### 已由文档或已确认输入写明的事实（直接引用，不做实验）

| 编号 | 事实 | 出处 |
|---|---|---|
| K-1 | 编码、测试执行环境预装 Node 22、Playwright 与 Chromium；应用可在 Pod 内 `localhost` 启动并用 Playwright 驱动 Chromium | `runtime/agent-pod.md` |
| K-2 | 每个服务镜像按 `Dockerfile` 构建，镜像用户必须是非 root 数值 UID；测试环境对外服务经平台 HTTPS 网关访问，TLS 在网关终止后以 HTTP 转发到服务 `port` | `runtime/candidate.md` |
| K-3 | 依赖经 `AIDH_DEP_{N}_*` 注入，应用只从这些变量读取依赖配置；容器依赖必须非 root 运行，持久存储根目录不归该用户所有，程序要求独占目录时用子目录 | `runtime/dependency-declaration.md` |
| K-4 | 开发者命令执行时注入依赖 `dev` 实例的 `AIDH_DEP_*`，不需要也不应设计“无依赖”运行模式 | `runtime/candidate.md` |
| K-5 | 产品没有响应时限、并发人数、可用率要求；对局不设每步限时；断线时对局保留等待返回 | `spec.md`“性能、可靠性与其他质量边界”、FR-R04、FR-R05 |
| K-6 | 暗子身份（翻开前）、他人手牌与未发公共牌（摊牌前）、弃牌者手牌不得出现在玩家设备收到的数据中 | `spec.md` FR-C04、FR-C21、FR-P12、FR-P13，AC-15（R3） |
| K-7 | pino 支持 `formatters.level` 把级别输出为文字标签（例如 `"level":"error"`） | pino 官方文档 API “formatters” 一节 |
| K-8 | Node 18 起 `http.Server.requestTimeout` 默认 300 秒、`headersTimeout` 默认 60 秒，服务端不会主动掐断 20 秒的长轮询请求 | Node.js 官方文档 `http` 模块 `server.requestTimeout` |

### 不确定项（会改变决定的技术事实）

| 编号 | 不确定项 | 结论 | 证据 |
|---|---|---|---|
| U-1 | postgres 官方镜像能否以非 root 数值 UID 运行、镜像中的非 root UID/GID 是多少、数据目录需要怎样设置（决定依赖声明的 `runAs`、`env.PGDATA` 与 `storage.path`） | 能。`postgres:16-alpine` 内置用户 `postgres` 的 UID/GID 为 70/70；入口脚本在非 root 时只创建并 `chmod 700` `$PGDATA`，不切换用户；因挂载根目录属主不是 70，`PGDATA` 设为挂载路径下的子目录 `pgdata`。设置 `POSTGRES_PASSWORD` 时 `host` 连接使用 `password_encryption` 对应的方式（PG 16 默认 `scram-sha-256`） | 实验 E-1（读取镜像源码） |
| U-2 | 平台 HTTPS 网关是否支持 WebSocket 升级、SSE 不缓冲，以及长连接的空闲超时是多少（决定实时推送方式） | 平台文档没有写明，本会话无法访问测试环境网关，**作为待验证假设 A-1**。方案选择不依赖该答案的做法：只用普通 HTTP 请求的长轮询（单次最多等待 20 秒，任何错误或超时立即重发），在任何能转发普通 HTTP 请求的网关下都能工作；网关超时短于 20 秒只会让请求更频繁，不影响正确性（见 TD-004） | `runtime/candidate.md` 未写明；开放决策 A-1 |
| U-3 | 项目要用的 npm 包当前版本（决定锁定的主版本） | fastify 5.x、@fastify/static 11.x、pg 8.x、pino 10.x、react 19.x、vite 8.x、vitest 5.x；@playwright/test 与执行环境预装的 Playwright 版本一致（编码时以 `npx playwright --version` 为准，本会话的环境未预装，见 TD-003） | 实验 E-2 |

没有为其他事实做实验：牌型比较、揭棋走法、边池分配都是本项目自己实现的规则，正确性由单元测试保证，不属于不确定项。

## 治理与技术约束

| 约束 | 出处 | 设计响应 |
|---|---|---|
| 保持已批准的业务意图和范围 | 宪章“产品与架构” | 只实现规格 FR-* 与 H-*；“建议，未纳入”的内容一律不做 |
| 优先选择最简单架构 | 宪章“产品与架构” | 单个服务（一个进程同时提供网页、接口与对局逻辑）+ 一个 PostgreSQL；不引入消息队列、缓存、多服务（TD-001、TD-002） |
| 凭据留在服务端；验证输入；least privilege；不记录 secret 或客户内容 | 宪章“安全与隐私” | 会话令牌 HttpOnly Cookie；密码 scrypt 哈希；数据库凭据只从 `AIDH_DEP_GAME_DB_*` 读取；所有接口入参做模式校验；日志不写密码、令牌、Cookie、请求体（TD-008、“安全”一节） |
| 外部 integration 要针对真实测试服务测试，Mock 不能替代 | 宪章“测试与质量” | 唯一外部依赖是 PostgreSQL；集成测试与端到端测试都连 `dev` 实例（真实库），不用内存库替代（“可测性约定”） |
| 每项用户可见能力都要有可独立执行的验收场景 | 宪章“测试与质量” | 可测性约定给出全部公开观察点、无障碍名称与造数入口，使 AC-1～AC-19 都能在测试环境公开入口上验证 |
| 隐藏信息不发到玩家设备 | AC-15（R3） | 服务端权威：对局状态只在服务端保存，按观看者生成“视图”，视图生成函数是唯一出口（TD-006） |
| 项目已有 CI、部署脚本、基础设施 | 仓库现状 | 仓库没有，不新增 CI；部署只按 `docs/deployment.json` |

## 架构概览（Architecture）

```
浏览器（电脑 / 手机，React 单页应用）
   │  HTTPS（平台网关终止 TLS）
   ▼
服务 web（Node 22 + TypeScript + Fastify，单实例，端口 8080）
   ├─ 静态网页（构建后的 SPA）           GET /、/assets/*
   ├─ 接口 /api/*（JSON）               账号、大厅、房间、对局操作
   ├─ 长轮询 GET /api/lobby、/api/rooms/{id}/state?sinceVersion=&waitMs=
   ├─ 房间与对局引擎（内存，服务端权威）  象棋盲棋规则 / 德州扑克规则 / 电脑玩家
   └─ 结算（对局结束时一次事务写库）
   │  TCP 5432（凭据来自 AIDH_DEP_GAME_DB_*）
   ▼
依赖 game-db（PostgreSQL 16，平台以容器运行）
   users / sessions / schema_migrations
```

- **服务端权威**：所有对局状态（棋盘、暗子身份、牌堆、手牌、底池）只在服务进程内存中；客户端只发“意图”（走哪一步、做什么动作），服务端校验后改变状态，再按每个观看者生成各自的视图返回。
- **持久化范围**：账号、会话、积分、筹码余额写 PostgreSQL；房间与进行中的对局只在内存（见 TD-002 与“SLO、限制”一节）。
- **实时同步**：每个房间和大厅各有一个单调递增的 `version`；客户端用长轮询带上已知版本号等待变化（TD-004）。

## 技术决策与替代方案

| 决策 ID | 选择 | 理由 | 已考虑替代方案 | 证据 | 来源 |
|---|---|---|---|---|---|
| TD-001 | 单个服务 `web`：一个 Node 22 进程同时提供 SPA 静态文件、`/api` 接口与对局引擎；单实例运行 | 需求没有规模要求；一个进程内保存房间状态，联机同步不需要跨进程消息，最简单 | 前后端分两个服务（多一次部署与跨域处理，无收益）；对局引擎单独成服务（需要服务间协议，无收益） | K-5；宪章“最简单架构” | FR-W01、SC-001 |
| TD-002 | 房间与进行中的对局只保存在服务进程内存；账号、会话、积分、筹码余额保存在 PostgreSQL；结算在对局（一局象棋或一手德扑）结束时以一个数据库事务写入 | 断线保留（FR-R04）只要求客户端断开后服务端状态仍在，内存即可满足；对局每步写库会显著增加复杂度而没有已批准的可用性要求 | 每次状态变化把对局快照写库（可在服务重启后恢复对局，复杂度高，需求未要求）；Redis 保存对局（多一个依赖） | K-5；FR-R04、FR-R05 | FR-R04、FR-S05、FR-P16 |
| TD-003 | 技术栈：TypeScript（严格模式）；后端 Fastify 5 + `pg` 8 + pino 日志；前端 React 19 + Vite；单元与集成测试 Vitest；端到端测试 @playwright/test（与执行环境预装版本一致）；ESLint + `tsc --noEmit` 做静态检查；单个 npm 包（根目录一个 `package.json`），`package-lock.json` 提交入库 | 执行环境预装 Node 22 与 Playwright；一种语言覆盖前后端与规则代码，规则代码可被前端复用来显示可走位置（前端只用于提示，最终以服务端校验为准） | Java/.NET 后端（前后端两种语言、规则无法共享）；Next.js（SSR 对本应用无收益） | K-1；实验 E-2 | FR-W01 |
| TD-004 | 实时同步用 **长轮询**：`GET …?sinceVersion=N&waitMs=W`，版本号大于 N 时立即返回，否则最多挂起 W 毫秒（上限 20000，客户端默认 20000）后返回当前视图；客户端收到响应或遇到错误后立即（错误时 1 秒后）重发。对局操作走普通 `POST`，响应中直接带最新视图 | 平台网关对 WebSocket / SSE 的支持与超时未写明（U-2），长轮询只依赖普通 HTTP 请求，在任何网关下都能工作；产品没有时延指标，长轮询的变化送达时延与推送相当（服务端在变化时立即答复挂起的请求） | WebSocket（网关支持未知，A-1）；SSE（可能被网关缓冲，A-1）；固定间隔轮询（时延与请求量都更差） | U-2、K-8 | FR-L03、FR-C12、FR-P06 |
| TD-005 | 会话：登录成功后生成 32 字节随机令牌，放 `HttpOnly; SameSite=Lax; Path=/` Cookie `dg_session`（请求经 HTTPS 时加 `Secure`，按 `X-Forwarded-Proto` 判断）；库中只存令牌的 SHA-256；每个用户只保留一个会话，新登录删除旧会话（H-16）；会话不设过期时间，退出登录时删除 | 凭据留在服务端（宪章）；HttpOnly 防脚本读取；单会话即 H-16 | JWT（无法让旧会话失效，H-16 做不到）；内存会话（服务重启全部掉线） | 宪章“安全与隐私”；spec H-16 | FR-A04～FR-A06、H-16 |
| TD-006 | 隐藏信息：对局状态对象从不直接序列化给客户端；每个房间提供唯一的“视图生成”出口，按观看者身份裁剪：象棋暗子只给出位置与 `positionType`；德扑只给本人手牌，摊牌时只公开参与摊牌者的手牌，弃牌者手牌永不下发，牌堆与未发公共牌永不下发；电脑玩家的决策也只使用其自身视角的视图 | 满足 AC-15；集中在一个出口，方便单元测试逐字段断言“不含” | 前端隐藏（违反 R3） | K-6 | FR-C04、FR-C05、FR-C21、FR-P12、FR-P13、FR-P19 |
| TD-007 | 随机：洗棋与洗牌用 `crypto.randomInt` 做 Fisher–Yates；电脑玩家的随机选择用同一来源。测试需要固定局面时，用“发牌控制”（TD-012） | 密码学随机源避免可预测；每局独立打乱即满足 FR-C03 | `Math.random`（可预测性较差，无必要） | Node.js 官方文档 `crypto.randomInt` | FR-C02、FR-C03、FR-P04 |
| TD-008 | 密码用 Node 内置 `crypto.scrypt`（N=16384, r=8, p=1, 16 字节盐, 64 字节输出）哈希，存为 `scrypt$N$r$p$salt$hash`（base64）；比较用 `timingSafeEqual` | 不需要原生扩展（bcrypt/argon2 需编译），镜像构建更简单 | bcrypt、argon2（需原生编译） | Node.js 官方文档 `crypto.scrypt` | FR-A01、FR-A04 |
| TD-009 | 数据库迁移：服务启动时按文件名顺序执行 `server/migrations/*.sql` 中未执行过的脚本，记录在 `schema_migrations`，执行期间持有 `pg_advisory_lock`；迁移失败则进程退出（健康检查失败，部署失败） | 不引入迁移工具；部署即迁移，测试环境每次部署都自动建表 | Flyway/Knex 迁移工具（多依赖） | — | “领域与数据模型” |
| TD-010 | 连接 PostgreSQL：从 `AIDH_DEP_GAME_DB_ADDRESS`（`主机:端口`）、`_DATABASE`、`_USERNAME`、`_PASSWORD` 组装连接；只实现 `AIDH_DEP_GAME_DB_AUTH_MODE=credential`，取值不是 `credential` 时启动失败并写出错误日志；可选环境变量 `DB_SCHEMA`（默认 `public`）设置连接的 `search_path`，供测试隔离使用 | 依赖只能从注入变量读取（K-3）；`DB_SCHEMA` 让多个测试进程共享 `dev` 实例而互不干扰 | 连接串环境变量（平台不注入） | K-3、K-4 | — |
| TD-011 | 电脑对手：象棋电脑在自己视角的全部合法走法中，优先选择能吃子的走法（按被吃子已知价值从高到低，暗子按 3 计），否则随机选一步；德扑电脑玩家：能过牌则过牌，需跟注时跟注（剩余上桌筹码不足时全下），从不主动下注或加注、从不弃牌。电脑每次行动前等待 `BOT_DELAY_MS`（默认 600 毫秒） | 需求只要求“走法合法”“合法行动”，不承诺棋力（意图假设）；被动的电脑玩家使每手牌都能打到结束，行为可预期，便于验收 | 象棋搜索引擎（极大极小搜索，复杂度高，不在要求内）；德扑带随机加注的策略（行为不可预期） | spec FR-C19、FR-P19、意图假设 | FR-C19、FR-P19、AC-9、AC-18 |
| TD-012 | **发牌控制**（为可测性增加的能力，见“可测性约定 · 随机性控制”）：创建象棋房间、德扑房主开始牌局时，请求可带 `dealControl` 指定暗子布局或牌堆顺序；只有请求头 `X-Deal-Control-Key` 与应用机密 `AIDH_SECRET_DEAL_CONTROL_KEY` 相同才生效，机密未提供时该能力整体关闭（带了 `dealControl` 一律返回 403） | 揭棋暗子身份与牌序随机，AC-7（翻开的士/象过河）、AC-8（将死）、AC-11（平分底池）、AC-16（边池）在随机局面下无法确定地构造，独立测试必须能指定局面；用机密把门，玩家拿不到，不影响公平性 | 不提供，靠反复开局碰运气（测试不可重复）；固定随机种子的环境变量（同一环境所有对局都相同，且平台部署声明不能为服务设置环境变量）；只用单元测试覆盖（AC-7、AC-16 可以在公开入口验证，按规则应由测试脚本验证） | `runtime/independent-test.md`“引用开发者检查”；`runtime/dependency-declaration.md` 顶层 `secrets` | AC-7、AC-8、AC-11、AC-16 |
| TD-013 | 日志：pino 输出 JSON 行到 stdout，`level` 用文字标签（`info`/`warn`/`error`/`fatal`），消息字段 `msg`；请求日志只写方法、路由模板、状态码、用时与用户编号，不写请求体、Cookie、令牌；未捕获异常与未处理的 Promise 拒绝由进程级处理函数以 `fatal` 记录后退出 | 部署声明的错误日志识别规则按这一写法声明（`operations.errorLogRules`）；宪章禁止记录 secret 与客户内容 | 纯文本日志（规则只能用正则，误报多） | K-7 | 宪章“安全与隐私” |
| TD-014 | 前端路由：`/login`、`/register`、`/lobby`、`/rooms/{roomId}`；SPA 由服务对未知的非 `/api` 路径返回 `index.html`；界面全部中文，布局自适应（棋盘与牌桌在 360px 宽的手机屏幕上可完整显示与点击） | 网页覆盖电脑与手机（Q4）；直接访问大厅或房间路径时由前端调用 `/api/me` 判断未登录并跳转 `/login`（FR-A05） | 原生 App（Q4 已决定网页） | spec FR-W01、FR-W02 | FR-A05、FR-W01、FR-W02、AC-19 |

## 技术先后依赖

- 迁移脚本（`users`、`sessions` 表）必须先于账号接口与集成测试可用，因为服务启动时执行迁移，表不存在时账号接口与结算都无法工作。
- 共享的规则代码（象棋走法判定、德扑牌型比较与边池计算）必须先于对局接口、电脑玩家与前端的可走位置提示，因为三者都调用同一份规则代码，规则不定，接口的错误码（`ILLEGAL_MOVE`、`ILLEGAL_ACTION`）与电脑的走法都无法确定。
- 视图生成出口（TD-006）必须先于任何对局状态的对外接口与长轮询，因为接口只能经它输出状态；先有接口再补裁剪会出现泄露隐藏信息的中间版本。
- 会话与 `requireAuth`（未登录返回 401）必须先于大厅、房间、对局接口，因为这些接口都依赖当前用户身份判断“是否在房间中”“是否轮到我”。
- `docs/dependencies.json` 中的 `game-db` 依赖经人选定并探测通过，必须先于编码运行开发者命令，因为集成测试与端到端测试连接真实的 `dev` 实例（K-4）。
- 应用机密 `DEAL_CONTROL_KEY` 的 `test` 值由技术负责人在项目机密中提供，必须先于独立测试执行依赖发牌控制的场景，因为机密未提供时发牌控制整体关闭（TD-012）。

## 领域与数据模型

### 持久化（PostgreSQL，`game-db`）

**`users`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | `bigint generated always as identity` | 主键 | 用户编号 |
| `username` | `text` | `unique`，`not null`，长度 1～20（`check`） | 按原样区分大小写（H-01）；保存前不做大小写转换，去掉首尾空白后为空视为未填写 |
| `password_hash` | `text` | `not null` | `scrypt$N$r$p$salt$hash`（TD-008） |
| `score` | `integer` | `not null default 1000`，`check (score >= 0)` | 象棋积分（FR-A07、FR-S03） |
| `chips` | `bigint` | `not null default 1000` | 德扑筹码余额，可为负，无下限（H-02、FR-P17） |
| `created_at` | `timestamptz` | `not null default now()` | |

**`sessions`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `token_hash` | `bytea` | 主键 | 会话令牌的 SHA-256 |
| `user_id` | `bigint` | `not null unique`，外键 `users(id) on delete cascade` | 每用户一条（H-16） |
| `created_at` | `timestamptz` | `not null default now()` | |

**`schema_migrations`**：`name text primary key`、`applied_at timestamptz not null default now()`（TD-009）。

结算写法（服务内部，写在这里是因为它决定数据不变量）：

- 象棋一局结束：一个事务内对每位真人玩家执行 `update users set score = greatest(score + $delta, 0) where id = $id`，`$delta` ∈ {+10, −10, 0}；电脑没有记录（FR-S01～FR-S03、FR-S06）。
- 德扑一手结束：一个事务内对每位真人参与者执行 `update users set chips = chips + $net where id = $id`（FR-P10、FR-P21）。
- 同一局 / 同一手只结算一次：内存中的对局对象有“已结算”标记，结算事务成功后置位；事务失败时记录 `error` 日志并重试 3 次（间隔 1 秒），仍失败则保留对局结果在界面上并记录 `error`（运维按错误日志规则发现）。

### 内存中的领域对象（不持久化）

- **房间 Room**：`id`（UUID v4）、`game`（`xiangqi` / `poker`）、`mode`（象棋 `pvp` / `pve`；德扑为 `null`）、`hostUserId`、`seats`、`capacity`（象棋 2，德扑 9）、`status`、`version`、`createdAt`。房间无真人时立即删除（H-07）。
- **用户位置索引**：`userId → roomId`，保证一名用户同时只在一个房间（H-06），并用于重新登录后回到对局（FR-R04）。
- **象棋对局**：90 个交叉点上的棋子（`side`、`trueType`、`revealed`、`originPos`）、行棋方、求和请求、被吃棋子列表、上一步、结果。
- **德扑牌局**：座位（真人或电脑）、庄家位、本手牌堆（服务端私有）、每位参与者的手牌、本手剩余上桌筹码（每手开始为 1000，FR-P03）、各轮投入、底池与边池、行动顺序、上一手结果。

### 坐标与编码（接口与界面共用）

- **象棋坐标**：ICCS 记法，列 `a`～`i`（从红方左手边起），行 `0`～`9`（红方底线为 0），例如红帅开局在 `e0`、黑将在 `e9`。
- **棋子类型**：`rook` 车、`horse` 马、`elephant` 相/象、`advisor` 仕/士、`king` 帅/将、`cannon` 炮、`pawn` 兵/卒；`side`：`red` / `black`。
- **位置类型**（`positionType`，H-19）：按正常开局摆法：`a0/i0` 车、`b0/h0` 马、`c0/g0` 相、`d0/f0` 仕、`b2/h2` 炮、`a3/c3/e3/g3/i3` 兵；黑方对称（`a9/i9` 车、`b9/h9` 马、`c9/g9` 象、`d9/f9` 士、`b7/h7` 炮、`a6/c6/e6/g6/i6` 卒）。
- **扑克牌**：两字符，点数 `2-9TJQKA` + 花色 `s h d c`，例如 `As`、`Td`、`7c`。

## Component 边界与项目结构

单个 npm 包，目录一级结构（目录内的文件与模块划分由编码决定）：

| 目录 | 职责 | 边界 |
|---|---|---|
| `shared/` | 与运行环境无关的纯规则代码：象棋盲棋走法与将军判定、德扑下注轮流程、牌型比较、主池/边池计算；接口的类型定义（请求、响应、视图） | 不访问网络、数据库、时间与随机源（随机由调用方传入），因此可被前端与服务端共用，并可被单元测试穷举 |
| `server/` | Fastify 应用：账号与会话、大厅与房间、对局编排（调用 `shared/` 规则）、电脑玩家、视图生成（TD-006）、长轮询、结算、迁移、日志 | 唯一访问数据库与随机源的地方；对外只有“Interface 与契约”一节列出的接口 |
| `server/migrations/` | 按序号命名的 SQL 迁移脚本（TD-009） | 只增不改 |
| `web/` | React SPA：登录、注册、大厅、象棋房间、德扑房间页面 | 只调用 `/api`；只用于显示与提示，合法性以服务端为准 |
| `tests/unit/` | Vitest 单元测试（`shared/` 规则、视图裁剪、密码哈希） | 不连数据库 |
| `tests/integration/` | Vitest 集成测试：在进程内启动服务（随机端口），连 `game-db` 的 `dev` 实例，经 HTTP 调用接口 | 每个测试文件使用自己的 schema（见“可测性约定”） |
| `e2e/` | Playwright 端到端用例：启动构建好的服务，驱动 Chromium（含手机视口） | 不写进部署声明 |
| `docs/` | `dependencies.json`、`deployment.json`、`probes/`（技术方案产出，编码不修改） | — |
| 根目录 | `package.json`、`package-lock.json`、`tsconfig*.json`、`vite.config.ts`、`playwright.config.ts`、ESLint 配置、`Dockerfile`、`.dockerignore` | `Dockerfile` 多阶段：`node:22-alpine` 中 `npm ci` 与 `npm run build`，运行阶段只带生产依赖与构建产物，`USER 10001`，`EXPOSE 8080`，`CMD ["node","dist/server/main.js"]` |

npm 脚本名称（开发者命令与部署声明引用，编码必须提供）：`lint`、`typecheck`、`build`、`test:unit`、`test:integration`、`test:e2e`、`start`。

## 数据流、状态、并发与生命周期

### 并发模型

- 服务是单进程单实例，房间状态的所有修改都在 Node 事件循环中同步完成（规则计算不含 `await`）；同一房间的两个操作不会交错，不需要锁。
- 结算写库是异步的：对局对象先在内存中进入“已结束”并递增 `version`（玩家立即看到结果），再写库；写库期间该房间不接受新对局开始（德扑下一手要等结算完成后才开始），避免同一用户的两次结算乱序。
- 长轮询：每个房间与大厅维护挂起请求列表；`version` 变化时立即逐个以各自的视图答复；客户端断开时移除。

### 房间与对局状态（公开观察点见“可测性约定”）

象棋房间 `status`：

```
waiting（pvp 只有 1 名玩家）──第 2 名玩家加入──▶ playing ──将死/困毙/认输/离开/同意求和──▶ finished
pve：创建即 playing
finished：双方都离开后房间删除；任一方可点击“离开”回大厅（finished 时离开不再结算）
```

- `playing` 中的子状态：`turn`（`red`/`black`），`drawOffer`（`null` 或提出方 `red`/`black`）。`drawOffer` 不为 `null` 时 **双方都不能走棋**（走棋返回 `409 DRAW_OFFER_PENDING`），只能由对方回应同意或拒绝，提出方也可以认输或离开；拒绝后 `drawOffer` 回到 `null`，`turn` 不变（AC-14）。
- 电脑行棋：轮到电脑时 `botThinking=true`，等待 `BOT_DELAY_MS` 后走棋并置回 `false`。电脑收到求和立即拒绝（H-09）。
- 走棋判定（FR-C06～FR-C11、H-10、H-19）：暗子只会位于其开局位置（暗子一动即翻开），按位置类型的正常走法与正常限制移动（仕位暗子只能走九宫内的斜线一格，相位暗子走田字并受塞象眼限制，兵位暗子向前一格）；明子按真实身份移动，翻开的士、象不受九宫与河界限制，将帅限九宫，兵过河后可横走；“将军”的攻击范围对暗子按位置类型、对明子按真实身份计算；走完后本方将帅被将军或将帅照面的走法不合法。这样合法走法集合只依赖公开信息，前端提示与服务端判定一致。
- 走完一步：若移动的是暗子，立即翻开（`revealed=true`）；若吃掉的是暗子，被吃子在被吃列表中以真实身份公开（FR-C05）；然后判断对方是否有合法走法：没有则结束，对方在被将军时为 `checkmate`，否则为 `stalemate`，均为对方负（FR-C14）。

德扑房间 `handStatus`：

```
waiting（参与者 < 2，或 ≥ 2 但房主尚未开始第一手）──房主 start──▶ in-hand ──一手结束──▶ result
result ──结算完成且 POKER_NEXT_HAND_DELAY_MS（默认 5000 毫秒）后，参与者 ≥ 2──▶ in-hand（自动下一手，H-11）
result ──参与者 < 2──▶ waiting（之后需房主再次 start）
```

- `in-hand` 中的 `street`：`preflop` → `flop` → `turn` → `river` → `showdown`；`toActSeat` 为当前应行动的座位，无人需要行动时为 `null`：未弃牌者都已全下（或只有一人未全下且已跟平）时，服务端直接发完剩余公共牌并摊牌；只剩一名未弃牌者时该手立即结束、不发剩余公共牌、不亮牌（FR-P08）。
- 中途加入的玩家 `inHand=false`，下一手开始参与（H-13）；电脑玩家只能在 `waiting`/`result` 时由房主添加或移除（H-14）。
- 一手牌中离开 = 若轮到或未轮到都立即视为弃牌并离开座位，已投入的筹码留在底池（FR-R02），该手结束时其净输赢照常计入其账户余额；离开后若只剩一名未弃牌者，该手立即结束。
- 庄家位每手按座位号顺时针移到下一位参与者；两人时庄家下小盲且翻牌前先行动（H-18）；平分零头给庄家位顺时针最靠前的赢家（H-12）。
- 下注规则（FR-P05、FR-P07）：每手每人上桌 1000；`bet`/`raise` 的 `amount` 为本轮下注“到”的总额；最小下注为大盲 20；最小加注增量为本轮上一次完整加注的增量（不少于大盲）；不足最小加注的全下不重新开放已行动玩家的加注权（正常无限注规则）；任何金额不得超过本人本手剩余上桌筹码。

### 生命周期

- 登录：`/api/me` 返回 `currentRoomId`；前端有 `currentRoomId` 时直接进入该房间（FR-R04、H-16）。
- 断线：服务端不检测连接，客户端停止长轮询不改变任何状态（FR-R04、FR-R05）。
- 退出登录：删除会话，不离开房间（对局保留，与断线相同；重新登录回到对局）。
- 服务重启：内存中的房间与对局全部丢失，账号、积分、筹码与会话保留；重新登录后 `currentRoomId=null` 回到大厅（见“SLO、限制”）。

## Interface 与契约（Contract）

### 通用约定

- 所有接口位于服务 `web` 的 `/api` 下，请求与响应为 `application/json; charset=utf-8`。接口契约以本节为准；编码同时在 `shared/` 中提供同名的 TypeScript 类型（不另写 OpenAPI 文件）。
- 身份：Cookie `dg_session`（TD-005）。除 `POST /api/auth/register`、`POST /api/auth/login`、`GET /healthz` 外，所有接口在未登录或会话失效时返回 `401 UNAUTHENTICATED`。
- 修改状态的请求（`POST`/`DELETE`）要求请求头 `Content-Type: application/json`（无请求体时发 `{}`），否则返回 `415`，用于防止跨站表单提交。
- 错误响应统一为：`{"error": {"code": "<错误码>", "message": "<中文提示>", "field": "<出错字段，可选>", "details": {可选的附加字段}}}`。界面显示 `message`。
- 输入校验失败统一 `400 VALIDATION_ERROR`（`field` 指出字段）。未知路由 `404 NOT_FOUND`。未预期的服务端错误 `500 INTERNAL_ERROR`（同时写 `error` 日志）。

| 错误码 | HTTP | 含义 / 界面提示 |
|---|---|---|
| `VALIDATION_ERROR` | 400 | 字段为空、长度或格式不合法（`message` 例如“请输入用户名”“请输入密码”“用户名不能超过 20 个字符”） |
| `UNAUTHENTICATED` | 401 | 未登录 |
| `INVALID_CREDENTIALS` | 401 | “用户名或密码错误”（H-04） |
| `USERNAME_TAKEN` | 409 | “用户名已被占用” |
| `DEAL_CONTROL_FORBIDDEN` | 403 | 带了 `dealControl` 但发牌控制未开启或密钥不符（TD-012） |
| `NOT_HOST` | 403 | 只有房主可以执行 |
| `NOT_IN_ROOM` | 403 | 不在该房间 |
| `ROOM_NOT_JOINABLE` | 403 | 和电脑对战的象棋房间不能加入（H-05） |
| `ROOM_NOT_FOUND` | 404 | “房间不存在或已关闭” |
| `ROOM_FULL` | 409 | “房间已满” |
| `ALREADY_IN_ROOM` | 409 | “请先离开当前房间”（`details.roomId` 给出当前房间） |
| `NOT_YOUR_TURN` | 409 | “还没轮到你” |
| `GAME_NOT_ACTIVE` | 409 | 对局未开始或已结束 |
| `DRAW_OFFER_PENDING` | 409 | 有待回应的求和，不能走棋或重复提出 |
| `NO_DRAW_OFFER` | 409 | 没有可回应的求和（或回应的是自己提出的） |
| `ILLEGAL_MOVE` | 422 | “不符合走法”，棋盘不变 |
| `HAND_IN_PROGRESS` | 409 | 一手牌进行中，不能开始 / 添加或移除电脑 |
| `NOT_ENOUGH_PLAYERS` | 409 | 参与者不足 2 |
| `ILLEGAL_ACTION` | 422 | 当前不能做该动作（例如有注时过牌） |
| `INVALID_AMOUNT` | 422 | 下注额低于最小额或超过剩余上桌筹码 |

### 健康检查

- `GET /healthz` → `200 {"status":"ok"}`（进程运行且 `select 1` 在 2 秒内成功），否则 `503 {"status":"unavailable"}`。

### 账号

| 接口 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `POST /api/auth/register` | `{"username": string, "password": string}` | `201 {"user": User}`；**不登录**，不设置 Cookie（规格行为模型：注册成功后用同一组用户名密码登录） | `VALIDATION_ERROR`（`field`=`username`/`password`；空、用户名超过 20 字符、密码超过 128 字符）、`USERNAME_TAKEN` |
| `POST /api/auth/login` | `{"username": string, "password": string}` | `200 {"user": User, "currentRoomId": string\|null}`，设置 Cookie；删除该用户此前的会话（H-16） | `VALIDATION_ERROR`、`INVALID_CREDENTIALS` |
| `POST /api/auth/logout` | `{}` | `204`，清除 Cookie，删除会话 | `UNAUTHENTICATED` |
| `GET /api/me` | — | `200 {"user": User, "currentRoomId": string\|null}` | `UNAUTHENTICATED` |

`User` = `{"id": number, "username": string, "score": number, "chips": number}`（`chips` 可为负）。

### 大厅与房间

| 接口 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `GET /api/lobby?sinceVersion=&waitMs=` | 查询参数均可选；`waitMs` 0～20000（默认 0） | `200 {"version": number, "rooms": RoomSummary[]}` | — |
| `POST /api/rooms` | `{"game": "xiangqi", "mode": "pvp"\|"pve", "dealControl"?: XiangqiDealControl}` 或 `{"game": "poker"}` | `201 {"roomId": string, "state": RoomView}`，创建者入座；象棋 `pve` 立即开局（玩家执红，FR-C18、H-08） | `VALIDATION_ERROR`、`ALREADY_IN_ROOM`、`DEAL_CONTROL_FORBIDDEN` |
| `POST /api/rooms/{roomId}/join` | `{}` | `200 {"state": RoomView}`；象棋第 2 人加入即开局（加入者执黑） | `ROOM_NOT_FOUND`、`ROOM_FULL`、`ROOM_NOT_JOINABLE`、`ALREADY_IN_ROOM`（已在本房间时返回 `200` 当前视图，幂等） |
| `POST /api/rooms/{roomId}/leave` | `{}` | `200 {"result": LeaveResult}`；象棋 `playing` 中离开 = 认输（FR-R01），德扑一手中离开 = 弃牌（FR-R02） | `ROOM_NOT_FOUND`、`NOT_IN_ROOM` |
| `GET /api/rooms/{roomId}/state?sinceVersion=&waitMs=` | 同大厅 | `200 RoomView`（按当前用户裁剪） | `ROOM_NOT_FOUND`、`NOT_IN_ROOM` |

- `RoomSummary` = `{"roomId", "game": "xiangqi"|"poker", "mode": "pvp"|null, "playerCount": number, "capacity": number, "status": string, "hostUsername": string}`；`playerCount` 含电脑玩家（FR-L05）；列表只含未满、可加入的房间：象棋只列 `pvp` 且 `status=waiting`，德扑列出 `playerCount < 9` 的房间（FR-L03、FR-L06）。
- `LeaveResult` = `{"forfeited": boolean, "folded": boolean}`。
- `RoomView` 公共字段：`{"roomId", "game", "mode", "version": number, "hostUsername", "capacity", "players": [{"seat": number, "username": string, "isBot": boolean}], "me": {"username", "seat": number}}`，再按游戏附加 `xiangqi` 或 `poker` 字段。

### 象棋对局

`RoomView.xiangqi`：

```
{
  "status": "waiting" | "playing" | "finished",
  "mySide": "red" | "black",
  "red":   {"username": string, "isBot": boolean} | null,
  "black": {"username": string, "isBot": boolean} | null,
  "turn": "red" | "black",
  "drawOffer": "red" | "black" | null,
  "botThinking": boolean,
  "lastDrawDeclined": boolean,
  "inCheck": "red" | "black" | null,
  "pieces": [ {"pos": "e0", "side": "red", "revealed": true,  "type": "king"},
              {"pos": "b0", "side": "red", "revealed": false, "positionType": "horse"} ],   // 暗子没有 type 字段
  "captured": [ {"side": "black", "type": "cannon", "wasHidden": true} ],
  "lastMove": {"from": "b0", "to": "c2", "revealedType": "advisor" | null, "capturedType": string | null} | null,
  "legalMoves": [ {"from": "b0", "to": "c2"} ],    // 只在 status=playing、轮到我、无 drawOffer 时非空
  "moveCount": number,
  "result": {"winner": "red" | "black" | null, "reason": "checkmate" | "stalemate" | "resign" | "leave" | "draw",
             "scoreChanges": [{"username": string, "delta": number, "score": number}]} | null
}
```

**不变量（AC-15）**：任何视图中，`revealed=false` 的棋子都不带 `type`，视图其他字段（含 `lastMove`、`legalMoves`）也不出现未翻开暗子的真实身份。`scoreChanges` 只含真人玩家，`score` 为结算后的积分（结算完成前不出现 `result.scoreChanges`）。

| 接口 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `POST /api/rooms/{roomId}/xiangqi/move` | `{"from": "b0", "to": "c2"}` | `200 RoomView` | `NOT_IN_ROOM`、`GAME_NOT_ACTIVE`、`NOT_YOUR_TURN`、`DRAW_OFFER_PENDING`、`ILLEGAL_MOVE`、`VALIDATION_ERROR`（坐标格式） |
| `POST /api/rooms/{roomId}/xiangqi/resign` | `{}` | `200 RoomView`（`result.reason=resign`） | `NOT_IN_ROOM`、`GAME_NOT_ACTIVE` |
| `POST /api/rooms/{roomId}/xiangqi/draw-offer` | `{}` | `200 RoomView`（`drawOffer`=我方；对电脑时电脑立即拒绝，返回的视图中 `drawOffer=null` 且 `lastDrawDeclined=true`） | `GAME_NOT_ACTIVE`、`DRAW_OFFER_PENDING` |
| `POST /api/rooms/{roomId}/xiangqi/draw-response` | `{"accept": boolean}` | `200 RoomView`（同意：`status=finished`、`result.reason=draw`、`winner=null`；拒绝：`drawOffer=null`） | `GAME_NOT_ACTIVE`、`NO_DRAW_OFFER` |

求和被拒后，视图字段 `lastDrawDeclined: boolean` 为 `true`，直到下一步棋走出为止（供提出方看到“对方拒绝求和”，FR-C15）。

`XiangqiDealControl`（TD-012）：`{"red": {"<pos>": "<type>", …15 项}, "black": {…15 项}}`，键为本方 15 个暗子开局位置，值为真实身份，每方身份数量必须与正常开局一致（车马相仕炮各 2、兵 5）；另可带 `"botSeed": number`（固定电脑随机选择）。不合规时 `400 VALIDATION_ERROR`。

### 德州扑克

`RoomView.poker`：

```
{
  "handStatus": "waiting" | "in-hand" | "result",
  "handNumber": number,                       // 本房间已开始的手数，从 1 起；未开始为 0
  "smallBlind": 10, "bigBlind": 20, "buyIn": 1000,
  "dealerSeat": number | null, "smallBlindSeat": number | null, "bigBlindSeat": number | null,
  "street": "preflop" | "flop" | "turn" | "river" | "showdown" | null,
  "board": ["As", "Td", "7c"],                 // 只含已发出的公共牌
  "seats": [ {
      "seat": number, "username": string, "isBot": boolean,
      "inHand": boolean,                       // 本手是否参与（中途加入为 false）
      "folded": boolean, "allIn": boolean,
      "stack": number,                         // 本手剩余上桌筹码（每手开始 1000）
      "betThisStreet": number, "totalCommitted": number,
      "lastAction": "fold" | "check" | "call" | "bet" | "raise" | "allin" | "sb" | "bb" | null,
      "holeCards": ["Ah", "Kd"] | null,        // 只有本人的、或摊牌时参与摊牌者的；其余一律 null
      "balance": number | null                 // 真人玩家的账户筹码余额（可负）；电脑为 null
  } ],
  "pots": [ {"amount": number, "eligibleSeats": [number]} ],   // 主池在前，其后为边池
  "toActSeat": number | null,
  "botThinking": boolean,
  "myActions": {                               // 只在轮到我时非 null
      "canFold": boolean, "canCheck": boolean, "canCall": boolean, "callAmount": number,
      "canBet": boolean, "canRaise": boolean, "minTo": number, "maxTo": number, "canAllIn": boolean
  } | null,
  "lastHand": {                                // 最近一手的结果，直到下一手结束前一直保留
      "handNumber": number,
      "board": [string],
      "showdown": [ {"seat": number, "username": string, "holeCards": [string], "handRank": string, "bestFive": [string]} ],
      "potResults": [ {"amount": number, "winners": [ {"seat": number, "username": string, "amount": number} ]} ],
      "net": [ {"seat": number, "username": string, "isBot": boolean, "net": number, "balance": number | null} ]
  } | null,
  "nextHandAt": string | null                  // handStatus=result 且将自动开始下一手时的 ISO 时间
}
```

`handRank` 取值：`high-card`、`pair`、`two-pair`、`three-of-a-kind`、`straight`、`flush`、`full-house`、`four-of-a-kind`、`straight-flush`（皇家同花顺归入 `straight-flush`）。

**不变量（AC-15）**：`handStatus=in-hand` 且 `street≠showdown` 时，除本人外所有座位 `holeCards=null`；任何时候已弃牌座位的 `holeCards` 只对本人非 null；视图与 `lastHand` 中不出现牌堆与未发公共牌；`lastHand.showdown` 只含参与摊牌者。`net` 之和为 0（FR-P10）。

| 接口 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `POST /api/rooms/{roomId}/poker/start` | `{"dealControl"?: PokerDealControl}` | `200 RoomView`（开始第一手，或 `waiting` 时重新开始） | `NOT_HOST`、`HAND_IN_PROGRESS`、`NOT_ENOUGH_PLAYERS`、`DEAL_CONTROL_FORBIDDEN` |
| `POST /api/rooms/{roomId}/poker/action` | `{"type": "fold"\|"check"\|"call"\|"bet"\|"raise"\|"allin", "amount"?: number}`；`bet`/`raise` 必须带 `amount`（本轮下注到的总额，整数） | `200 RoomView` | `NOT_IN_ROOM`、`GAME_NOT_ACTIVE`、`NOT_YOUR_TURN`、`ILLEGAL_ACTION`、`INVALID_AMOUNT`、`VALIDATION_ERROR` |
| `POST /api/rooms/{roomId}/poker/bots` | `{}` | `200 RoomView`（在最小空座位加入电脑，名称 `电脑1`、`电脑2`…） | `NOT_HOST`、`HAND_IN_PROGRESS`、`ROOM_FULL` |
| `DELETE /api/rooms/{roomId}/poker/bots/{seat}` | `{}` | `200 RoomView` | `NOT_HOST`、`HAND_IN_PROGRESS`、`VALIDATION_ERROR`（该座位不是电脑） |

`PokerDealControl`（TD-012）：`{"decks": [[52 张牌]…]}`，每项是一手牌的完整牌堆顺序（52 张不重复），从本次 `start` 开始的各手依次使用，用完后恢复随机。发牌顺序固定为：从庄家位后第一位参与者起按座位顺时针每人发第 1 张，再每人发第 2 张；然后翻牌 3 张、转牌 1 张、河牌 1 张（不烧牌）。即牌堆第 `k`（0 起）张：`k < 2n` 为手牌（`n` 为本手参与者数），`2n..2n+2` 为翻牌，`2n+3` 为转牌，`2n+4` 为河牌。

## 前端页面与无障碍约定

界面元素以下列 **角色 + 可见名称** 定位（测试按 `getByRole(role, {name})`，不按样式或结构）；名称均为中文可见文字或 `aria-label`：

| 页面 / 区域 | 角色 | 名称 | 说明 |
|---|---|---|---|
| 登录 `/login` | `textbox` | 用户名 | |
| | `textbox`（`input type=password`，以 label 关联） | 密码 | Playwright 用 `getByLabel('密码')` |
| | `button` | 登录 | |
| | `link` | 注册新账号 | |
| | `alert` | （错误或成功提示文字） | 显示接口 `error.message`；注册成功后在登录页显示“注册成功，请登录” |
| 注册 `/register` | `textbox` / label | 用户名 / 密码 | |
| | `button` | 注册 | |
| 大厅 `/lobby` | `region` | 我的信息 | 内含文字“用户名：{username}”；积分与筹码各是一个 `status` 元素，名称分别为“我的积分”“我的筹码”，文字为数值（负数带前导“-”，例如“-350”） |
| | `button` | 创建象棋联机房间 / 创建象棋人机房间 / 创建德州扑克房间 | |
| | `list` | 房间列表 | 每个 `listitem` 的可见文字含“中国象棋盲棋”或“德州扑克”、“{playerCount}/{capacity} 人”、“房主：{hostUsername}”；内含 `button` “加入” |
| | `button` | 退出登录 | |
| 象棋房间 `/rooms/{id}` | `grid` | 棋盘 | 90 个 `gridcell`，每格内一个 `button`，名称为 `"{pos} {描述}"`：空位“{pos} 空”，明子“{pos} 红车”/“{pos} 黑将”，暗子“{pos} 红方暗子”/“{pos} 黑方暗子”；选中的格 `aria-pressed=true` |
| | `status` | 对局状态 | 文字：“等待对手加入”“轮到你走棋”“轮到对方走棋”“电脑思考中”“对方提出求和”“对方拒绝了求和”“红方胜”“黑方胜”“和棋”及积分变化“积分 +10（1010）” |
| | `button` | 认输 / 提出求和 / 同意求和 / 拒绝求和 / 离开房间 | 同意、拒绝只在对方提出求和时出现 |
| | `list` | 被吃棋子 | |
| 德扑房间 | `region` | 牌桌 | 每个座位是名为“座位 {seat} {username}”的 `group`，内含筹码、本轮下注、手牌（牌面文字如“A♠”，背面为“暗牌”） |
| | `status` | 牌局状态 | “等待开始”“轮到你行动”“等待 {username} 行动”“本手结束”及结果文字 |
| | `button` | 开始 / 弃牌 / 过牌 / 跟注 {n} / 下注 / 加注 / 全下 / 添加电脑 / 移除电脑 / 离开房间 | 下注与加注金额用名为“金额”的 `spinbutton` 输入 |

前端只在服务端视图对应字段允许时启用按钮（例如 `myActions.canCheck`）；按钮禁用时仍显示（`disabled`）。

## 可测性约定

项目还没有系统现状，以下约定全部为本次新建。

### 接口契约与入口的位置

- 接口契约：本文件“Interface 与契约”一节（字段级）；代码中的同名类型在 `shared/` 下。
- 测试环境入口：服务 `web` 的 HTTPS 地址 `AIDH_SERVICE_WEB_URL`；网页与接口同源（`/` 与 `/api`）。
- 界面定位：本文件“前端页面与无障碍约定”一节的角色与名称。

### 公开观察点（产品有意改变行为的阶段）

测试脚本直接读取下列字段判断阶段，不靠等待时间或界面动画推断。接口读法：`GET /api/rooms/{roomId}/state`（可带 `sinceVersion` 与 `waitMs` 等待变化）；界面读法：对应的 `status` 元素文字。

| 观察点 | 读取位置 | 取值与含义 |
|---|---|---|
| 房间 / 对局版本 | `RoomView.version`、`GET /api/lobby` 的 `version` | 每次可见变化加 1；等待对方操作时用 `sinceVersion` 长轮询 |
| 象棋对局阶段 | `xiangqi.status` | `waiting`（等对手，不能走棋）、`playing`、`finished`（不能再走棋、认输、求和） |
| 轮到谁 | `xiangqi.turn`、`xiangqi.mySide` | 二者相同且 `drawOffer=null` 时我方可走棋 |
| 求和待回应 | `xiangqi.drawOffer` | `red`/`black`：双方都不能走棋，只有对方可回应；`null`：无 |
| 求和被拒 | `xiangqi.lastDrawDeclined` | `true`：最近一次求和被拒，直到下一步棋 |
| 电脑思考中 | `xiangqi.botThinking`、`poker.botThinking` | `true`：电脑将在约 `BOT_DELAY_MS` 后行动，此时玩家操作返回 `NOT_YOUR_TURN` |
| 可走步 | `xiangqi.legalMoves` | 服务端认可的全部合法走法（只在轮到我时非空） |
| 德扑牌局阶段 | `poker.handStatus` | `waiting`（不能行动，等房主开始）、`in-hand`、`result`（本手结束、显示结果；若 `nextHandAt` 非 null 则到时自动开始下一手） |
| 下注轮 | `poker.street` | `preflop`/`flop`/`turn`/`river`/`showdown`/`null` |
| 轮到谁 | `poker.toActSeat`、`poker.myActions` | `myActions` 非 null 即轮到我，并给出当时可用的操作与金额范围 |
| 积分与筹码 | `GET /api/me` 的 `user.score`、`user.chips`；`xiangqi.result.scoreChanges`；`poker.lastHand.net` | 结算完成后才出现在 `result.scoreChanges` / `lastHand.net` 中 |
| 当前所在房间 | `GET /api/me` 的 `currentRoomId` | 断线重登、在别处登录后据此回到对局 |

### 时间与随机性控制

- 产品中只有两个定时：电脑行动延迟 `BOT_DELAY_MS`（默认 600 毫秒）与德扑自动下一手延迟 `POKER_NEXT_HAND_DELAY_MS`（默认 5000 毫秒），默认值写在 `Dockerfile` 的 `ENV` 中，测试环境使用默认值；开发者测试可在启动进程内服务时设为 0。测试不按时长等待，按上表观察点等待。
- 随机性（TD-007、TD-012）：独立测试需要固定局面时，在项目机密中为 `test` 环境提供 `DEAL_CONTROL_KEY`，请求头带 `X-Deal-Control-Key: $AIDH_SECRET_DEAL_CONTROL_KEY`：
  - 创建象棋房间时带 `dealControl`（暗子布局与可选的 `botSeed`）；
  - 德扑房主 `start` 时带 `dealControl.decks`（从这一手起依次使用的牌堆）；电脑玩家的德扑行动本身是确定的（TD-011），不需要种子。
  - 不带 `dealControl` 的对局照常随机（用于 AC-4“连续 5 局分布不全相同”）。
- 测试计划应把 `AIDH_SECRET_DEAL_CONTROL_KEY` 写为前置条件；编码与开发者测试使用 `dev` 值。

### 造数与清理

- 默认通过公开接口造数：`POST /api/auth/register` 注册测试用户（用户名用本次运行的前缀，例如 `qa{运行号后 6 位}_{序号}`，总长不超过 20），`POST /api/auth/login` 取会话；房间通过 `POST /api/rooms` 等接口创建，测试结束时 `POST /api/rooms/{id}/leave` 离开即自动关闭房间。
- 允许直接改库（只改测试自己创建的用户，以用户名前缀筛选，取值必须合法）：
  - `users.score`（取值 ≥ 0）：构造“积分不足 10 时扣到 0”（FR-S03）等需要特定积分的前置条件，逐局赢输到该值不现实；
  - `users.chips`（任意整数）：构造“余额为 0 或负数”的前置条件（AC-12），也可通过接口连续输牌得到，直接改库只为缩短用时；
  - 测试结束清理：`delete from users where username like '<本次前缀>%'`（`sessions` 级联删除）。修改前用户不得在房间中（避免与内存中的结算交错）。
  - 连接方式：QA 环境注入的 `AIDH_DEP_GAME_DB_ADDRESS`、`_DATABASE`、`_USERNAME`、`_PASSWORD`，库表在 `public` schema。
- 除以上两个字段与清理外，不直接改库。

### 开发者命令（写在 `.ai-delivery/features/002-v1/runtime/deployment.json`）

用时均为 **估计**（仓库还没有代码与测试说明）：

| 类别 | 命令 | 验证什么 | 全量用时（估计） |
|---|---|---|---|
| setup | `npm ci` | 安装锁定依赖 | 约 1 分钟 |
| `staticAnalysis` | `npm run lint`；`npm run typecheck` | ESLint 与 `tsc --noEmit`（严格模式） | 约 1 分钟 |
| `build` | `npm run build` | 前端 Vite 构建与服务端编译 | 约 1 分钟 |
| `developerTests` | `npm run test:unit` | 单元测试：揭棋走法（每种位置类型的暗子走法、翻开后真实身份走法、士象过河、兵过河横走、将帅照面、将军/将死/困毙判定）、德扑牌型比较（全部 9 类牌型与平局）、主池/边池分配与零头归属、下注轮流程与最小加注、视图裁剪（暗子不带身份、他人与弃牌手牌为 null、牌堆不出现）、密码哈希 | 约 1 分钟，约 150 个用例 |
| `integrationTests` | `npm run test:integration` | 集成测试：在进程内启动服务连接 `game-db` 的 `dev` 实例，经 HTTP 覆盖注册/登录/会话替换、大厅与房间加入/满员/离开、象棋联机与人机一局、求和同意与拒绝、认输与离开判负的积分结算（含扣到 0）、德扑一手牌到摊牌与边池、负余额继续上桌、筹码在重新登录后保持 | 约 3 分钟，约 40 个用例 |

可供测试计划以 `developer-check` 引用的检查（只在公开入口确实无法验证时引用）：

- `developerTests` 中名为“视图裁剪”的测试组：逐字段断言象棋视图不含暗子身份、德扑视图不含他人手牌与牌堆（AC-15 的补充证据；AC-15 本身可在公开入口用网络响应验证）。
- `developerTests` 中名为“牌型比较”与“边池分配”的测试组：覆盖测试环境中难以全部构造的牌型组合（AC-11、AC-16 的补充证据）。

### 端到端用例（不写进部署声明）

- 位置 `e2e/`，Playwright，桌面 Chromium 与手机视口（`devices['Pixel 7']`）两个项目。
- 运行单个用例：`npm run build && npx playwright test e2e/<文件>.spec.ts -g "<用例名>" --project=desktop`。`playwright.config.ts` 的 `webServer` 以 `node dist/server/main.js` 在 `localhost` 启动服务，端口取环境变量 `E2E_PORT`（默认 4100），schema 为 `e2e_<运行号>`。
- 单个用例约 15～40 秒（估计）；预计约 20 个用例（每个用户故事 2～3 个），全量约 10 分钟（估计）。

### 并行运行时的隔离

- 集成测试：Vitest 按文件并行；每个测试文件启动自己的进程内服务（监听端口 0，由系统分配），并在 `dev` 实例中创建自己的 schema `it_<运行号>_<文件序号>`（设置 `DB_SCHEMA`，TD-010），在其中执行迁移，结束时 `drop schema … cascade`；用户名也带运行号前缀。多个编码会话或测试进程共用 `dev` 实例互不干扰。
- 端到端：每个 Playwright 运行用自己的 `E2E_PORT` 与 schema `e2e_<运行号>`，结束时删除该 schema；同一运行内的用例并行时用不同用户名前缀。
- 运行号：取环境变量 `TEST_RUN_ID`，没有时用时间戳加随机数生成。

## 安全、隐私、身份与 Secret

- **密码**：只存 scrypt 哈希（TD-008）；密码长度 1～128（H-01 只要求非空，上限用于防止超长输入消耗 CPU，不是新的产品规则——超长时提示“密码不能超过 128 个字符”）。
- **会话**：TD-005；令牌只在 Cookie 中，接口响应体不返回令牌；库中只存哈希。
- **跨站请求**：Cookie `SameSite=Lax` + 修改状态的请求必须是 `application/json`（浏览器跨站表单无法发出），不需要 CSRF 令牌。
- **授权**：每个对局操作在服务端校验“当前用户在该房间”“轮到该用户”“该用户是房主”（开始、添加/移除电脑）；用户只能操作自己的棋子与座位（FR-C13、FR-P06）。
- **隐藏信息**：TD-006；视图裁剪由单元测试逐字段断言（见可测性约定）。
- **输入校验**：Fastify JSON Schema 校验每个接口的请求体与查询参数（类型、长度、枚举、坐标正则 `^[a-i][0-9]$`、牌正则 `^[2-9TJQKA][shdc]$`、金额为非负整数），拒绝多余字段。
- **滥用防护**：登录接口不做限流（需求未要求；见开放决策中的建议）。
- **数据库凭据**：只从 `AIDH_DEP_GAME_DB_*` 读取，不写入代码、日志与制品；平台生成（`generatedSecrets`）。应用以容器初始化时创建的库用户连接（该用户拥有 `deongame` 库），迁移与运行使用同一用户；这是单库单应用的最简做法，库中没有其他应用的数据。
- **应用机密**：`DEAL_CONTROL_KEY`（可选，`dev` 与 `test` 分别提供）；比较用 `timingSafeEqual`；不提供时发牌控制关闭。不得在日志中写出请求头 `X-Deal-Control-Key` 与 `dealControl` 内容。
- **日志**：TD-013；不记录密码、令牌、Cookie、请求体、用户名以外的个人信息；用户以 `userId` 标识。
- **容器**：服务镜像以 `USER 10001` 运行，只监听 8080；不写本地文件。

## 配置、可观测性与运维

| 配置 | 来源 | 默认 | 说明 |
|---|---|---|---|
| `PORT` | `Dockerfile` `ENV` | `8080` | 监听端口 |
| `AIDH_DEP_GAME_DB_ADDRESS` / `_DATABASE` / `_USERNAME` / `_PASSWORD` / `_AUTH_MODE` | 平台注入 | — | 数据库接入（TD-010），缺少时启动失败并写 `fatal` 日志 |
| `AIDH_SECRET_DEAL_CONTROL_KEY` | 平台注入（项目机密，可选） | 未设置 | TD-012 |
| `DB_SCHEMA` | 只供测试进程设置 | `public` | TD-010 |
| `BOT_DELAY_MS` | `Dockerfile` `ENV` | `600` | 电脑行动延迟 |
| `POKER_NEXT_HAND_DELAY_MS` | `Dockerfile` `ENV` | `5000` | 自动下一手延迟 |
| `LOG_LEVEL` | `Dockerfile` `ENV` | `info` | pino 级别 |

- **日志格式**（错误日志识别规则依据，TD-013）：每行一个 JSON 对象，含 `level`（`trace`/`debug`/`info`/`warn`/`error`/`fatal`）、`time`、`msg`，可选 `err`（`type`、`message`、`stack`）、`reqId`、`userId`、`roomId`。客户端错误（4xx）记 `info`；服务端异常（5xx）、结算写库失败、迁移失败、数据库连接失败记 `error`；启动失败与未捕获异常记 `fatal`。
- **错误日志识别规则**（`docs/deployment.json` 的 `operations.errorLogRules`）：
  - `app-error`：`kind: structured`，字段 `level` 取值 `error`，消息字段 `msg`，`severity: high`；
  - `app-fatal`：`kind: structured`，字段 `level` 取值 `fatal`，消息字段 `msg`，`severity: high`；
  - `node-uncaught`：`kind: pattern`，`pattern` 为 `^(?<message>(?:Uncaught )?(?:[A-Z][A-Za-z]*)?Error(?: \[[A-Z_]+\])?: .*)$`，匹配进程级处理函数来不及接管时 Node 直接打印到 stderr 的非 JSON 异常头行（例如 `TypeError: …`、`Error [ERR_…]: …`）；JSON 日志行以 `{` 开头，不会误中，`severity: high`。
  - 规则全文见 `docs/deployment.json`；开发者命令见 `.ai-delivery/features/002-v1/runtime/deployment.json`。
- **健康**：`GET /healthz`（含数据库 `select 1`）。

## SLO、限制、扩缩容、重试与恢复

- 没有获批准的 SLO（K-5）。
- **单实例**：房间状态在进程内存，服务只能运行 1 个实例；不支持水平扩容。需要扩容时须先把房间状态外置（另提交付）。
- **重启影响**：服务重启或重新部署时，进行中的房间与对局丢失（已结算的积分、筹码不受影响，未结束的对局不结算）；玩家重新登录后回到大厅。这不违反 FR-R04（它针对玩家断线，服务保持运行）。
- **长轮询**：单次最多挂起 20 秒；客户端出错后 1 秒重试；服务端对每个用户同时挂起的长轮询请求限 4 个（超出时最早的立即答复），防止多标签页耗尽资源。
- **数据库**：连接池 10；启动时连接失败每 2 秒重试，最多 30 秒，仍失败则退出（平台健康检查失败）。结算写库失败按“领域与数据模型”中的重试规则处理。

## 部署拓扑、迁移、Rollout 与 Rollback

- `docs/deployment.json`：一个服务 `web`（构建上下文 `.`、构建文件 `Dockerfile`、端口 8080、`healthPath` `/healthz`、`exposed: true`），加 `operations.errorLogRules`。
- 依赖 `game-db`：见 `docs/dependencies.json`（推荐 `container`，`postgres:16-alpine`，非 root 70:70，持久存储 2 GiB，`PGDATA` 在挂载路径下的子目录）。
- **迁移**：服务启动时自动执行（TD-009）；迁移只做增加（新表、新列带默认值），保证旧版本代码在新 schema 上仍可运行，回滚时不回退 schema。
- **Rollout / Rollback**：平台按部署声明替换镜像；回滚即部署上一个镜像。单实例替换期间房间状态丢失（见上一节）。

## 验证环境责任矩阵（Verification Environment）

| 验证类型 | 责任阶段 | 环境来源 | 依赖/凭据 | Coding 证据 | 下游结果 |
|---|---|---|---|---|---|
| 静态检查、构建 | 编码；部署前验证 | Agent Pod | 无 | `npm run lint`、`typecheck`、`build` 通过 | 平台部署前验证记录 |
| 单元测试（规则、视图裁剪） | 编码；部署前验证 | Agent Pod | 无 | `npm run test:unit` 通过 | 同上；可被测试计划以 `developer-check` 引用 |
| 集成测试（接口 + 真实 PostgreSQL） | 编码；部署前验证 | Agent Pod + `game-db` `dev` 实例 | `AIDH_DEP_GAME_DB_*`（dev）；`AIDH_SECRET_DEAL_CONTROL_KEY`（dev） | `npm run test:integration` 通过 | 同上 |
| 端到端（浏览器，桌面 + 手机视口） | 编码自测 | Agent Pod `localhost` + `game-db` `dev` 实例 | 同上 | 新写用例单独运行通过 | — |
| 独立测试（验收 AC-1～AC-19） | 测试脚本 / G3 | 测试环境（`cand-…` 命名空间）+ `game-db` `test` 实例 | `AIDH_SERVICE_WEB_URL`；`AIDH_DEP_GAME_DB_*`（test，只用于“造数与清理”允许的改库）；`AIDH_SECRET_DEAL_CONTROL_KEY`（test） | — | 平台按测试计划算出的结论 |

## 快速验证指南（Quickstart）

### 实验记录

**E-1：postgres 官方镜像的非 root 运行方式（U-1）**，用时约 3 分钟，只读源码，未运行容器。

```
curl -sS https://api.github.com/repos/docker-library/postgres/contents/16 | grep '"name"'
#  观察：变体目录 alpine3.23、alpine3.24、bookworm、trixie
curl -sS https://raw.githubusercontent.com/docker-library/postgres/master/16/alpine3.24/Dockerfile \
  | grep -nE "addgroup|adduser|ENV PGDATA|VOLUME"
#  观察：13: addgroup -g 70 -S postgres;  14: adduser -u 70 -S -D -G postgres ...
#        198: ENV PGDATA /var/lib/postgresql/data   201: VOLUME /var/lib/postgresql/data
curl -sS https://raw.githubusercontent.com/docker-library/postgres/master/16/alpine3.24/docker-entrypoint.sh \
  | grep -nE "id -u|docker_create_db_directories|chmod 00700|POSTGRES_HOST_AUTH_METHOD"
#  观察：36-41: docker_create_db_directories 以当前 uid 运行，mkdir 后 chmod 00700 "$PGDATA"；
#        341: 仅当 id -u 为 0 时才切换用户（非 root 时直接以当前用户运行）；
#        266-284: 未设置 POSTGRES_HOST_AUTH_METHOD 时按 password_encryption 写入 host 规则（PG16 默认 scram-sha-256）
```

结论：`runAs` 70:70；`PGDATA=/var/lib/postgresql/data/pgdata`（挂载根目录属主不是 70，`initdb` 要求数据目录属主为当前用户，因此用子目录，K-3）；探测脚本需实现 SCRAM-SHA-256 认证。

**E-2：npm 包当前版本（U-3）**，用时约 1 分钟。

```
npm view fastify version          # 5.12.8
npm view @fastify/static version  # 11.0.0
npm view pg version               # 8.23.1
npm view react version            # 19.3.1
npm view vite version             # 8.4.0
npm view vitest version           # 5.1.2
npm view @playwright/test version # 1.65.1（编码时与 Pod 预装的 Playwright 对齐）
npm view pino version             # 10.4.0
```

### 编码完成后的验证步骤

```
npm ci
npm run lint && npm run typecheck && npm run build
npm run test:unit
npm run test:integration            # 需要 AIDH_DEP_GAME_DB_* (dev)
PORT=4100 npm start &               # 另开终端
curl -s localhost:4100/healthz      # 预期 {"status":"ok"}
curl -s -XPOST localhost:4100/api/auth/register -H 'content-type: application/json' \
  -d '{"username":"qs_demo1","password":"p"}'          # 预期 201，user.score=1000，user.chips=1000
curl -s -c /tmp/c -XPOST localhost:4100/api/auth/login -H 'content-type: application/json' \
  -d '{"username":"qs_demo1","password":"p"}'          # 预期 200，设置 dg_session
curl -s -b /tmp/c -XPOST localhost:4100/api/rooms -H 'content-type: application/json' \
  -d '{"game":"xiangqi","mode":"pve"}'                 # 预期 201，xiangqi.status=playing，暗子无 type 字段
```

## 支持 Runbook

| 现象 | 排查 | 处理 |
|---|---|---|
| 健康检查 503 / 部署失败 | 日志中 `level=fatal` 或 `error` 且 `msg` 含数据库连接、迁移 | 检查 `game-db` 实例与 `AIDH_DEP_GAME_DB_*` 注入、`AUTH_MODE` 是否为 `credential` |
| 玩家反映对局消失 | 服务是否重启（日志中启动行 `msg="server listening"` 的时间） | 已知限制（单实例内存状态），玩家重新开房 |
| 积分或筹码未变化 | `level=error` 且 `msg` 含 `settlement` | 结算重试 3 次失败；检查数据库，人工核对后按需修正 |
| 界面不实时更新 | 浏览器网络面板中长轮询请求是否频繁失败 | 检查网关超时（开放决策 A-1） |

## 开放决策

### 待验证假设

- **A-1：平台网关对长时间挂起的 HTTP 请求的处理（U-2）**
  - 已做的尝试：查阅 `runtime/candidate.md`、`runtime/agent-pod.md`，只写明“TLS 在网关终止，请求以 HTTP 转发”，未写 WebSocket、SSE 与超时；本会话无法访问测试环境网关。
  - 现象：无。
  - 还缺：网关对单个请求的空闲超时。
  - 验证步骤：测试环境部署后，`curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' -b <会话> "$AIDH_SERVICE_WEB_URL/api/lobby?sinceVersion=<当前版本>&waitMs=20000"`，预期约 20 秒后返回 200。
  - 后备做法（方案已内置）：若网关在 20 秒前断开，客户端 1 秒后重发，功能正确性不受影响；若观察到频繁 504，可把客户端 `waitMs` 降到网关超时以下（只改前端常量，不改契约）。依赖它的决定 TD-004 不需要人决定。

### 需要人决定的事项

- 无。

### 建议，未纳入，待 G2 决定

- 建议，未纳入，待 G2 决定：登录接口限流（例如同一用户名 1 分钟内失败 10 次后暂停登录 1 分钟），防止撞库；需求与规格均未提出。
- 建议，未纳入，待 G2 决定：把进行中的房间与对局持久化，使服务重启或重新部署后对局可以恢复（当前方案下重启会丢失进行中的对局，见“SLO、限制”）。
