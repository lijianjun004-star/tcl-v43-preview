# R24 上海试点标准题目模板验收

适用分支为 `feat/r24-shared-score-live`，本地候选为 `.13-shared.5`。本次只读获取上海现网 `.13-shared.4` 清单，所有新功能验收在本地运行。线上模板入口发布状态为 **NOT RUN**。

## 下载与使用

直播运营可在「导入训练资料 → 上传问答文件」或「发布作业 → 导入已有题目的 Excel」旁点击「下载标准导入模板（.xlsx）」。两个入口指向同一份站内静态文件，浏览器建议文件名为 `TCL练播房-R24标准导入模板.xlsx`。保留六列表头，每行一题，多个评分要点以中文分号分隔。第二道通用题的型号留空。标准模板采用 Excel 单一格式，方便运营在两个入口复用同一份表。历史弹幕案例 CSV 下载仍位于资料导入页顶部。[获取模板](../../templates/assignment-template.xlsx)

## 仓库文件

除第一行外，下表路径均相对于 `experiments/r24-cloud-sync/`。

| 文件 | 职责与本次改动 |
| --- | --- |
| 仓库根目录 `AI_CONTEXT.md` | 登记候选版本、验证结果及交付位置 |
| `templates/assignment-template.xlsx` | 新增单工作表六列模板，包含两条虚构示例，每题三个评分要点 |
| `overlay/app.js` | 两个运营文件选择区共用 XLSX 下载链接及填写说明 |
| `overlay/assignment-evaluation.css` | 约束模板控件宽度、换行及触摸高度 |
| `stage-site.py` | 将静态文件复制进试点站点，纳入资源清单，候选版本升到 .5 |
| `tests/browser.test.mjs` | 浏览器下载、原文件回传、两处预览、角色、窄屏和网络监测，更新候选版本预期 |
| `tests/test_assignment_template.py` | 校验 OOXML 结构及所有单元格，支持按固定提交的 batch-xlsx.py 重建 |
| `tests/v2-smoke.mjs` | 更新候选版本预期 |
| `evidence/template-download/README.md` | 本次交付与复核记录 |

## 产物核验

工作簿「练播作业」的 18 个单元格含表头，全部为显式文本；工作簿结构检查包括公式、宏、合并单元格、隐藏列和隐藏工作表。暂存站为目录，以下列出清单及相对线上基线新增或更新的每项资源。

| 产物 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `static-manifest.json` | 4327 | `153b8c4b32c7629f7be41dec23dacecab335332a8a4cf91911634448afed54d5` |
| `templates/assignment-template.xlsx` | 3716 | `8df47d674e8511d883e85ed673c9df8cd84d615b0dbd7f34c84980b7e14da0c4` |
| `app.js` | 387528 | `3a353ca723a50f69067ca0370f98efec34acc86f0dfed7b4dae502d5a4730a11` |
| `assignment-evaluation.css` | 3324 | `6a48e664d2be6a83fa148931fe05c08fd45a2f609bb939b8c61c36b39f72d96c` |
| `index.html` | 6739 | `1981f46f65ef3ee4efd76eececf77337210b8d6ccc987312556d26b658326e01` |

## 复现与证据

执行目录为仓库根目录，除非命令另有标注。工作区使用 `/workspace/scratch/r24-template-download`，证据目录为 `/workspace/scratch/r24-template-checks`。未使用线上员工账号或资料。

## 既有 Node、Python 回归与受保护 Pages 基线

仓库基线 `4e36211f1e2dbac7684d056a6520f9394dbd755d`。命令及输出均位于本次工作区，原始日志保存在 `/workspace/scratch/r24-template-checks`。这些既有单元测试使用本机环境及各测试自带夹具。新 XLSX 真实浏览器下载、真实解析器上传验证另列。

### install-cloudbase

```sh
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
npm --prefix cloudbase ci --offline --no-audit --no-fund
```

退出码 `0`。added 79 packages; npm warn install-scripts: core-js-pure@3.51.0 postinstall 未在 allowScripts 中登记。原始输出 `install-cloudbase.log`，退出码文件 `install-cloudbase.exit`。

### install-repository-scoring

