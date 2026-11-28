# 系统现状

本文记录仓库代码中已有的事实，每条带出处（仓库相对路径）。按交付 DLV-20261128-DF8BF30E3C5E V1（Feature 目录 `.ai-delivery/features/002-v1`）发布后的代码编写；这是本项目的第一份系统现状。

## 1. 系统概览

- 产品：网页版对战游戏大厅 deongame，提供注册/登录、大厅（开房间、加入房间）、中国象棋盲棋（揭棋）与德州扑克两种游戏，界面语言为中文（出处：`package.json`、`web/src/*.tsx`、`docs/deployment.json`）。
- 部署形态：一个服务 `web`（Node.js 进程同时提供 `/api` 接口和构建后的单页网页），端口 8080，健康检查路径 `/healthz`，对外暴露；单实例，房间与对局状态只保存在进程内存中（出处：`docs/deployment.json`、`server/app.ts`、`server/rooms.ts`）。
- 持久化：一个 PostgreSQL 数据库（依赖名 `game-db`），保存账号、登录会话、象棋积分与德扑筹码余额（出处：`docs/dependencies.json`、`server/migrations/001_init.sql`）。
- 进程重启后，内存中的房间与进行中的对局全部丢失；数据库中的账号、会话、积分与筹码保留（出处：`server/rooms.ts` 中 `RoomManager` 只用内存 `Map` 保存房间）。

## 2. 技术栈与版本

出处：`package.json`、`Dockerfile`、`tsconfig*.json`。

| 类别 | 内容 |
|---|---|
| 运行时 | Node.js（`engines.node` 要求 >=22；镜像基于 `node:22-alpine`） |
| 语言 | TypeScript 6.0.3，ES 模块（`"type": "module"`），服务端 `module`/`moduleResolution` 为 `NodeNext`，网页端为 `ESNext`/`Bundler` |
| 服务端框架 | fastify 5.12.8、@fastify/static 11.0.0 |
| 数据库驱动 | pg 8.23.1 |
| 日志 | pino 10.4.0 |
| 网页端 | React 19.3.1、react-dom 19.3.1，Vite 8.4.0 构建（@vitejs/plugin-react 6.3.0） |
| 测试 | vitest 5.1.2（单元、集成），@playwright/test 1.65.1（端到端） |
| 静态检查 | eslint 10.16.0、typescript-eslint 8.74.0、@eslint/js 10.0.1、globals 17.14.0 |
| 数据库 | PostgreSQL，容器镜像 `postgres:16-alpine`（出处：`docs/dependencies.json`） |

## 3. 目录与模块

