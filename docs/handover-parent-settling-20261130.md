# 交接：父子工单收尾（2026-11-30）

## 1. 一句话现状

父子工单收尾已实现并合入主线 `p0-local-source`（`ef7afe1`），线上 `superagent-sp` 已按新构建重启并稳定运行（systemd 单元、端口 3083、`NRestarts=0`）；**断着的**只有 `fork/p0-local-source` 落后 8 个提交未拉、以及没有远端分支/PR（本机无 GitHub 账号）；成本未取（见第 8 节）。

## 2. 仓库/系统分列

| 路径 | 角色 | 谁生产 / 谁消费 |
| --- | --- | --- |
| `/media/joe/E2/superagent/dsh-superagent-prototype` | 主线 checkout，分支 `p0-local-source`；**线上运行代码的来源**（profile 的插件软链指向这里） | 人/agent 改源码并 `pnpm build`；`superagent-sp` 运行时消费 `lib/` |
| `/media/joe/E2/superagent/tickets-sp/parent-settling-266709163c32` | 本工单 worktree，分支 `agent/parent-settling-266709163c32`（与主线同内容，已合入） | ticket 流程生产；保留作留档 |
| `/media/joe/E2/superagent/workclone-super` | 历史合并来源仓 | 本次未使用 |
| `/home/joe/.dsh/profiles/superagent-sp` | 运行 profile：`cordis.patch.yml`（stateDir、webserver 3083、llm-pi-ai providers、Feishu）、`node_modules/dsh-superagent` → 软链到上面的主线 checkout | 运维改配置；`dsh` 启动时读 |
| `/media/joe/E2/superagent/state-sp` | 运行状态：数据库、锁、worker-bin、worker-gitconfig | `superagent` 插件读写 |
| `~/.config/systemd/user/dsh-superagent-sp.service`（Drop-In `glmkey.conf`） | 生产属主：`Restart=always`、`RestartSec=10`、日志 append 到 `~/.dsh/superagent-sp.log` | systemd |
| `~/.dsh/bin/start-superagent-sp` | launcher：source `~/.dsh/secrets/worker.env`、设代理、校验三个 key 后 `exec dsh --profile superagent-sp` | 单元 `ExecStart` |

同名不同物，别混：**插件源码**（`src/` → `lib/`）与**运行实例**（systemd 单元 + profile + stateDir）是三件东西；`lib/` 不入 git，改了 `src/` 不 build 不重启，线上没变。

## 3. 已落地

| commit | 内容 | 验证状态 |
| --- | --- | --- |
| `1fcc96c` | 主体：父工单有未结束子工单时 `ready`/`dropped` 不结束，停在 `children` stage；`purpose=result` 判 `notReady`；最后一个子工单结束加唤醒 note；父被 stop 或线程关闭时给未结束子工单加收尾 note；`TICKET_STATES` 加 `children`；面板标签 `等待子工单` / `Waiting for children`；docs 001/003/007 同步 | 已合主线 |
| `9992acd` | `Working` 筛选并入 `children` 阶段的父工单（`src/app/views/tickets.ts:43`），不加新页签；docs/005 说明 | 已合主线 |
| `06cda0c` | Merge `1fcc96c` 进 `p0-local-source` | 已在主线 |
| `ef7afe1` | Merge `9992acd` 进 `p0-local-source`（当前 HEAD） | 已在主线，已随构建上线 |

累计相对基线 `1bb8ed8`：**21 文件 +213/−49**。设计要点：父工单不结束而是换一个 stage，是因为「结果还没齐」和「等人验收」是两件事；子工单全部结束后计数归零，stage 自动回到 `person/review`，所以 `children` **不是死胡同**，即使唤醒 note 投递失败也会落回人工验收。

## 4. 测试实况

```
$ cd /media/joe/E2/superagent/dsh-superagent-prototype
$ LC_ALL=C LANG=C env -u GIT_CONFIG_GLOBAL npx vitest run
 Test Files  60 passed (60)
      Tests  1234 passed (1234)
```

`pnpm typecheck`（`tsc --noEmit`）干净。

默认中文 locale 下是 **1233 passed / 1 failed**，失败为既有环境问题，不是本次引入：

```
FAIL tests/environment.spec.ts > ticket directory check > fails when git cannot read the repository's configuration, instead of passing it
AssertionError: expected [Function] to throw error matching /bad config/ but got 'fatal: 文件 .git/config 中错误的配置行 1'
 ❯ tests/environment.spec.ts:154:32
```

该用例断言 git 的英文错误文案；本机 git 输出中文。**复跑一律带 `LC_ALL=C`**。

## 5. 未完成

| # | 事项 | 现状（证据） | 阻塞点 |
| --- | --- | --- | --- |
| 1 | 拉 `fork/p0-local-source` 的 8 个提交 | `git branch -vv`：`p0-local-source ef7afe1 [fork/p0-local-source: 领先 24，落后 8]` | 需人决定是否纳入，先 `git log --oneline HEAD..fork/p0-local-source` 看内容 |
| 2 | 远端分支 / PR | 无 | 本安装无 GitHub 账号，只能本地分支 + patch |
| 3 | 清理已合并的 worktree 与分支 | `git worktree list` 仍有 `tickets-sp/parent-settling-266709163c32`；分支已合入 | 仅留档选择，非技术阻塞 |
| 4 | 成本对账 | 未取 provider usage | 见第 8 节 |

## 6. 已知缺陷（未开票）

