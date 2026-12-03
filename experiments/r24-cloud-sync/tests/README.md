# R24 作业跨设备浏览器复验

准备 Node.js 22+、Python 3 和 Chromium。在当前目录安装依赖后，指定由 `stage-site.py` 生成的静态候选。

```sh
npm ci
TCL_TEST_SITE_DIR=/path/to/staged-site npm test
TCL_V2_LOCAL=1 TCL_TEST_SITE_DIR=/path/to/staged-site node v2-smoke.mjs
```

默认 Chromium 路径为 `/usr/bin/chromium`，可用 `CHROMIUM_EXECUTABLE` 覆盖。本机模式连接 127.0.0.1，使用真实的业务 API 处理器和内存数据，写入在测试结束后消失。

常规回归用例覆盖跨浏览器发布、领取、提交，服务端已经写入但首个响应丢失后的重试去重，已登记姓名与设备的登录兼容，设备码生成确认及失败反馈、角色隔离与本机体验。刷新回归在配置与作业响应延迟期间检查云同步加载提示、已绑定状态、未提交复盘恢复、导航后作业计数更新及原回答。V2 流程用例新增以下检查。

一键出题回归分别模拟 OpenAI 网关和腾讯云混元 SDK 的响应。只有已开放的运营会看到按钮。测试分别核对文字和表格的草稿、失败与兜底反馈、人工确认后发布的作业以及主播看到的弹幕。运行 `node --test backend/tests/*.test.mjs cloudbase/test/*.test.mjs tests/assignment-drafts.test.mjs` 可在试点工程目录执行服务端回归。真实网关的身份、协议、超时和计费须单独联调。[上线前联调步骤](../cloudbase/README-CloudBase.md#私有网关联调)

- 两名合成测试人员分别自动开通。运营发布合成 XLSX，主播搜索领取并提交三题文字及 Chromium 合成录音。
- 运营刷新后看见该次提交和逐题文字，并验证至少一段云端音频可播放。
- 检查生成器显示、剪贴板和下载文件的 28 字符设备码逐字节一致。
- 独立浏览器选错角色时按原角色显示；已更换的旧码失效；全角与空白粘贴规范化后绑定成功并读取原提交；第三个浏览器重复使用得到 `CODE_USED`。
- 绑定浏览器刷新后验证设备凭证并直接进入。
- 本机模式可加 `TCL_V2_DELAY_ASR=1` 模拟首次加载模型较慢，确认核对后的人工答案和逐题录音仍可提交。

`node v2-smoke.mjs` 的默认目标是上海公网试点，实际写入两条合成账号、一份作业、一次领取、一次提交及最多三段录音。仅在已授权的发布验收中采用此模式。脚本将目标限定在试点网址及 API，输出脱敏步骤和 HTTP 状态计数。复验旧版时用 `TCL_V2_EXPECTED_VERSION` 指定页面短版本。需要代理时用 `TCL_PILOT_PROXY` 指定。实体手机、微信和真人口播均需单独验证。

## 评选与网关回归

在当前试点工程目录运行以下命令。`tests/browser.test.mjs` 使用本地业务 API、两个独立浏览器会话及可控的模拟模型。设置 `TCL_EVAL_SCREENSHOTS` 指定截图输出目录。真实模型联调由管理员在获准的环境执行。

```sh
node --test backend/tests/*.test.mjs cloudbase/test/*.test.mjs tests/assignment-drafts.test.mjs
node --test tests/evaluation-ui.test.mjs tests/gateway-roundtrip.test.mjs singapore-gateway/server.test.cjs
TCL_TEST_SITE_DIR=/path/to/staged-site TCL_EVAL_SCREENSHOTS=/path/to/screenshots node --test tests/browser.test.mjs
```

复验双端流程时先对照逐题评选与本人作答，再核对运营回看的是同一次提交。Chromium 在 375px 和 390px 校验网关记录，在 393px 校验混元记录。三个宽度均检查开播前及直播中的关闭按钮、横向滚动和浏览器异常。混元用例还核对额度用完的提示、草稿确认和双方看到的模型名称。HTTP 回环用例通过打包所用的网关服务端实现处理两类请求，上游使用测试替身。

## 标准模板评分要点

表头恰为「评分要点」的列只按中文分号、英文分号和换行拆分，单条要点内的顿号和逗号保持原样。其他要点表头和 JSON 沿用 QA3 规则。`stage-site.py` 在构建时修补 QA3 的 `lib/qa-import.js`；原文件与固定内容不一致时会停止构建。在仓库根目录运行以下命令，需要 Node.js 22+。测试读取仓库内固定的 QA3 包，比较修补前后的拆分结果。

```sh
python3 -B experiments/r24-cloud-sync/tests/test_qa_import_points.py -v
```

`browser.test.mjs` 的「standard template keeps 、 and ，」用例在 390px 下用含顿号、逗号的模板走两个入口。「导入训练资料」保存后，回读 IndexedDB 中的要点；「发布作业」只核对预览，不发布，并确认没有写请求。

## 仓库异步评分的静态门禁

在仓库根目录运行自测，再扫描准备发布的 Git 提交。准备提交时也可用 `--cached` 核对已暂存的 Git 树。

```sh
python3 experiments/r24-cloud-sync/tests/test_scan_gateway.py -v
python3 experiments/r24-cloud-sync/tests/scan-gateway.py --tree HEAD
```

上海页面、后端、云函数和交付归档中的官方模型域名及密钥变量名均会被报告。新加坡网关沿用原有两处声明。仓库评分目录中，许可范围只含已审阅文件内各自的精确引用行。三个持有模型 Secret 的工作流按文件路径和完整 SHA-256 核对。更改触发事件、权限或步骤后，需要重新审阅该工作流再更新摘要。实际密钥形态的字串和可疑的直接日志输出仍分别检查。

扫描输出分别列出新加坡声明、仓库评分声明、异常与未扫描项。以退出码、findings、coverage-gaps 和声明位置一起判断结果；人工复核仍需检查业务数据流和运行时配置。