| 路径 | 职责 |
|---|---|
| `server/main.ts` | 进程入口：创建连接池、等待数据库可用、执行迁移、构建应用并监听端口；未捕获异常与未处理的 Promise 拒绝记 fatal 日志后退出 |
| `server/app.ts` | `buildApp`：fastify 实例、全局钩子与错误处理、所有 HTTP 路由、会话校验、静态网页托管；`createSettlement`：积分与筹码结算的数据库写入 |
| `server/db.ts` | 从环境变量构造连接池配置、schema 选择、启动迁移（`migrate`）、等待数据库（`waitForDb`） |
| `server/rooms.ts` | `RoomManager`：内存中的房间、用户所在房间、大厅与房间的版本号及长轮询、象棋走棋/认输/求和、象棋电脑走棋调度与积分结算、房间视图 |
| `server/xiangqiGame.ts` | `XiangqiGame`：一局象棋盲棋的服务端权威状态与电脑选步；`toView` 是对外唯一出口 |
| `server/pokerGame.ts` | `PokerGame`：德扑牌桌（座位、电脑玩家、一手牌流程、结算、自动下一手）；`toView` 是对外唯一出口 |
| `server/password.ts` | scrypt 密码哈希与校验 |
| `server/errors.ts` | `AppError`（HTTP 状态、错误码、消息、字段、细节） |
| `server/log.ts` | pino 日志实例，级别字段输出为文字（如 `"level":"error"`） |
| `server/migrations/*.sql` | 数据库迁移脚本，目前只有 `001_init.sql` |
| `shared/xiangqi.ts` | 揭棋规则纯函数（开局位置、布局生成与校验、走法生成、将军判断、执行走法），不访问随机源 |
| `shared/poker.ts` | 德扑规则纯函数（牌堆、牌型评估与比较、主池/边池计算与分配），不访问随机源 |
| `shared/api.ts` | 前后端共用的接口类型（`User`、`RoomView`、`XiangqiView`、`PokerView` 等） |
| `web/src/main.tsx` | 单页应用入口与前端路由（`/login`、`/register`、`/lobby`、`/rooms/:roomId`） |
| `web/src/AuthPage.tsx`、`Lobby.tsx`、`RoomPage.tsx`、`XiangqiBoard.tsx`、`PokerTable.tsx` | 登录/注册页、大厅、房间页、象棋棋盘、德扑牌桌 |
| `web/src/api.ts` | `fetch` 封装（非 GET 请求一律发送 JSON）、`navigate` 前端跳转 |
| `web/src/usePoll.ts` | 长轮询 Hook：带已知版本号等待变化，出错 1 秒后重试，401/403/404 时停止 |
| `scripts/copy-migrations.mjs` | 构建时把 `server/migrations` 复制到 `dist/server/migrations` |
| `docs/dependencies.json`、`docs/probes/game-db.sh` | 外部依赖声明与数据库探测脚本 |
| `docs/deployment.json` | 部署声明（服务、端口、健康检查、错误日志规则） |
| `tests/unit/`、`tests/integration/`、`e2e/` | 单元测试、集成测试、端到端测试 |

## 4. 命令

出处：`package.json` 的 `scripts`、`Dockerfile`、`playwright.config.ts`。

| 命令 | 作用 |
|---|---|
| `npm ci` | 安装依赖（镜像构建使用） |
| `npm run lint` | `eslint .`（忽略 `dist/`、`node_modules/`、`test-results/`、`playwright-report/`、`.ai-delivery/`；`@typescript-eslint/no-unused-vars` 允许 `_` 开头的参数；出处：`eslint.config.js`） |
| `npm run typecheck` | 分别用 `tsconfig.json`（`shared`、`server`、`tests`、`e2e`、`scripts`、根目录 `*.ts`）与 `tsconfig.web.json`（`web/src`、`shared`）做类型检查 |
| `npm run build` | `vite build`（输出 `dist/web`）→ `tsc -p tsconfig.server.json`（`shared`、`server` 输出到 `dist/`）→ 复制迁移脚本到 `dist/server/migrations` |
| `npm start` | `node dist/server/main.js` |
| `npm run test:unit` | vitest，`tests/unit/**/*.test.ts`，不需要数据库 |
| `npm run test:integration` | vitest，`tests/integration/**/*.test.ts`，进程内启动服务，连接真实 PostgreSQL（读取 `AIDH_DEP_GAME_DB_*`） |
| `npm run test:e2e` | Playwright，`e2e/`；先要 `npm run build`，由 `webServer` 启动 `dist/server/main.js`；桌面（Desktop Chrome）与手机（Pixel 7）两个 project |

- 镜像：两阶段构建，构建阶段执行 `npm ci`、`npm run build`、`npm prune --omit=dev`；运行阶段只复制 `package.json`、`node_modules`、`dist`，以用户 10001 运行 `node dist/server/main.js`，暴露 8080（出处：`Dockerfile`）。
- `.dockerignore` 排除 `node_modules`、`dist`、`.git`、`.ai-delivery`、`test-results`、`playwright-report`（出处：`.dockerignore`）。
- 本地开发时 Vite 开发服务器把 `/api` 代理到 `http://localhost:8080`（出处：`vite.config.ts`）。

