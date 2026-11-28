# 实现报告

## 批次 1

### 进度

- 已完成的验收标准：AC-1～AC-19 全部完成（接口层由集成测试覆盖，界面由端到端用例覆盖桌面与手机视口）。
  - AC-1、AC-2：`tests/integration/auth.test.ts`、`e2e/lobby.spec.ts`
  - AC-3～AC-10、AC-14、AC-15（象棋）、AC-17：`tests/integration/xiangqi.test.ts`、`e2e/lobby.spec.ts`、`e2e/games.spec.ts`
  - AC-11～AC-13、AC-15（德扑）、AC-16、AC-18：`tests/integration/poker.test.ts`、`e2e/games.spec.ts`
  - 开发者检查测试组：“牌型比较”“边池分配”（`tests/unit/poker-rules.test.ts`）、“视图裁剪”（`tests/unit/views.test.ts`）
  - AC-19：e2e 的 `desktop` 与 `mobile`（Pixel 7）两个项目
- 正在做：无。
- 剩余：无（Dockerfile 未能在 Pod 内构建镜像验证，Pod 无 Docker 守护进程）。
- 关键决定与约定：单 npm 包；`shared/`（纯规则 + 接口类型 `shared/api.ts`）、`server/`（Fastify，`buildApp` 供集成测试进程内启动）、`web/`（Vite + React，构建到 `dist/web`）；服务端入口 `dist/server/main.js`；集成测试每个文件用 `startServer(label)` 建 schema `it_<运行号>_<label>` 并在结束时删除；e2e 用 schema `e2e_<运行号>`，`globalTeardown` 删除；单个 e2e：`npm run build && npx playwright test e2e/<文件>.spec.ts -g "<用例名>" --project=desktop`。
- 下一步：交代码审查（S11）。

### 实现中自定的事项（批次 1）

1. **德扑房主离开后房主转移**：房主离开德扑房间时，房主身份交给座位号最小的另一名真人玩家。原因：规格只规定“房主开始/添加电脑”，房主离开后若无人可开始，剩余玩家无法继续。影响：留在房间的真人玩家。已作为需要决定的事项提出。
2. **大厅房间列表按创建时间倒序**。原因：新房间更可能在等人。影响：大厅显示顺序，不影响验收。
3. **象棋人机房间中电脑的名称为“电脑”**，德扑电脑为“电脑1”“电脑2”…（后者按技术方案）。影响：界面显示。
4. **德扑房主在 `result` 阶段（结算完成后、自动下一手前）可以点“开始”立即开始下一手**；结算进行中返回 `HAND_IN_PROGRESS`。原因：技术方案只写了 `waiting` 时可开始，`result` 时未写；立即开始不改变任何规则。影响：房主。
5. **积分 / 筹码结算写库失败时重试 3 次（间隔 1 秒）**，按技术方案；未新增数值。
6. 象棋“认输”按钮不弹确认框（避免浏览器对话框阻断自动化测试与手机操作）。
