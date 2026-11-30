# 全员开放 AI 评分与 AI 出题：管理员部署清单

本清单把上海试点的 AI 功能从名单制改为全员开放：

- **AI 评分**：团队 `r24-pilot` 的有效主播，提交发给本人或全团队的作业后自动评分。只覆盖 1–15 题的作业，这是评分程序可处理的范围；16 题及以上的作业仍显示为未开通自动评分，由运营人工复核。
- **AI 出题**：所有有效运营都能一键出题或解析题目。

代码默认保持关闭。下列步骤需由具备上海 CloudBase、数据库和 GitHub 管理权限的人员按顺序执行。

## 0. 上线前确认

- **地区与授权**：评分在 GitHub Actions 上调用 OpenAI，员工提交的回答文字会发送给 OpenAI。请负责人确认员工所在地区及数据处理符合 OpenAI 的使用授权。
- **费用**：按用户要求不设日上限。试点允许任何人填写姓名自动开通账号，拿到网址的人都能消耗模型额度。紧急关闭方式见第 6 节。
- **同步出题通道**：未设置 `TCL_R24_DRAFT_PROVIDER` 时，上海函数使用原模型配置。上海运营端已启用第 7 节的 GitHub 异步出题。
  - 腾讯混元：上海现网使用 `TCL_R24_SYNC_AI_MODEL_PROVIDER=cloudbase` 和 `TCL_R24_SYNC_AI_MODEL_ID=hy3`，部署时保留这两个值
  - 已部署的 AI 网关：`AI_GATEWAY_URL` 与 `AI_GATEWAY_TOKEN`

## 1. 数据库（上海试点库，用试点表的所有者执行）

1. 确认 [共享评分队列](schema-repository-scoring-shared.sql) 已安装，即 schema `r24_repo_scoring` 存在。
2. 执行一次 [全员模式迁移](schema-repository-scoring-open.sql)。
   - 该迁移为单一事务。
   - 重复执行会因数据表已存在而失败，不会改动数据。
   - 原有精确名单继续有效。
3. 开启团队全员评分：

   ```sql
   insert into r24_repo_scoring.open_grants(team_id) values ('r24-pilot');
   ```

4. 可选：若要给出题设置超过 20 次的日上限，执行 [日限额扩展](schema-ai-drafts-limit.sql)。不设上限时无需执行。

## 2. 上海函数 `tcl-r24-sync`

部署本分支经 `cloudbase/stage.mjs` 暂存的函数代码，并设置以下环境变量：

| 变量 | 值 |
| --- | --- |
| `TCL_R24_SYNC_AI_ENABLED` | `true` |
| `TCL_R24_SYNC_AI_OPERATOR_IDS` | `*`（所有有效运营） |
| `TCL_R24_SYNC_AI_DAILY_LIMIT` | 留空或删除（不设上限）。需要封顶时填 1–10000 的整数 |
| `R24_REPO_WAKE_ENABLED` | `true` |
| `R24_WAKE_CALL_PROOF` | 为这两个函数单独生成的随机调用凭据，例如 32 个随机字节的 64 位十六进制文本。通过私密配置写入主函数 |

主函数继续使用 `TCB_QcsRole` 处理作业、音频和出题。应用首次保存有评分资格的交卷并确认评分状态为等待中后，通过上海 SCF 的 `Invoke` 接口异步调用 `default/tcl-r24-score-wake`。调用内容只有固定信号和调用凭据。重试已保存的交卷会直接返回原回执。

## 3. 上海唤醒函数和 GitHub App

1. 将 GitHub App 安装到私库 `lijianjun004-star/tcl-r24-score-archive`，授予 Actions 读写、Metadata 只读。将 App 的私钥作为多行文本存入上海 SSM 凭据 `r24-shanghai-github-wake` 的 `v1` 版本。
2. 在本目录安装锁定依赖，然后执行 `python3 package-wake.py <新 ZIP 路径>`。将 ZIP 部署为上海 `default` 命名空间下的按需 Event 函数 `tcl-r24-score-wake`，使用 Node.js 20.19、入口 `index.main` 和 30 秒超时，触发器数量为零。
3. 唤醒函数使用专用角色 `R24ShanghaiScoreSyncRole`。为它授予读取上述单条凭据的 `ssm:GetSecretValue` 权限。主函数身份需要能调用该唤醒函数。
4. 按下表配置唤醒函数。调用凭据的摘要按主函数所存文本的 UTF-8 字节计算，不带换行。

| 唤醒函数变量 | 值 |
| --- | --- |
| `R24_WAKE_CALL_PROOF_SHA256` | 调用凭据的 SHA-256 十六进制摘要 |
| `R24_REPO_WAKE_ENABLED` | `true` |
| `R24_REPO_WAKE_REPOSITORY` | `lijianjun004-star/tcl-r24-score-archive` |
| `R24_REPO_WAKE_REPOSITORY_ID` | `1474053872` |
| `R24_REPO_WAKE_APP_ID` | `5966109` |
| `R24_REPO_WAKE_INSTALLATION_ID` | `186820782` |
| `R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_NAME` | `r24-shanghai-github-wake` |
| `R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_VERSION` | `v1` |

