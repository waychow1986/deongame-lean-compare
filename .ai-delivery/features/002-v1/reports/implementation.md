# 实现报告

## 批次 1

### 进度

- 已完成的验收标准：AC-1～AC-19 全部完成（接口层由集成测试覆盖，界面由端到端用例覆盖桌面与手机视口）。
  - AC-1、AC-2：`tests/integration/auth.test.ts`、`e2e/lobby.spec.ts`
  - AC-3～AC-10、AC-14、AC-15（象棋）、AC-17：`tests/integration/xiangqi.test.ts`、`e2e/lobby.spec.ts`、`e2e/games.spec.ts`
  - AC-11～AC-13、AC-15（德扑）、AC-16、AC-18：`tests/integration/poker.test.ts`、`e2e/games.spec.ts`
  - 开发者检查测试组：“牌型比较”“边池分配”（`tests/unit/poker-rules.test.ts`）、“视图裁剪”（`tests/unit/views.test.ts`）
  - AC-19：e2e 的 `desktop` 与 `mobile`（Pixel 7）两个项目
- 代码审查（S11）退回的 4 个问题已修复（第 2 轮 S10）：离开者筹码结算、零投入未弃牌者赢池、房主按加入顺序转移、长轮询每用户 4 个上限；复现测试见文末“代码审查问题修复”一节。
- 正在做：无。
- 剩余：无（Dockerfile 未能在 Pod 内构建镜像验证，Pod 无 Docker 守护进程）。
- 关键决定与约定：单 npm 包；`shared/`（纯规则 + 接口类型 `shared/api.ts`）、`server/`（Fastify，`buildApp` 供集成测试进程内启动）、`web/`（Vite + React，构建到 `dist/web`）；服务端入口 `dist/server/main.js`；集成测试每个文件用 `startServer(label)` 建 schema `it_<运行号>_<label>` 并在结束时删除；e2e 用 schema `e2e_<运行号>`，`globalTeardown` 删除；单个 e2e：`npm run build && npx playwright test e2e/<文件>.spec.ts -g "<用例名>" --project=desktop`。
- 下一步：交代码审查（S11）复核修复。

### 实现中自定的事项（批次 1）

1. **德扑房主离开后房主转移**：房主离开德扑房间时，房主身份交给座位号最小的另一名真人玩家。原因：规格只规定“房主开始/添加电脑”，房主离开后若无人可开始，剩余玩家无法继续。影响：留在房间的真人玩家。已作为需要决定的事项提出。
2. **大厅房间列表按创建时间倒序**。原因：新房间更可能在等人。影响：大厅显示顺序，不影响验收。
3. **象棋人机房间中电脑的名称为“电脑”**，德扑电脑为“电脑1”“电脑2”…（后者按技术方案）。影响：界面显示。
4. **德扑房主在 `result` 阶段（结算完成后、自动下一手前）可以点“开始”立即开始下一手**；结算进行中返回 `HAND_IN_PROGRESS`。原因：技术方案只写了 `waiting` 时可开始，`result` 时未写；立即开始不改变任何规则。影响：房主。
5. **积分 / 筹码结算写库失败时重试 3 次（间隔 1 秒）**，按技术方案；未新增数值。
6. 象棋“认输”按钮不弹确认框（避免浏览器对话框阻断自动化测试与手机操作）。

### 代码审查问题修复（S11 退回，第 2 轮）

每个问题先写复现测试，在旧代码上确认失败，修改后通过。

1. **真人离开后房间关闭时筹码未结算**（FR-R02、H-15、AC-17）：`PokerGame.dispose` 在一手牌仍在进行（只剩电脑未弃牌）时，对已投入筹码的真人按“负的已投入额”结算后再关闭。复现：`tests/integration/poker.test.ts`“一名真人加两名电脑：投入后离开，余额减少投入额”。
2. **未弃牌者投入为 0 时底池无人赢得**（FR-P08）：`shared/poker.ts` 的 `computePots` 在没有投入大于 0 的未弃牌者时，把未弃牌者作为有资格者。复现：`tests/unit/poker-rules.test.ts`“未弃牌者投入为 0 时仍有资格……”、`tests/integration/poker.test.ts`“小盲与大盲都离开后，剩下未投入的玩家赢得全部底池”。
3. **房主离开后新房主按座位号而非加入顺序**（H-07）：`PokerGame` 记录真人加入顺序，房主离开后交给最早加入的真人。复现：`tests/unit/rooms.test.ts`“房主离开后，最早加入的真人成为新房主”。批次 1“实现中自定的事项”第 1 项（按座位号最小）以本条为准作废，不再作为需要决定的事项。
4. **长轮询每用户上限**（技术方案“SLO、限制”）：`RoomManager` 按用户统计大厅与房间状态的挂起请求，超过 4 个时最早的一个立即答复。复现：`tests/unit/rooms.test.ts`“长轮询每用户上限”两项。

### 实现中自定的事项（S11 退回修复）

无（4 项均按规格与技术方案已有规定实现；长轮询上限 4 个为技术方案给定数值）。