## 5. 外部依赖与配置

### 5.1 外部依赖

- `game-db`（PostgreSQL）：声明于 `docs/dependencies.json`，推荐形态为容器（`postgres:16-alpine`，带持久存储）；dev 与 test 均有真实实例；连接字段 `ADDRESS`、`DATABASE`、`USERNAME`、`PASSWORD`（`PASSWORD` 为机密）；探测脚本 `docs/probes/game-db.sh` 用 python3 实现 PostgreSQL 协议握手（支持 SCRAM-SHA-256、MD5、明文认证）并执行 `select 1`，结果写入 `$AIDH_PROBE_RESULT`（出处：`docs/dependencies.json`、`docs/probes/game-db.sh`）。
- 与其他项目共用实例时的约定：本项目单独建库，测试在本库内按 schema（`it_*`、`e2e_*`）隔离（出处：`docs/dependencies.json` 的 `sharing`）。
- 没有其他外部服务；网页端不加载第三方资源（出处：`web/index.html`、`package.json`）。

### 5.2 环境变量

| 变量 | 用途 | 出处 |
|---|---|---|
| `AIDH_DEP_GAME_DB_ADDRESS` | 数据库地址 `主机:端口`（未写端口时用 5432）；未设置时启动失败 | `server/db.ts` |
| `AIDH_DEP_GAME_DB_DATABASE`、`AIDH_DEP_GAME_DB_USERNAME`、`AIDH_DEP_GAME_DB_PASSWORD` | 数据库名、用户名、口令 | `server/db.ts` |
| `AIDH_DEP_GAME_DB_AUTH_MODE` | 认证方式，未设置按 `credential`；其他取值启动失败 | `server/db.ts` |
| `DB_SCHEMA` | 使用的 schema（未设置为 `public`），须匹配 `^[a-z_][a-z0-9_]{0,62}$`；连接时设置 `search_path`，迁移时不存在则创建 | `server/db.ts` |
| `PORT` | 监听端口（代码默认 8080，监听 `0.0.0.0`） | `server/main.ts` |
| `BOT_DELAY_MS` | 电脑（象棋与德扑）每次行动前的延迟毫秒数 | `server/main.ts`、`server/rooms.ts`、`server/pokerGame.ts` |
| `POKER_NEXT_HAND_DELAY_MS` | 德扑一手结算完成后到自动开始下一手的延迟毫秒数 | `server/main.ts`、`server/pokerGame.ts` |
| `AIDH_SECRET_DEAL_CONTROL_KEY` | “发牌控制”密钥（机密，可选，见 5.3）；未提供时发牌控制关闭 | `server/main.ts`、`docs/dependencies.json` 的 `secrets` |
| `LOG_LEVEL` | pino 日志级别（未设置为 `info`） | `server/log.ts` |

- `Dockerfile` 的运行阶段为 `NODE_ENV`、`PORT`、`BOT_DELAY_MS`、`POKER_NEXT_HAND_DELAY_MS`、`LOG_LEVEL` 设置了默认值（出处：`Dockerfile`）。
- 连接池上限 10（出处：`server/db.ts`）。

### 5.3 发牌控制（测试用）

- 机密 `DEAL_CONTROL_KEY` 声明为 dev、test 环境可选，平台以 `AIDH_SECRET_DEAL_CONTROL_KEY` 注入（出处：`docs/dependencies.json`、`server/main.ts`）。
- 请求头 `x-deal-control-key` 与密钥按定长比较（`timingSafeEqual`）一致时，才允许：创建象棋房间时用 `dealControl` 指定双方暗子布局（`red`、`black`，可带 `botSeed` 使电脑选步可复现）；德扑开始时用 `dealControl.decks` 指定后续若干手的整副牌顺序（1～50 副，每副 52 张不重复）。未开启或密钥不符时返回 403 `DEAL_CONTROL_FORBIDDEN`（出处：`server/app.ts`、`server/rooms.ts`、`server/pokerGame.ts`）。