```sh
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
npm --prefix repository-scoring ci --offline --no-audit --no-fund
```

退出码 `0`。added 15 packages。原始输出 `install-repository-scoring.log`，退出码文件 `install-repository-scoring.exit`。

### release-guard-tests

```sh
cd /workspace/scratch/r24-template-download
python3 -B release-ci/test_release_guard.py
```

退出码 `0`。Ran 233 tests in 46.873s；OK。原始输出 `release-guard-tests.log`，退出码文件 `release-guard-tests.exit`。

### scan-gateway-tests

```sh
cd /workspace/scratch/r24-template-download
python3 -B experiments/r24-cloud-sync/tests/test_scan_gateway.py -v
```

退出码 `0`。Ran 7 tests in 0.534s；OK。原始输出 `scan-gateway-tests.log`，退出码文件 `scan-gateway-tests.exit`。

### r6-autoqa-tests

```sh
cd /workspace/scratch/r24-template-download
python3 -B experiments/r6-asr-autoqa/test_build_qa.py
```

退出码 `0`。Ran 6 tests in 0.007s；OK。原始输出 `r6-autoqa-tests.log`，退出码文件 `r6-autoqa-tests.exit`。

### r24-node

```sh
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
node --test backend/tests/*.test.mjs cloudbase/test/*.test.mjs tests/assignment-drafts.test.mjs tests/draft-jobs.test.mjs tests/evaluation-ui.test.mjs tests/gateway-roundtrip.test.mjs singapore-gateway/server.test.cjs
```

退出码 `0`。tests 171 / pass 171 / fail 0 / skipped 0。原始输出 `r24-node.log`，退出码文件 `r24-node.exit`。

### repository-scoring

```sh
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
R24_DRAFT_TEST_PG_BIN=/tmp/r24-draft-sql-postgres/package/native/bin npm --prefix repository-scoring test
```

退出码 `0`。tests 48 / pass 48 / fail 0 / skipped 0；含 PGlite 与本机 PostgreSQL 连接争用测试。原始输出 `repository-scoring.log`，退出码文件 `repository-scoring.exit`。

### protected-pages-release

```sh
cd /workspace/scratch/r24-template-download
git show 4e36211f1e2dbac7684d056a6520f9394dbd755d:site.zip > /workspace/scratch/r24-template-checks/pinned-site.zip && python3 -B release-ci/release_guard.py --candidate site.zip --baseline /workspace/scratch/r24-template-checks/pinned-site.zip --workflow .github/workflows/pages.yml --report /workspace/scratch/r24-template-checks/protected-release.json
```

退出码 `0`。status PASS，root_preserved_bytewise true，baseline_sha256 与 current_workflow_checksum 都是 099a57016c1ae24eab6b30cecfdc9ddaf3160571c6c500853f81bf5a654b924e。原始输出 `protected-pages-release.log`，退出码文件 `protected-pages-release.exit`。

`release-ci/release_guard.py --verify-pr` 对比整个差异路径集合。仓库工作流仅在目标分支为 `main` 的 PR 上执行，枚举的 Pages 发布包、CI 和纯文档组合没有上海试点功能源码。受保护的 `site.zip` 与其基线和 Pages 工作流校验上述均通过。最终功能提交调用 PR 门禁的输出另列。基线未跟踪名为 `scan-credentials.py` 的文件，仓库提供 `scan-gateway.py`。初次检查依赖目录时 `ls -ld` 返回 2，原因是新 worktree 尚无 node_modules，随后离线安装锁定依赖成功。搜索 `scan-credentials` 的 `rg` 返回 1（无匹配）。

### 生成与独立读取

在仓库根目录执行（各条命令退出码均为 0）。

```sh
cd experiments/r24-cloud-sync
python3 tests/test_assignment_template.py --regenerate
python3 tests/test_assignment_template.py -v
```

结构测试输出 `Ran 1 test`、`OK`。生成器从 Git 固定提交 `cabc5b3cec93c418ec84c1e05be9ee76ee6dba60` 读取同源 `scripts/batch-xlsx.py`，保留其 OOXML 并固定 ZIP 元数据。首次在浅克隆中重建须先取回该提交。附加检查使用 openpyxl 独立逐格比对，并在不同时区的临时目录重建。下列命令组退出码 0，输出为 `openpyxl independent OOXML load: 1 visible sheet, 18 cells exactly match` 和 `byte-for-byte match 3716`。