1. **`GET /orchestrator/api/tickets?state=children` 静默退化成 `open`**：`src/app/api.ts:12` 的 `TICKET_FILTERS` 无 `children`，`src/app/http.ts:140` 用 `z.enum(TICKET_FILTERS).catch('open')` 兜底。面板不走这条路（`Working` 已覆盖），但外部调用方会拿到 `open` 而毫无提示。
2. **部署双属主会互打死**：systemd 单元 `enabled` 且 `Restart=always`，若再手工 `tmux` 起一份同 profile，后启动者必然 `listen EADDRINUSE 127.0.0.1:3083`。交接前实测该循环已累计 **8519 次**重启（每次约 14 秒 CPU 白烧）。本次已改为单元单属主，风险仍在：任何人按老习惯手工起 tmux 就会复发。
3. **「执行中」页签会列出 `stage=children` 的行**：有意为之（docs/005 括注说明）；若产品侧认为该页签只应表示「正在跑」，需要再讨论。
4. **默认 locale 下 1 条测试失败**（第 4 节），属环境而非代码。

## 7. 运行方式

```bash
# 起 / 停 / 重启（重启前必须 build，否则线上仍是旧产物）
systemctl --user start   dsh-superagent-sp
systemctl --user stop    dsh-superagent-sp
cd /media/joe/E2/superagent/dsh-superagent-prototype && pnpm build && systemctl --user restart dsh-superagent-sp

# 健康检查：exit 0 正常；1 停止/重复/不可达/运行时报错；2 某组件报错（需人）；3 等部署
cd /media/joe/E2/superagent/dsh-superagent-prototype && scripts/dsh-superagent status --profile superagent-sp

# 端口与状态
ss -lntp | grep 3083
systemctl --user show dsh-superagent-sp -p ActiveState -p NRestarts -p MainPID

# 面板 URL（带 token）在日志里取；不要写进文档或聊天
grep -o 'dsh web: http://127.0.0.1:3083/?token=[A-Za-z0-9_-]*' ~/.dsh/superagent-sp.log | tail -1
```

- 凭据：`~/.dsh/secrets/worker.env`（`OPENROUTER_API_KEY`/`DEEPSEEK_API_KEY`/`GLM_API_KEY`，另含 Feishu 应用凭据）与 `~/.dsh/glm-api-key.env`（单元 Drop-In 的 `EnvironmentFile`）。launcher 缺任一个 key 直接 `exit 1`。
- 网络前提：`HTTP_PROXY`/`HTTPS_PROXY` 默认 `http://127.0.0.1:10808`，`NO_PROXY` 显式排除 `api.github.com,github.com,codeload.github.com,objects.githubusercontent.com`（GitHub 走代理会偶发读取失败）。
- 配置：改 `~/.dsh/profiles/superagent-sp/cordis.patch.yml` 后需重启单元。
- 生效判据（本次用的方法）：`lib/*.js` 的 mtime < 单元 `ExecMainStartTimestamp`，且 `lib` 内含新字符串（如 `Waiting for children`）。

## 8. 成本账

未取。本轮没有调用 provider 的 usage 接口，也不据估算填数：给了数字就是假账。

已确知的部分：本节会话时间窗 **2026-11-30 17:33 → 18:21（约 48 分钟）**，投入的算力是本机 agent 会话，未产生额外的模型 API 调用预算记录；主要磁盘/CPU 开销来自 4 次全量 vitest（每次约 50 秒）+ 1 次 `pnpm build`（约 6 秒）。要补真账：从 provider 控制台取 17:33–18:21 的 usage 差额，再与同期谁在跑（另有 ticket worker 会话）区分。

## 9. 数据与状态路径 + 接手第一步 + 不要再做的事

可直接 `cd` 的路径：

```
/media/joe/E2/superagent/dsh-superagent-prototype          # 源码/主线
/media/joe/E2/superagent/tickets-sp/parent-settling-266709163c32   # 工单 worktree + change.patch（51467 B，1bb8ed8→9992acd 全量）
/media/joe/E2/superagent/state-sp                          # 运行状态/DB/锁
/home/joe/.dsh/profiles/superagent-sp                      # 运行 profile
/home/joe/.dsh/superagent-sp.log                           # 单元日志（含面板 token URL）
```

接手第一步：

1. `cd /media/joe/E2/superagent/dsh-superagent-prototype && git log --oneline -3` 确认 HEAD 是 `ef7afe1`、工作区干净。
2. `systemctl --user is-active dsh-superagent-sp` 应为 `active`；`scripts/dsh-superagent status --profile superagent-sp` 应 exit 0 且 `pids` 只有一个。
3. `LC_ALL=C npx vitest run` 复跑基线，期望 `60 passed / 1234 passed`。
4. `git log --oneline HEAD..fork/p0-local-source` 看那 8 个提交，再决定拉不拉（先看 diff，别直接 merge 进 `p0-local-source`）。
5. 清理可选项：`git worktree remove tickets-sp/parent-settling-266709163c32` + `git branch -d agent/parent-settling-266709163c32`。

不要再做的事：

- 不要再手工 `tmux new-session … dsh --profile superagent-sp`：与 systemd 抢 3083，历史 8519 次崩溃重启就是这么来的。
- 不要只 `restart` 不 `build`：线上跑的是 `lib/*.js`，源码改了不 build 等于没改。
- 不要相信「测试全过」而不看 locale：默认中文下是 1233/1234，必须 `LC_ALL=C`。
- 不要用 `git status` 或工单状态判断有没有产出：本工单的改动曾长期只存在于工作区（未提交、未合分支），只看状态会误判为零产出。
- 不要给 `TICKET_FILTERS` 加 `children` 页签：`Working` 已覆盖；加了要连带改 HTTP 枚举、中英文案、docs/005 和面板测试。
- 不要把 `lib/` 当源码改：它是构建产物，下次 build 会被覆盖。