### 5.4 部署声明与运维

- `docs/deployment.json`：服务 `web`，构建上下文 `.`、`Dockerfile`，端口 8080，`healthPath` 为 `/healthz`，`exposed: true`。
- 错误日志规则：结构化字段 `level` 为 `error` 或 `fatal`（消息字段 `msg`）、以及匹配 Node 未捕获错误格式的文本行，均为 high（出处：`docs/deployment.json`）。

## 6. 接口

出处：`server/app.ts`（路由与校验）、`shared/api.ts`（响应类型）。前端与服务同源，接口前缀 `/api`。

### 6.1 通用约定

- 认证：登录成功后设置 Cookie `dg_session`（`HttpOnly; SameSite=Lax; Path=/`，请求头 `x-forwarded-proto` 为 `https` 时加 `Secure`）；服务端只保存令牌的 SHA-256 哈希。除注册、登录与 `/healthz` 外的接口都要求有效会话，否则 401 `UNAUTHENTICATED`（出处：`server/app.ts` 的 `requireAuth`）。
- `/api/` 下的 POST 与 DELETE 请求的 `Content-Type` 必须是 `application/json`，否则 415 `UNSUPPORTED_MEDIA_TYPE`（出处：`server/app.ts` 的 `onRequest` 钩子）。
- 请求体上限 64 KiB；请求体按 JSON Schema 校验，均不允许多余字段（出处：`server/app.ts`）。
- 错误响应统一为 `{ "error": { code, message, field?, details? } }`（类型 `ApiError`）：`AppError` 按其状态码与错误码返回；Schema 校验失败为 400 `VALIDATION_ERROR`（`message` 为“输入不合法”，带出错字段）；其他 4xx 为 `BAD_REQUEST`；未预期错误记 error 日志并返回 500 `INTERNAL_ERROR`（出处：`server/app.ts` 的 `setErrorHandler`）。
- 未定义的 `/api/*` 返回 404 `NOT_FOUND`；其他路径在 `dist/web/index.html` 存在时由 @fastify/static 提供静态文件，找不到的路径回落到 `index.html`（单页应用路由）（出处：`server/app.ts`）。
- 长轮询：`GET /api/lobby` 与 `GET /api/rooms/:roomId/state` 接受查询参数 `sinceVersion`（≥0 的整数）与 `waitMs`（0～20000）；版本未超过 `sinceVersion` 时最多挂起 `waitMs`（上限 20 秒），有变化或超时后返回最新内容；每个用户同时挂起的长轮询最多 4 个，超出时最早挂起的一个立即返回（出处：`server/app.ts` 的 `pollSchema`、`server/rooms.ts` 的 `LONG_POLL_MAX_MS`、`LONG_POLL_PER_USER`）。

### 6.2 路由