```sh
#!/bin/sh
set -eu
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
python3 tests/test_assignment_template.py -v
python3 - <<'PY'
from hashlib import sha256
from openpyxl import load_workbook
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
import os
import time

template = run_path('tests/test_assignment_template.py')
asset = template['ASSET']
workbook = load_workbook(asset, read_only=True, data_only=False)
assert workbook.sheetnames == ['练播作业']
assert [list(row) for row in workbook.active.values] == template['ROWS']
workbook.close()
print('openpyxl independent OOXML load: 1 visible sheet, 18 cells exactly match')
with TemporaryDirectory() as path:
    rebuilt = Path(path) / 'rebuild.xlsx'
    template['regenerate'].__globals__['ASSET'] = rebuilt
    os.environ['TZ'] = 'Pacific/Honolulu'
    time.tzset()
    template['regenerate']()
    data = rebuilt.read_bytes()
    assert data == asset.read_bytes()
    print('byte-for-byte match', len(data), sha256(data).hexdigest())
PY
```

### 构建与清单比对

```sh
cd /workspace/scratch/r24-template-download
npm --prefix experiments/r24-cloud-sync/tests ci --offline --no-audit --no-fund
node --check experiments/r24-cloud-sync/overlay/app.js
git diff --check
python3 experiments/r24-cloud-sync/stage-site.py /workspace/scratch/r24-qa3-base /workspace/scratch/r24-template-checks/site --env-id unknown-roadrunner-d7cap6e21f517 --api-base https://unknown-roadrunner-d7cap6e21f517-1519058345.ap-shanghai.app.tcloudbase.com/tcl-r24-sync
curl -fsSL --max-time 35 https://unknown-roadrunner-d7cap6e21f517-1519058345.tcloudbaseapp.com/tcl-r24-cloud-sync-pilot/static-manifest.json -o /workspace/scratch/r24-template-checks/public-baseline.json
```

各条退出码为 0。站点打包输出 `files: 43, cloudConfigured: true`，其中 42 个资源、1 个清单。只读获取的线上基线清单 SHA-256 为 `f683705b50bd78601b24af0026f3e950ea1995a8a56d425a7e965f9f1ba716f6`。以下比对在候选站点逐个重新计算 SHA-256，核对 42/42 项。原有 41 项中的 38 项逐字节一致，包括解析器、校验器和所有模型资源。命令退出码 0。

```sh
cd /workspace/scratch/r24-template-checks
python3 - <<'PYVERIFY'
from pathlib import Path
import hashlib, json
root=Path.cwd()
site=root/'site'
manifest=site/'static-manifest.json'
old=json.loads((root/'public-baseline.json').read_bytes())
new=json.loads(manifest.read_bytes())
digest=lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
assert {str(p.relative_to(site)) for p in site.rglob('*') if p.is_file()} == set(new['files'])|{'static-manifest.json'}
for k,v in new['files'].items():
    assert digest(site/k)==v,k
assert (set(new['files'])-set(old['files']))=={'templates/assignment-template.xlsx'}
assert not set(old['files'])-set(new['files'])
changed=[k for k,v in old['files'].items() if new['files'][k] != v]
assert set(changed)=={'app.js','assignment-evaluation.css','index.html'},changed
print('verified',len(new['files']),'assets;',len(old['files'])-len(changed),'existing assets byte-identical;', 'modified:',', '.join(changed))
for name in ['static-manifest.json','templates/assignment-template.xlsx',*changed]:
    p=site/name
    print(name,p.stat().st_size,digest(p))
PYVERIFY
```

### 专项浏览器验证

```sh
cd /workspace/scratch/r24-template-download/experiments/r24-cloud-sync
npm --prefix tests ci --offline --ignore-scripts --no-audit --no-fund
node --check tests/browser.test.mjs
LANG=C.UTF-8 LC_ALL=C.UTF-8 TCL_TEST_SITE_DIR=/workspace/scratch/r24-template-checks/site node --test --test-name-pattern='standard assignment template' tests/browser.test.mjs
LANG=C.UTF-8 LC_ALL=C.UTF-8 TCL_TEST_SITE_DIR=/workspace/scratch/r24-template-checks/site npm --prefix tests test
```