上线前可使用主函数的角色和 `checkScoreWakeConnection` 验证内部调用。收到 `connection_check` 后，唤醒函数确认身份并直接返回。正常交卷才发送 `submission_saved` 到私库工作流 `r24-private-score-archive.yml`。唤醒失败时交卷仍然有效，定时工作流也可处理队列中的任务。实际出分时间取决于 GitHub 排队和评分耗时。

## 4. 私库 `tcl-r24-score-archive`

1. 合并"处理到队列清空"的评分程序改动：
   - 每次运行处理到队列清空。
   - 6 分钟后不再领取新任务，单次最多 100 份。
2. 确认仓库变量 `R24_SHANGHAI_HTTPS_SCORING_ENABLED` 未设为 `false`。

## 5. 验收（不手动触发）

1. 用合成运营「Claude验收运营1128」发布一份 1 题作业。
2. 用合成主播「Claude验收主播1128」领取。作业列表中该作业应显示 `autoScore: true`。
3. 主播只点一次「完成并提交」：
   - 不点「发起 AI 评选」。
   - 不手动运行 GitHub 工作流。
4. 记录以下时间：
   - 提交时间
   - 私库运行开始时间（事件应为 `workflow_dispatch`，由 GitHub App 发起，`signal=submission_saved`）
   - 出分时间
5. 主播与运营分别刷新，核对总分和逐题评语一致。
6. 用该运营在「AI 出题草稿」实际生成一次，核对返回的草稿为 `degraded:false`、提供方及模型正确，记录用量，并检查题面、参考答案和评分点。

## 6. 紧急关闭与回退

| 目的 | 操作 |
| --- | --- |
| 停止全员评分（保留名单） | `delete from r24_repo_scoring.open_grants where team_id = 'r24-pilot';`。未处理的任务随之失效，重新开启不会复活它们 |
| 暂停所有新评分调用 | 私库设置 `R24_SHANGHAI_HTTPS_SCORING_ENABLED=false` 和 `R24_REPO_SCORING_ENABLED=false`，并停止正在运行的评分工作流。上海函数设置 `TCL_R24_SYNC_AI_ENABLED=false`，这会同时关闭手动评分和 AI 出题。已经发给模型的调用可能仍会完成。队列与已有成绩保留，恢复后继续处理仍有效的授权 |
| 停止事件唤醒 | `R24_REPO_WAKE_ENABLED=false`。该开关同时控制交卷评分和异步出题的事件唤醒 |
| 停止 AI 出题 | `TCL_R24_SYNC_AI_ENABLED=false`，或把 `TCL_R24_SYNC_AI_OPERATOR_IDS` 改回运营 ID 名单 |
| 给出题加日上限 | `TCL_R24_SYNC_AI_DAILY_LIMIT` 填数字；超过 20 先执行第 1 节第 4 步 |

## 7. GitHub 异步出题

本节说明上海运营端异步出题的部署、验收和故障处理。上海入口实际运行的版本与实测结果以项目发布记录为准。[项目发布记录](../../../AI_CONTEXT.md)

### 部署顺序

1. 在上海试点库以迁移所有者执行一次 [出题队列迁移](schema-openai-draft-jobs.sql)。迁移在单个事务内新建 `r24_draft_jobs` 和专用 RPC，同名对象会使整次安装中止。配置数字日限额时，先核实第 1 节的配额 RPC 及其支持范围。
2. 将出题工作流和程序合并至私库 `lijianjun004-star/tcl-r24-score-archive` 的 `main`。工作流文件为 `.github/workflows/r24-private-draft.yml`，使用评分工作流已使用的仓库级 OpenAI 密钥。仓库变量 `R24_SHANGHAI_DRAFT_ENABLED=false` 暂停这个工作流，未设置该变量时工作流允许运行。
3. 更新上海唤醒函数，使 `draft_requested` 转发到出题工作流。更新主函数，使 `/worker/drafts/` 使用出题专属 OIDC audience `r24-sh-draft-main-v1`，并部署支持查询任务进度的试点页面。沿用第 2、3 节的角色、调用凭据和原有评分配置。
4. 确认运营提交的产品资料允许由 OpenAI 处理。保留运营授权 `TCL_R24_SYNC_AI_ENABLED`、`TCL_R24_SYNC_AI_OPERATOR_IDS` 和既有日限额设置；在主函数最后设置 `TCL_R24_DRAFT_PROVIDER=github_openai`。原 `TCL_R24_SYNC_AI_MODEL_PROVIDER` 和 `TCL_R24_SYNC_AI_MODEL_ID` 继续供同步模式和已有功能使用。

### 一次正常验收