| 方法与路径 | 说明 | 主要响应与错误 |
|---|---|---|
| `GET /healthz` | 2 秒内能执行 `select 1` 时返回 `{status:"ok"}` | 否则 503 `{status:"unavailable"}` |
| `POST /api/auth/register` | 体 `{username, password}`；用户名去首尾空格后 1～20 个字符，密码 1～128 个字符 | 201 `{user}`；409 `USERNAME_TAKEN`；400 `VALIDATION_ERROR`（带 `field`） |
| `POST /api/auth/login` | 体同上；成功后签发新会话，同一用户只保留一个会话（再次登录使旧会话失效） | 200 `{user, currentRoomId}`；401 `INVALID_CREDENTIALS` |
| `POST /api/auth/logout` | 删除该用户的会话并清除 Cookie | 204 |
| `GET /api/me` | 当前用户 | `{user, currentRoomId}`（`MeResponse`） |
| `GET /api/lobby` | 大厅房间列表（长轮询） | `{version, rooms: RoomSummary[]}` |
| `POST /api/rooms` | 体 `{game: "xiangqi"\|"poker", mode?: "pvp"\|"pve", dealControl?}`；象棋必须带 `mode`，德扑不得带 `mode` 与 `dealControl` | 201 `{roomId, state: RoomView}`；409 `ALREADY_IN_ROOM`（`details.roomId`）；403 `DEAL_CONTROL_FORBIDDEN` |
| `POST /api/rooms/:roomId/join` | 加入房间；已在该房间时直接返回视图 | `{state}`；404 `ROOM_NOT_FOUND`；403 `ROOM_NOT_JOINABLE`（人机象棋房间）；409 `ROOM_FULL`、`ALREADY_IN_ROOM` |
| `POST /api/rooms/:roomId/leave` | 离开房间 | `{result: {forfeited, folded}}`；403 `NOT_IN_ROOM` |
| `GET /api/rooms/:roomId/state` | 本人视角的房间视图（长轮询） | `RoomView`；403 `NOT_IN_ROOM`；404 `ROOM_NOT_FOUND` |
| `POST /api/rooms/:roomId/xiangqi/move` | 体 `{from, to}`，坐标匹配 `^[a-i][0-9]$` | `RoomView`；409 `GAME_NOT_ACTIVE`、`NOT_YOUR_TURN`、`DRAW_OFFER_PENDING`；422 `ILLEGAL_MOVE` |
| `POST /api/rooms/:roomId/xiangqi/resign` | 认输 | `RoomView` |
| `POST /api/rooms/:roomId/xiangqi/draw-offer` | 提出求和 | `RoomView`；409 `DRAW_OFFER_PENDING` |
| `POST /api/rooms/:roomId/xiangqi/draw-response` | 体 `{accept: boolean}` | `RoomView`；409 `NO_DRAW_OFFER` |
| `POST /api/rooms/:roomId/poker/start` | 房主开始一手；体可带 `dealControl.decks` | `RoomView`；403 `NOT_HOST`；409 `NOT_ENOUGH_PLAYERS`、`HAND_IN_PROGRESS` |
| `POST /api/rooms/:roomId/poker/action` | 体 `{type: fold\|check\|call\|bet\|raise\|allin, amount?}`；`bet`/`raise` 必须带 `amount`（表示本轮下注到的总额）；本次行动结束一手时，等筹码结算写库完成后才返回 | `RoomView`；409 `NOT_YOUR_TURN`、`GAME_NOT_ACTIVE`；422 `ILLEGAL_ACTION`、`INVALID_AMOUNT` |
| `POST /api/rooms/:roomId/poker/bots` | 房主在两手之间添加电脑玩家 | `RoomView`；403 `NOT_HOST`；409 `HAND_IN_PROGRESS`、`ROOM_FULL` |
| `DELETE /api/rooms/:roomId/poker/bots/:seat` | 房主在两手之间移除指定座位的电脑 | `RoomView`；400 `VALIDATION_ERROR` |

### 6.3 视图与信息可见性

- 房间视图 `RoomView` 按请求者生成：公共字段（房间、玩家列表、本人座位）加 `xiangqi?: XiangqiView` 或 `poker?: PokerView`（出处：`server/rooms.ts` 的 `view`、`shared/api.ts`）。
- 象棋：未翻开的棋子只输出 `pos`、`side`、`revealed:false` 与 `positionType`（按开局位置的走法类型），不输出真实身份；已翻开与被吃的棋子输出真实身份；`legalMoves` 只在轮到请求者时给出（出处：`server/xiangqiGame.ts` 的 `toView`）。
- 德扑：一手进行中，`holeCards` 只对本人座位给出，其他座位为 `null`；摊牌者的手牌只出现在 `lastHand.showdown` 中；`balance` 为各真人账户的筹码余额（出处：`server/pokerGame.ts` 的 `toView`）。
- 德扑一手结束时，`lastHand.net` 的 `balance` 在筹码结算写库成功后填入；`GET /api/rooms/:roomId/state` 与 `poker/action` 返回前都等待当前一手的结算（含重试）完成（出处：`server/pokerGame.ts` 的 `settled`、`server/rooms.ts` 的 `waitState`、`server/app.ts`）。
- 大厅 `RoomSummary` 只列出：等待对手的联机象棋房间（人机房间与已开始的房间不列出），以及未满员的德扑房间；按创建时间倒序（出处：`server/rooms.ts` 的 `lobby`）。