安装、语法检查均返回 0。对 375px、390px、1440px 分别通过真实 Chromium 检查链接文字边界和控件边界，点击两个入口并验证浏览器建议文件名、下载字节、同源 GET。把浏览器保存的同一文件重新选入上传控件。资料预览显示两条待审核记录，缺话术、重复、冲突、疑似隐私计数均为零。作业入口预览显示两道题，核对了问题、答案与逐条评分点。上传的文件还经过实际站点的 `parseDocumentFile`、`extractQA`、`assertExcelOneRowPerQuestion`、`assertExcelExtractionComplete`、`validateExcelQuestions` 逐格核对六列。未绑定用户与已绑定主播均未渲染该链接。浏览器使用回环地址、隔离账户和内存后端。

每个宽度的关键原始输出均为 `downloaded=3716 bytes, materialPreview=2, assignmentPreview=2, points=3+3, submits=0, API calls=0, external requests=0, warnings=0`。专项初次退出码 1，全套初次退出码 1（34/35）。两者同一原因为验收脚本在返回首页时等待一次可由缓存满足的列表请求，12 秒超时。改为等待发布页控件就绪。专项复跑退出码 0（1/1）。全套复跑退出码 0，原始汇总为 `tests 35, pass 35, fail 0, skipped 0`。

### 路径保护、源码扫描与独立下载

仓库根目录执行以下命令。首次扫描已暂存源码，随后再以提交树扫描所有跟踪内容。

```sh
git diff --cached --check
python3 experiments/r24-cloud-sync/tests/scan-gateway.py --cached
python3 experiments/r24-cloud-sync/tests/scan-gateway.py --tree HEAD
git diff --exit-code 4e36211f1e2dbac7684d056a6520f9394dbd755d HEAD -- . ':(exclude)AI_CONTEXT.md' ':(exclude)experiments/r24-cloud-sync/**'
python3 release-ci/release_guard.py --verify-pr 4e36211f1e2dbac7684d056a6520f9394dbd755d 49ba9070967f6abd959132025013b55f6f706174
curl -fLsS --max-time 35 https://raw.githubusercontent.com/lijianjun004-star/tcl-v43-preview/49ba9070967f6abd959132025013b55f6f706174/experiments/r24-cloud-sync/templates/assignment-template.xlsx -o /workspace/scratch/r24-template-checks/direct-download.xlsx
cmp experiments/r24-cloud-sync/templates/assignment-template.xlsx /workspace/scratch/r24-template-checks/direct-download.xlsx
```

差异格式、源码扫描、历史目录对比及独立下载比对退出码均为 0。扫描器报告 `findings=0 coverage-gaps=0`。上文的 R6 实际发布包门禁返回 0。单独将上海改动提交给 Pages 的 PR 路径门禁返回 **2**，原文为 `verify-pages-release FAILED: Unexpected PR paths: split release, CI and unrelated changes`。该门禁只在以 main 为目标的 PR 中运行，此 PR 以 feat/r24-shared-score-live 为目标。门禁及白名单与基线逐字节一致。

### 已知限制

- **NOT RUN** 实体 iPhone Safari、Android 真机、微信内置浏览器下载。站内相对链接与标准 HTML download 属性通过 Chromium；具体系统可能打开文件预览。
- **NOT RUN** 上海公网正式部署、线上测试作业发布和共享题库写入。公网只读核对了 .4 清单。候选站点的按钮和建议中文文件名在本地验证。
- **NOT RUN** 独立的 scan-credentials.py。所检基线无此脚本，实际运行了仓库提供的 scan-gateway.py，包括对 XLSX 内部 ZIP 项的扫描。
- 初次读取附件时工作区尚未就绪，重试后成功。新 worktree 未预装依赖，已用锁文件离线安装。创建 PR 时的未提交文件提示对应正在整理的本报告。本次浏览器测试超时、依赖安装提示和 Pages 门禁退出码已列在上文。