合成运营打开「发布作业 → AI 出题草稿」，选择文件，核对浏览器解析出的正文。把一条可核对的事实改为新的合成值，选 3 题，点击一次「AI 一键出题」。

| 检查点 | 预期 |
| --- | --- |
| 运营权限 | `GET /assignments/draft` 返回 `available:true`、`mode:"github_openai"` |
| 创建任务 | `POST /assignments/draft` 返回 HTTP 202、任务 UUID 和状态。只发送运营核对的正文、板块、平台、题数与请求编号 |
| 自动执行 | 私库运行来自 `workflow_dispatch`，信号为 `draft_requested`。工作流日志只记录完成和失败数量或固定错误。核对时可记下运行链接和发生时间 |
| 读取结果 | 原运营读取 `GET /assignments/draft/jobs/<uuid>`。完成状态含 `source:"openai_repository"`、`model:"gpt-6.1-terra"`、`degraded:false`、与任务相同的 `requestId` 和实际输入、输出、总 token 数 |
| 人工复核 | 核对题面、参考话术、评分点及编辑后的事实。生成最多返回所选题数，每题 1–5 个评分点。测试可在草稿预览结束；正式使用时由运营确认并点击发布 |

### 容量、期限与重试

| 环节 | 运行行为 |
| --- | --- |
| 资料与题数 | 每个任务最多 20,000 个 UTF-16 码元，API 接受 1–15 题。服务端校验板块与平台后构建指令，整份指令上限 128 KiB。原文件在浏览器解析 |
| 入队与日限额 | 浏览器生成 UUID。同一运营、团队、UUID、指令和题数重试会返回原任务；改动输入复用该 UUID 返回 HTTP 409。配置数字限额时，仅首次成功入队按上海日期占用一次，超限返回 HTTP 429 并回滚新任务。任务后续失败也占用这一次 |
| 排队与唤醒 | 首次入队触发唤醒。持续查询同一排队任务时，数据库最多每两分钟授权一次补唤醒。排队超过 15 分钟会超时。GitHub 启动时间随调度情况变化 |
| 执行与并发 | 私库出题工作流串行运行，每轮串行处理最多 100 份，开始 6 分钟后停止领取新任务。已领取任务的数据库执行期限是 10 分钟。OpenAI 请求使用低推理强度、最多 8192 个输出 token、90 秒超时 |
| 结果写回 | 一次领取只允许一次模型调用。写回回执在网络异常时可用同一租约重发一次。已领取但未确认完成的任务在期限届满后显示失败，错误恢复不会自动重复调用模型 |
| 资料保留 | 领取时数据库清除指令正文。未领取而超时的任务在清理时清除正文。任务记录自入队 24 小时起停止对运营可见，实际删除随查询、领取或清理 RPC 执行。运营的读取范围限定为其本人和所属团队 |

候选的定时工作流计划每天北京时间 02:37 运行，领取时同时清理到期记录。若首次事件唤醒失败且运营已关闭标签页，任务可能在下一次定时运行前过期。同一账号刷新原标签页可从草稿面板重新查询；仍在排队时，查询可触发补唤醒。查询编号保存在标签页的会话存储中，关闭标签页后浏览器可能清除它。

暂停工作流且系统没有查询或领取时，可由受授权的服务端调用 `public.tcl_r24_sync_v1_draft_cleanup()`。每次最多处理 10,000 条到期记录，达到上限时可再次执行。

### 故障与回退

| 信号或目标 | 处理 |
| --- | --- |
| 409 `DRAFT_CLIENT_UPDATE_REQUIRED` | 旧页面尚未传入请求编号。刷新试点页面后重新发起，此次请求未入队 |
| 429 `AI_DRAFT_LIMIT` | 查询配置的上海日限额。保留现有已创建的任务，超限请求没有创建新任务 |
| 503 `AI_DRAFT_QUEUE_UNAVAILABLE` 或提交响应丢失 | 使用原账号和同一 UUID 查询进度。确认需要重送时复用同一 UUID 与相同输入 |
| `AI_DRAFT_QUEUE_TIMEOUT` / `AI_DRAFT_RUN_TIMEOUT` | 分别核对事件唤醒与私库排队时间、工作流领取后的运行及写回。执行超时可能已产生模型费用 |
| `DRAFT_MODEL_ERROR` / `INVALID_AI_JSON` | 核对出题工作流、模型可用性及回执格式。由运营决定是否发起新任务，新 UUID 表示新的模型尝试 |
| 恢复同步出题 | 移除主函数的 `TCL_R24_DRAFT_PROVIDER`，刷新页面会恢复原出题通道。切换后原异步任务查询入口关闭；若要保留可查看的在途结果，先让运营完成复核 |
| 紧急暂停异步模型消费 | 将私库变量 `R24_SHANGHAI_DRAFT_ENABLED=false`，并取消正在执行的出题工作流。已发出的模型调用可能计费。同步回退与暂停私库工作流是两个独立操作 |