## 7. 数据模型

### 7.1 数据库

出处：`server/migrations/001_init.sql`、`server/db.ts`。

- `users`：`id`（bigint 自增主键）、`username`（text，唯一，长度 1～20）、`password_hash`（text）、`score`（integer，默认 1000，约束 `score >= 0`）、`chips`（bigint，默认 1000，可为负）、`created_at`。
- `sessions`：`token_hash`（bytea 主键，登录令牌的 SHA-256）、`user_id`（唯一，外键到 `users`，级联删除）、`created_at`。
- `schema_migrations`：`name`（已执行的迁移文件名，主键）、`applied_at`；由 `migrate` 创建。
- 迁移：服务启动时按文件名顺序执行 `migrations/*.sql` 中尚未执行的文件，每个文件一个事务，执行期间持有按 schema 区分的 advisory lock（出处：`server/db.ts`）。
- 密码按 scrypt（N=16384，r=8，p=1，64 字节，16 字节随机盐）哈希，存为 `scrypt$N$r$p$盐$哈希`（Base64），校验用 `timingSafeEqual`（出处：`server/password.ts`）。
- 积分结算：一个事务内对每个真人执行 `score = greatest(score + delta, 0)`；筹码结算：一个事务内执行 `chips = chips + net`（出处：`server/app.ts` 的 `createSettlement`）。

### 7.2 内存状态

- `RoomManager` 保存房间表、用户→所在房间（一个用户同时只在一个房间）、大厅版本号与每个房间的版本号；任何可见变化使房间版本与大厅版本加 1 并唤醒挂起的长轮询（出处：`server/rooms.ts`）。
- 房间编号为 `randomUUID()`；象棋房间容量 2，德扑房间容量 9（出处：`server/rooms.ts`）。
- 房间里没有真人时房间关闭并从内存删除（出处：`server/rooms.ts` 的 `leave`）。

## 8. 业务规则的实现

### 8.1 账号

- 注册时用户名去掉首尾空格后保存；初始积分与初始筹码取数据库默认值（各 1000）（出处：`server/app.ts`、`server/migrations/001_init.sql`）。
- 登录响应与 `GET /api/me` 返回 `currentRoomId`；前端在已登录且有所在房间时直接进入该房间，用于断线后重新登录回到对局（出处：`server/app.ts`、`web/src/main.tsx`）。

### 8.2 象棋盲棋（揭棋）

