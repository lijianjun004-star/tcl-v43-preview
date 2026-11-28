# 全员开放 AI 评分与 AI 出题：管理员部署清单

本清单把上海试点的 AI 功能从名单制改为全员开放：

- **AI 评分**：团队 `r24-pilot` 的有效主播，提交发给本人或全团队的作业后自动评分。只覆盖 1–15 题的作业，这是评分程序可处理的范围；16 题及以上的作业仍显示为未开通自动评分，由运营人工复核。
- **AI 出题**：所有有效运营都能一键出题或解析题目。

代码默认保持关闭。下列步骤需由具备上海 CloudBase、数据库和 GitHub 管理权限的人员按顺序执行。

## 0. 上线前确认

- **地区与授权**：评分在 GitHub Actions 上调用 OpenAI，员工提交的回答文字会发送给 OpenAI。请负责人确认员工所在地区及数据处理符合 OpenAI 的使用授权。
- **费用**：按用户要求不设日上限。试点允许任何人填写姓名自动开通账号，拿到网址的人都能消耗模型额度。紧急关闭方式见第 6 节。
- **出题模型通道**：AI 出题由上海函数直接调用模型，不经过 GitHub。请确认以下二选一已可用：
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
| 停止提交后唤醒 | `R24_REPO_WAKE_ENABLED=false` |
| 停止 AI 出题 | `TCL_R24_SYNC_AI_ENABLED=false`，或把 `TCL_R24_SYNC_AI_OPERATOR_IDS` 改回运营 ID 名单 |
| 给出题加日上限 | `TCL_R24_SYNC_AI_DAILY_LIMIT` 填数字；超过 20 先执行第 1 节第 4 步 |