- 开局：双方将/帅明摆在 `e0`/`e9`；每方其余 15 枚棋子在本方 15 个开局位置上随机排列并盖上（Fisher–Yates，随机源为 `crypto.randomInt`），身份数量与正常开局一致；坐标用 ICCS（列 `a`～`i`，行 `0`～`9`，红方在 0 行一侧）（出处：`shared/xiangqi.ts` 的 `POSITION_TYPES`、`randomLayout`、`initialBoard`，`server/rooms.ts` 的 `createXiangqi`）。
- 暗子按所在开局位置的棋子类型走：暗士限九宫，暗象限本方半场且受塞象眼限制，暗马受蹩马腿限制，暗兵在本方半场只能前进一格（出处：`shared/xiangqi.ts` 的 `movementType`、`pseudoMoves`）。
- 走过的暗子立即翻开；翻开后按真实身份走，翻开的士不受九宫限制、翻开的象不受河界限制（仍受塞象眼限制）；将/帅限九宫；兵过河后可左右走（出处：`shared/xiangqi.ts` 的 `applyMove`、`pseudoMoves`）。
- 合法走法排除走后本方被将军和将帅照面；轮到的一方没有合法走法时对局结束，对方获胜，原因为 `checkmate`（被将军）或 `stalemate`（未被将军）（出处：`shared/xiangqi.ts` 的 `legalMoves`、`server/xiangqiGame.ts` 的 `move`）。
- 被吃的棋子以真实身份记入 `captured`（带 `wasHidden`），对双方可见（出处：`server/xiangqiGame.ts`）。
- 红方先走；联机房间创建者为红方，加入者为黑方，加入即开始；人机房间创建者为红方、电脑为黑方，创建即开始（出处：`server/rooms.ts`、`server/xiangqiGame.ts`）。
- 认输、求和：有待回应的求和时双方都不能走棋；对方同意则以和棋结束，拒绝则继续并设置 `lastDrawDeclined`；向电脑求和总是被拒绝（出处：`server/xiangqiGame.ts` 的 `offerDraw`、`respondDraw`）。
- 对局进行中离开房间按认输处理，原因为 `leave`（出处：`server/rooms.ts` 的 `leave`）。
- 电脑走棋：在延迟 `BOT_DELAY_MS` 后，从合法走法中优先吃价值最高的子（暗子按 3 计），没有可吃的子时随机选一步（出处：`server/xiangqiGame.ts` 的 `chooseBotMove`、`server/rooms.ts` 的 `afterXiangqiChange`）。
- 积分：对局结束后对真人玩家（含人机对局中的真人）结算，胜 +10、负 −10、和棋 0，积分最低为 0；写库失败时最多尝试 4 次、间隔 1 秒；结算成功后结果中出现 `scoreChanges`（出处：`server/rooms.ts` 的 `settleXiangqi`、`server/app.ts` 的 `settleScores`）。
- 没有每步限时和超时判负（出处：`server/xiangqiGame.ts`、`server/rooms.ts` 中没有计时逻辑）。

### 8.3 德州扑克

- 无限注，小盲 10、大盲 20；每手每名玩家固定以 1000 上桌，下注不能超过这一量，与账户余额无关（出处：`server/pokerGame.ts` 的 `SMALL_BLIND`、`BIG_BLIND`、`BUY_IN`、`startHand`）。
- 房间 2～9 人（含电脑）；第一手由房主开始；之后每手结算完成后，座位数不少于 2 时在 `POKER_NEXT_HAND_DELAY_MS` 后自动开始下一手，不足 2 人时回到等待状态（出处：`server/pokerGame.ts` 的 `start`、`scheduleNext`、`toWaiting`）。
- 庄家按座位号顺时针轮转；两人时庄家下小盲；从庄家下一位起每人一张、发两轮；翻牌前从大盲下一位开始行动，翻牌后从庄家下一位开始（出处：`server/pokerGame.ts` 的 `startHand`、`advance`）。
- 牌堆：未指定时用 `crypto.randomInt` 洗整副 52 张；牌用两字符表示（点数 `2`～`9TJQKA`，花色 `shdc`）（出处：`server/pokerGame.ts` 的 `shuffle`、`shared/poker.ts`）。
- 下注规则：`bet`/`raise` 的金额为本轮下注到的总额，最小为当前注加上一次完整加注额（无人下注时为大盲），不足最小额时只能全下；不足一次完整加注的全下不重新开放已行动玩家的加注权（出处：`server/pokerGame.ts` 的 `actions`、`apply`）。
- 只剩一名未弃牌玩家时其直接赢得底池；其余未全下玩家不超过 1 人时直接发完公共牌摊牌（出处：`server/pokerGame.ts` 的 `advance`）。
- 分池：按投入额分主池与边池，弃牌者的投入计入池中但无资格；每个池由有资格者中牌力最大者平分，零头按庄家下一位起顺时针最靠前的赢家逐个分配；牌型从 5～7 张中选最好的 5 张比较（出处：`shared/poker.ts` 的 `computePots`、`distributePots`、`evaluateHand`）。
- 结算：每手结束后在一个事务中把各真人的净输赢（赢得额 − 投入额）加到 `chips`，余额可为负；写库失败时最多尝试 4 次、间隔 1 秒（出处：`server/pokerGame.ts` 的 `endHand`、`settle`，`server/app.ts` 的 `settleChips`）。
- 离开：一手进行中离开按弃牌处理；房主离开时由最早加入的真人接任房主；房间只剩电脑时关闭，若一手仍在进行，已离开真人的净输赢按负的投入额结算（出处：`server/pokerGame.ts` 的 `removePlayer`、`dispose`）。
- 电脑玩家：只有房主能在两手之间添加或移除，名字为“电脑N”；轮到电脑时在 `BOT_DELAY_MS` 后能过牌则过牌，否则跟注；不计入账户余额（出处：`server/pokerGame.ts` 的 `addBot`、`removeBot`、`afterChange`）。
- 中途加入的玩家从下一手开始参与（出处：`server/pokerGame.ts` 的 `addPlayer`、`toView`）。
- 没有行动限时（出处：`server/pokerGame.ts` 中只有电脑延迟与下一手延迟两个定时器）。

## 9. 约定

- 服务端是对局的唯一权威：规则在 `shared/` 中写成不访问随机源的纯函数，随机数由调用方传入；对外只通过各游戏类的 `toView` 输出（出处：`shared/xiangqi.ts`、`shared/poker.ts` 文件头注释，`server/xiangqiGame.ts`、`server/pokerGame.ts`）。
- 前端通过长轮询获取大厅与房间状态，不使用 WebSocket；前端丢弃版本号比已有视图旧的响应（出处：`web/src/usePoll.ts`、`web/src/RoomPage.tsx`）。
- 日志为 pino JSON；关闭 fastify 自带请求日志，改为每个请求结束时记一条 `request`，只含方法、路由模板、状态码、用时与用户编号（出处：`server/app.ts`、`server/log.ts`）。
- 错误消息与界面文字为中文（出处：`server/app.ts`、`server/rooms.ts`、`web/src/*.tsx`）。
- 代码注释用 `TD-xxx`、`H-xx`、`FR-xx`、`AC-xx` 引用技术方案、规格与验收标准中的编号（出处：`server/*.ts`、`tests/**/*.ts`）。
- 服务端源码中的相对导入带 `.js` 后缀（`NodeNext`）（出处：`server/*.ts`）。

## 10. 测试

- 单元测试（`tests/unit/`）：揭棋规则（`xiangqi.test.ts`）、德扑牌型与分池（`poker-rules.test.ts`）、视图裁剪（`views.test.ts`）、房主转移与长轮询上限（`rooms.test.ts`）、结算完成后才发布结果（`poker-settlement-visibility.test.ts`）、密码哈希（`password.test.ts`）、eslint 配置（`lint-config.test.ts`）。
- 集成测试（`tests/integration/`）：每个测试文件进程内启动服务，使用自己的 schema `it_<运行号>_<标签>`，结束时删除该 schema；内置测试用的发牌控制密钥；覆盖注册登录（`auth.test.ts`）、大厅与象棋（`xiangqi.test.ts`）、德扑（`poker.test.ts`）、每手结果出现时余额已计入（`poker-settlement.test.ts`）（出处：`tests/integration/helpers.ts`）。
- 端到端测试（`e2e/`）：Playwright 启动构建产物，使用 schema `e2e_<运行号>`，结束时由 `e2e/global-teardown.ts` 删除；用例为 `lobby.spec.ts`、`games.spec.ts`；设置 `E2E_SCREENSHOT_DIR` 时保存截图（出处：`playwright.config.ts`、`e2e/helpers.ts`）。
- 运行号来自 `TEST_RUN_ID`，未设置时随机生成（出处：`tests/integration/helpers.ts`、`playwright.config.ts`）。
