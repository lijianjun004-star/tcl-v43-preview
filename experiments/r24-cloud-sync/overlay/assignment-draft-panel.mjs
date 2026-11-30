import {draftModelLabel} from './ai-model-label.mjs?v=r24-sync-v2-20261124.13-shared.4';
import {
  assignmentDraftDocumentText,
  assignmentDraftMaterialLimit,
  buildAssignmentDraftPrompt,
  readAssignmentDraftResponse,
  repeatedDraftNote,
  reviewRepeatedDraftQuestions,
} from './assignment-drafts.mjs?v=r24-sync-v2-20261124.13-shared.3';

const draftErrorHints = {
  AI_DRAFT_UNAVAILABLE: '当前账号暂无法使用一键出题。',
  HUNYUAN_TOKEN_QUOTA_EXCEEDED: '上海试点的腾讯云模型额度已用完，请联系管理员补充额度。可继续用 Excel 发布作业。',
  AI_DRAFT_QUEUE_TIMEOUT: '任务排队超时，未取得草稿。',
  AI_DRAFT_RUN_TIMEOUT: '模型生成超时，未取得草稿。',
  DRAFT_MODEL_ERROR: 'OpenAI 未能生成草稿。',
  AI_DRAFT_LIMIT: '今天的一键出题次数已用完。',
  AI_DRAFT_QUOTA_UNAVAILABLE: '暂时无法核实出题额度，请稍后重试。',
  AI_DRAFT_INPUT_INVALID: '请检查资料格式，最多可填写 20,000 字。',
  INVALID_AI_JSON: '返回的草稿未通过题目校验。',
  GATEWAY_CONFIG_MISSING: '管理员需要补齐出题服务配置。',
  GATEWAY_CONFIG_INVALID: '管理员需要核对出题服务配置。',
  GATEWAY_TIMEOUT: '出题服务响应超时。',
  GATEWAY_HTTP_401: '出题服务鉴权失败，请联系管理员。',
  GATEWAY_HTTP_403: '出题服务拒绝访问，请联系管理员。',
  GATEWAY_HTTP_404: '未找到出题服务接口，请联系管理员。',
  GATEWAY_NETWORK_ERROR: '暂时无法连接出题服务。',
  GATEWAY_NETWORK_RESET: '与出题服务的连接已中断。',
  CLIENT_TIMEOUT: '等待出题结果超时，请稍后重试。',
  CLIENT_NETWORK_ERROR: '网络连接中断，请检查网络后重试。',
  RATE_LIMITED: '出题请求过多，请稍后再试。',
};

function draftErrorHint(code) {
  if (Object.hasOwn(draftErrorHints, code)) return draftErrorHints[code];
  if (/^GATEWAY_HTTP_[45]\d{2}$/u.test(code)) return '出题服务暂时无法处理请求，请凭请求编号核查。';
  return '云端出题未完成，请稍后重试。';
}

function draftDiagnostics({requestId, retryCount, errorCode}) {
  const details = [];
  if (errorCode === 'HUNYUAN_TOKEN_QUOTA_EXCEEDED' ||
      /^(?:AI_DRAFT|DRAFT_MODEL|GATEWAY|INVALID_AI|RATE|CLIENT)_[A-Z0-9_]{1,45}$/u.test(errorCode)) details.push(errorCode);
  if (retryCount === 1) details.push('已重试 1 次');
  if (typeof requestId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(requestId)) {
    details.push('请求编号 ' + requestId);
  }
  return details.length ? '（' + details.join(' · ') + '）' : '';
}

const draftFileExtensions = ['docx', 'pdf', 'txt', 'xlsx', 'xls', 'csv', 'tsv'];

export function assignmentDraftPanelHtml() {
  return `
<details class="hub-fold" id="assignmentDraftPanel">
  <summary><span><b>AI 出题草稿</b><small>上传产品资料或粘贴文字，生成可编辑的题目</small></span><span class="fold-indicator" aria-hidden="true"></span></summary>
  <div class="hub-fold-body">
    <div class="cols-2">
      <div class="field"><label for="assignmentDraftSourceMode">资料来源</label><select id="assignmentDraftSourceMode"><option value="file">上传资料文件</option><option value="text">粘贴文字</option></select></div>
      <div class="field"><label for="assignmentDraftCount">目标题数</label><select id="assignmentDraftCount"><option value="3">3 题</option><option value="5" selected>5 题</option><option value="7">7 题</option><option value="10">10 题</option><option value="15">15 题</option></select></div>
    </div>
    <div id="assignmentDraftTextFields" hidden><div class="field"><label for="assignmentDraftSourceText">场景、资料或客户原话</label><textarea id="assignmentDraftSourceText" rows="4" aria-describedby="assignmentDraftMaterialCount" placeholder="粘贴顾客需求、使用场景或产品资料"></textarea></div></div>
    <div id="assignmentDraftFileFields">
      <label class="draft-file-picker" for="assignmentDraftSourceFile">
        <strong id="assignmentDraftPickLabel">选择资料文件</strong>
        <span id="assignmentDraftFileTypes">Word（DOCX）、Excel（XLSX、XLS）、可提取文字的 PDF、TXT、CSV、TSV</span>
        <input id="assignmentDraftSourceFile" type="file" accept="${draftFileExtensions.map(ext => '.' + ext).join(',')}" aria-labelledby="assignmentDraftPickLabel" aria-describedby="assignmentDraftFileTypes">
      </label>
      <div class="draft-file-result">
        <p id="assignmentDraftFileStatus" class="scene-tip" role="status"></p>
        <button type="button" class="btn soft small" id="assignmentDraftRestoreFile" hidden>恢复上一份资料</button>
        <button type="button" class="btn soft small" id="assignmentDraftRemoveFile" hidden>移除文件</button>
      </div>
      <div id="assignmentDraftFilePreviewFields" class="field" hidden>
        <label for="assignmentDraftFilePreview">出题资料预览（可编辑）</label>
        <textarea id="assignmentDraftFilePreview" rows="5" aria-describedby="assignmentDraftMaterialCount"></textarea>
      </div>
    </div>
    <p id="assignmentDraftMaterialCount" class="scene-tip" hidden></p>
    <div id="assignmentDraftCloudControls" hidden>
      <p id="assignmentDraftSendNotice" class="hub-task-tip">点「AI 一键出题」只会发送当前资料文字。请先删去姓名、电话、地址等个人信息。</p>
      <button type="button" class="btn dark" id="assignmentDraftGenerate" aria-describedby="assignmentDraftCloudStatus">AI 一键出题</button>
    </div>
    <p class="scene-tip" id="assignmentDraftCloudStatus" role="status" hidden></p>
    <button type="button" class="btn soft small" id="assignmentDraftResumeJob" hidden>查看上次出题任务</button>
    <button type="button" class="btn soft small" id="assignmentDraftRetryAccess" hidden>重试检查云端出题</button>
    <div id="assignmentDraftReviewFields" hidden>
      <p class="scene-tip" id="assignmentDraftOrigin" role="status" tabindex="-1"></p>
      <p class="scene-tip">请核对并修改题面、参考答案和评分要点。价款、配置和安装条款以核实后的资料为准。</p>
      <div id="assignmentDraftRows" class="question-list"></div>
      <div class="toolbar"><button type="button" class="btn dark" id="assignmentDraftConfirm">确认用于本次作业</button></div>
    </div>
    <p class="scene-tip" id="assignmentDraftStatus" role="status"></p>
    <details id="assignmentDraftManual" class="draft-manual"><summary>手动整理指令或导入 AI 结果</summary>
      <p class="hub-task-tip">也可在此浏览器整理资料，再手动复制到 ChatGPT 或 Gemini。请仅提交可分享的内容。</p>
      <button type="button" class="btn soft" id="assignmentDraftBuildPrompt">整理 AI 指令</button>
      <p class="scene-tip" id="assignmentDraftPromptStatus" role="status"></p>
      <div id="assignmentDraftPromptFields" hidden>
        <div class="field"><label for="assignmentDraftPrompt">整理好的指令</label><textarea id="assignmentDraftPrompt" rows="6" readonly></textarea></div>
        <div class="toolbar">
          <button type="button" class="btn soft" id="assignmentDraftCopyPrompt">复制指令</button>
          <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">打开 ChatGPT</a>
          <a href="https://gemini.google.com/app" target="_blank" rel="noopener noreferrer">打开 Gemini</a>
        </div>
      </div>
      <div class="field"><label for="assignmentDraftResponse">粘贴 AI 返回的 JSON</label><textarea id="assignmentDraftResponse" rows="4" placeholder="粘贴完整的 JSON 结果"></textarea></div>
      <button type="button" class="btn soft" id="assignmentDraftReadResponse">读取草稿</button>
    </details>
  </div>
</details>`;
}

export function bindAssignmentDraftPanel({ panel, parseDocumentFile, getAssignmentScope, scopeInputs = [], cloud, invalidate, confirm }) {
  if (!panel) return;

  const find = suffix => panel.querySelector(`#assignmentDraft${suffix}`);
  const mode = find('SourceMode');
  const sourceText = find('SourceText');
  const sourceFile = find('SourceFile');
  const previewFields = find('FilePreviewFields');
  const filePreview = find('FilePreview');
  const fileStatus = find('FileStatus');
  const removeFile = find('RemoveFile');
  const restoreFile = find('RestoreFile');
  const manual = find('Manual');
  const materialCount = find('MaterialCount');
  const count = find('Count');
  const buildButton = find('BuildPrompt');
  const promptFields = find('PromptFields');
  const prompt = find('Prompt');
  const promptStatus = find('PromptStatus');
  const response = find('Response');
  const reviewFields = find('ReviewFields');
  const originNote = find('Origin');
  const rowsContainer = find('Rows');
  const draftStatus = find('Status');
  const cloudControls = find('CloudControls');
  const cloudStatus = find('CloudStatus');
  const generateButton = find('Generate');
  const retryButton = find('RetryAccess');

  const resumeButton = find('ResumeJob');
  let repositoryMode = false;
  let savedJob = readSavedJob();
  let activeJob;
  let pollTimer;

  function readSavedJob() {
    if (!cloud) return;
    try {
      const job = JSON.parse(sessionStorage.getItem(cloud.jobStorageKey));
      if (/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(job?.id)
        && typeof job.boardId === 'string' && typeof job.platform === 'string'
        && [3, 5, 7, 10, 15].includes(job.count)) {
        return {id: job.id, boardId: job.boardId, platform: job.platform, count: job.count};
      }
    } catch { /* Keep the current page usable when browser storage is unavailable. */ }
  }

  function saveJob(job) {
    savedJob = job;
    try {
      if (job) {
        const {id, boardId, platform, count} = job;
        sessionStorage.setItem(cloud.jobStorageKey, JSON.stringify({id, boardId, platform, count}));
      } else {
        sessionStorage.removeItem(cloud.jobStorageKey);
      }
    } catch { /* The current page can still follow the job in memory. */ }
  }

  let rows = [];
  let origin = '手动导入草稿';
  let generatedScope;
  let sourceRevision = 0;
  let draftRevision = 0;
  let fileRevision = 0;
  let previousPreview;
  let promptScope;
  let cloudAvailable;
  let checkingCloud = false;
  let generating = false;

  function setCloudStatus(message) {
    cloudStatus.textContent = message;
    cloudStatus.hidden = !message;
  }

  function draftChanged() {
    draftRevision++;
    if (savedJob) {
      const following = !!activeJob;
      saveJob(null);
      activeJob = undefined;
      clearTimeout(pollTimer);
      resumeButton.hidden = true;
      syncSourceControls();
      setCloudStatus(following ? '资料、范围或草稿已更改，已停止查看上次任务。' : '');
    } else if (generating) setCloudStatus('资料、范围或草稿已更改，本次生成结果将舍弃。');
    else if (cloudAvailable) setCloudStatus('');
  }

  function sourceChanged() {
    sourceRevision++;
    draftChanged();
    prompt.value = '';
    promptFields.hidden = true;
    promptStatus.textContent = '';
    if (rows.length) {
      invalidate();
      draftStatus.textContent = '资料已变化，请核对草稿后重新确认。';
    }
  }

  function selectedMaterial() {
    return mode.value === 'file' ? filePreview.value : sourceText.value;
  }

  function syncSourceControls() {
    const length = selectedMaterial().trim().length;
    const tooLong = length > assignmentDraftMaterialLimit;
    const ready = length > 0 && !tooLong;
    materialCount.hidden = !length;
    materialCount.textContent = tooLong
      ? `已超出 ${(length - assignmentDraftMaterialLimit).toLocaleString('zh-CN')} 字，请删减资料后再出题。`
      : `${length.toLocaleString('zh-CN')} / ${assignmentDraftMaterialLimit.toLocaleString('zh-CN')} 字`;
    generateButton.disabled = generating || !!activeJob || !!savedJob?.canResubmit || !ready;
    buildButton.disabled = !ready;
  }

  mode.addEventListener('change', () => {
    find('TextFields').hidden = mode.value !== 'text';
    find('FileFields').hidden = mode.value !== 'file';
    sourceChanged();
    syncSourceControls();
  });
  for (const editor of [sourceText, filePreview]) editor.addEventListener('input', () => {
    sourceChanged();
    syncSourceControls();
  });
  count.addEventListener('change', sourceChanged);
  for (const input of scopeInputs) input.addEventListener('change', sourceChanged);

  async function selectFile(file) {
    const revision = ++fileRevision;
    if (!file) previousPreview = undefined;
    else if (!previewFields.hidden) previousPreview = { text: filePreview.value, status: fileStatus.textContent };
    restoreFile.hidden = true;
    filePreview.value = '';
    previewFields.hidden = true;
    find('PickLabel').textContent = file ? '更换资料文件' : '选择资料文件';
    removeFile.hidden = !file;
    fileStatus.textContent = file ? `正在本机解析「${file.name}」…` : '';
    sourceChanged();
    syncSourceControls();
    if (!file) return;
    const ext = file.name.split('.').pop().toLowerCase();
    try {
      if (!file.name.includes('.') || !draftFileExtensions.includes(ext)) {
        throw new Error('请选择 DOCX、可提取文字的 PDF、TXT、Excel、CSV 或 TSV 文件。');
      }
      const maxMB = ['txt', 'csv', 'tsv'].includes(ext) ? 2 : 15;
      if (!file.size) throw new Error('文件是空的，请选择含有正文或表格的文件。');
      if (file.size > maxMB * 1024 * 1024) throw new Error(`文件超过 ${maxMB} MB，请拆分后再选择。`);
      const parsed = await parseDocumentFile(file, { assignmentExcel: true });
      if (!panel.isConnected || revision !== fileRevision) return;
      filePreview.value = assignmentDraftDocumentText(parsed);
      previewFields.hidden = false;
      previousPreview = undefined;
      fileStatus.textContent = `已在本机解析「${file.name}」` +
        (ext === 'pdf' ? '。请核对型号、价格和表格列。图片和扫描页需先识别成文字。' : '');
    } catch (error) {
      if (!panel.isConnected || revision !== fileRevision) return;
      restoreFile.hidden = !previousPreview;
      const reason = error instanceof Error ? error.message : '请重新选择资料文件。';
      const advice = ext === 'pdf' ? '也可将正文另存为 DOCX 或 TXT 后重试。' : '';
      fileStatus.textContent = `未能解析「${file.name}」。${reason} ${advice}`.trimEnd();
    }
    syncSourceControls();
  }

  sourceFile.addEventListener('change', () => { void selectFile(sourceFile.files?.[0]); });
  restoreFile.addEventListener('click', () => {
    if (restoreFile.hidden || !previousPreview) return;
    sourceFile.value = '';
    filePreview.value = previousPreview.text;
    fileStatus.textContent = previousPreview.status;
    previousPreview = undefined;
    restoreFile.hidden = true;
    previewFields.hidden = false;
    sourceChanged();
    syncSourceControls();
    filePreview.focus();
  });
  removeFile.addEventListener('click', () => {
    sourceFile.value = '';
    void selectFile(null);
    sourceFile.focus();
  });
  manual.open = !cloud;
  syncSourceControls();

  function sameScope(scope) {
    const current = getAssignmentScope();
    return scope.boardId === current.boardId && scope.category === current.category && scope.platform === current.platform;
  }

  const isCurrentCloud = () => panel.isConnected && cloud?.isCurrent();

  async function checkCloudAccess() {
    if (!isCurrentCloud() || cloudAvailable !== undefined || checkingCloud) return;
    checkingCloud = true;
    retryButton.hidden = true;
    setCloudStatus('正在检查云端出题服务…');
    try {
      const available = await cloud.getAvailability();
      if (!isCurrentCloud()) return;
      cloudAvailable = available === true || available?.available === true;
      repositoryMode = cloudAvailable && available.mode === 'github_openai';
      if (repositoryMode) {
        find('SendNotice').textContent = '点「AI 一键出题」会将核对后的资料文字发送给 OpenAI。请先删去姓名、电话、地址等个人信息。';
      }
      cloudControls.hidden = !cloudAvailable;
      if (!cloudAvailable) manual.open = true;
      if (repositoryMode && savedJob) {
        resumeButton.hidden = false;
        setCloudStatus('有上次提交的出题任务，可继续查看进度或结果。');
      } else {
        setCloudStatus(cloudAvailable ? '' : '当前账号暂无法使用云端出题，可继续手动整理指令。');
      }
    } catch {
      if (!isCurrentCloud()) return;
      setCloudStatus('暂时无法确认云端出题服务。可以重试检查或继续手动整理指令。');
      retryButton.hidden = false;
      manual.open = true;
    } finally {
      checkingCloud = false;
    }
  }

  if (cloud) {
    panel.addEventListener('toggle', () => { if (panel.open) void checkCloudAccess(); });
    retryButton.addEventListener('click', checkCloudAccess);
    if (panel.open) void checkCloudAccess();
  }

  function receiveDraft(generated, scope) {
    let repeated;
    const fallback = generated?.source === 'fallback' && generated.degraded === true;
    const modelLabel = draftModelLabel(generated);
    try {
      if (!fallback && !modelLabel) throw new Error();
      if (fallback && !generated.errorCode) throw new Error();
      const questions = readAssignmentDraftResponse(JSON.stringify({questions: generated.questions}));
      if (questions.some(row => !row.keyPoints.length)) throw new Error();
      repeated = reviewRepeatedDraftQuestions(questions);
      rows = repeated.questions;
    } catch {
      throw Object.assign(new Error('云端草稿格式有误'), {
        code: 'INVALID_AI_JSON', requestId: generated?.requestId, retryCount: generated?.retryCount,
      });
    }
    origin = fallback ? '本地兜底草稿' : 'AI 出题草稿 · ' + modelLabel;
    generatedScope = scope;
    const reason = fallback ? '。' + draftErrorHint(generated.errorCode) : '';
    originNote.textContent = origin + reason + draftDiagnostics(generated);
    renderDraftRows();
    draftStatus.textContent = `共 ${rows.length} 道草稿题，请核对后确认用于本次作业。` + repeatedDraftNote(repeated);
    const success = repositoryMode ? '出题任务已完成，可在下方编辑草稿。' : '草稿已生成，可在下方编辑。';
    setCloudStatus(fallback ? '已启用兜底，请在下方核对资料和题目。' : success);
  }

  function showFailure(error) {
    if (error?.code === 'AI_DRAFT_UNAVAILABLE') {
      cloudAvailable = false;
      cloudControls.hidden = true;
      manual.open = true;
    }
    const code = error?.code;
    const previous = rows.length ? '下方保留了上一次的草稿。' : '';
    setCloudStatus(draftErrorHint(code) + previous + '也可以手动整理指令。' +
      draftDiagnostics({errorCode: code, requestId: error?.requestId, retryCount: error?.retryCount}));
  }

  function following(job) {
    return activeJob === job && isCurrentCloud();
  }

  function finishJob(job, keep = false) {
    if (!following(job)) return;
    activeJob = undefined;
    if (!keep) saveJob(null);
    syncSourceControls();
  }

  function transient(error) {
    if (error?.code === 'INVALID_AI_JSON' || error?.code === 'AI_DRAFT_LIMIT') return false;
    return ['CLIENT_TIMEOUT', 'CLIENT_NETWORK_ERROR', 'CLIENT_RESPONSE_UNREADABLE', 'CLIENT_JOB_UNCONFIRMED'].includes(error?.code)
      || error?.status === 408 || error?.status === 429 || error?.status >= 500;
  }

  function schedulePoll(job, delay) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => { if (following(job)) void pollJob(job); }, delay);
  }

  function jobResult(job, result) {
    if (result?.id !== job.id || !['queued', 'running', 'completed', 'failed'].includes(result.state)) {
      throw Object.assign(new Error('未确认任务状态'), {code: 'CLIENT_JOB_UNCONFIRMED', requestId: job.id});
    }
    if (result.state === 'queued' || result.state === 'running') {
      setCloudStatus(result.state === 'queued' ? '任务已排队，正在等待生成草稿…' : 'OpenAI 正在生成草稿…');
      schedulePoll(job, 3000);
      return;
    }
    if (result.state === 'failed') {
      showFailure({code: result.code, requestId: job.id});
      finishJob(job);
      return;
    }
    if (result.source !== 'openai_repository' || result.requestId !== job.id || result.degraded !== false ||
        result.model !== 'gpt-6.1-terra') {
      throw Object.assign(new Error('未确认出题结果'), {code: 'INVALID_AI_JSON', requestId: job.id});
    }
    receiveDraft(result, getAssignmentScope());
    // Keep just the lookup details until the operator edits or confirms the draft.
    finishJob(job, true);
  }

  async function pollJob(job) {
    try {
      const result = await cloud.getJob(job.id);
      if (!following(job)) return;
      jobResult(job, result);
      job.readErrors = 0;
      job.canResubmit = false;
    } catch (error) {
      if (!following(job)) return;
      job.readErrors = (job.readErrors || 0) + 1;
      if (transient(error) || (error?.status === 404 && job.readErrors <= 3)) {
        setCloudStatus('暂时未能读取任务，稍后会自动查询同一任务。');
        schedulePoll(job, Math.min(30000, 1500 * 2 ** Math.min(job.readErrors, 5)));
      } else if (error?.status === 404) {
        finishJob(job, true);
        resumeButton.hidden = false;
        resumeButton.textContent = job.canResubmit ? '重试提交同一任务' : '重新查询上次任务';
        setCloudStatus('暂未查到上次出题任务。');
      } else {
        showFailure(error);
        finishJob(job);
      }
    }
  }

  async function submitJob(job) {
    setCloudStatus('正在提交出题任务…');
    try {
      const {boardId, platform, count} = job;
      const result = await cloud.generate({material: selectedMaterial().trim(), boardId, platform, count, clientRequestId: job.id});
      if (!following(job)) return;
      job.canResubmit = false;
      // Enqueue replies contain only the ID and state, including idempotent replays.
      if (result?.id === job.id && ['completed', 'failed'].includes(result.state)) {
        void pollJob(job);
      } else {
        jobResult(job, result);
      }
    } catch (error) {
      if (!following(job)) return;
      if (transient(error)) {
        job.canResubmit = true;
        setCloudStatus('提交回执尚未确认，正在查询同一任务。');
        schedulePoll(job, 1000);
      } else {
        showFailure(error);
        finishJob(job);
      }
    }
  }

  resumeButton.addEventListener('click', () => {
    if (!repositoryMode || !isCurrentCloud() || activeJob || !savedJob) return;
    if (!cloud.restoreScope(savedJob)) {
      saveJob(null);
      resumeButton.hidden = true;
      setCloudStatus('上次任务的板块或平台已变更，请重新选定范围。');
      return;
    }
    count.value = String(savedJob.count);
    activeJob = savedJob;
    resumeButton.hidden = true;
    syncSourceControls();
    if (activeJob.canResubmit) {
      void submitJob(activeJob);
    } else {
      setCloudStatus('正在查询上次出题任务…');
      void pollJob(activeJob);
    }
  });

  generateButton.addEventListener('click', async () => {
    if (!cloudAvailable || !isCurrentCloud() || generateButton.disabled) return;
    const revision = draftRevision;
    const scope = getAssignmentScope();
    const request = {material: selectedMaterial().trim(), boardId: scope.boardId, platform: scope.platform, count: Number(count.value)};
    invalidate();
    if (repositoryMode) {
      const job = {id: crypto.randomUUID(), boardId: scope.boardId, platform: scope.platform, count: request.count};
      activeJob = job;
      saveJob(job);
      resumeButton.hidden = true;
      syncSourceControls();
      void submitJob(job);
      return;
    }
    const isCurrent = () => isCurrentCloud() && revision === draftRevision && sameScope(scope);
    generating = true;
    syncSourceControls();
    setCloudStatus('正在生成草稿，请稍候…');
    try {
      const generated = await cloud.generate(request);
      if (isCurrent()) receiveDraft(generated, scope);
    } catch (error) {
      if (isCurrent()) showFailure(error);
    } finally {
      generating = false;
      syncSourceControls();
    }
  });

  buildButton.addEventListener('click', () => {
    if (buildButton.disabled) return;
    const scope = getAssignmentScope();
    try {
      prompt.value = buildAssignmentDraftPrompt(selectedMaterial().trim(), { ...scope, count: Number(count.value) });
      promptScope = scope;
      promptFields.hidden = false;
      promptStatus.textContent = '指令已整理。复制后可在所选 AI 服务中生成草稿。';
    } catch (error) {
      prompt.value = '';
      promptFields.hidden = true;
      promptStatus.textContent = error instanceof Error ? error.message : '请检查出题资料。';
    }
  });

  find('CopyPrompt').addEventListener('click', async () => {
    if (!prompt.value) return;
    if (!sameScope(promptScope)) {
      sourceChanged();
      promptStatus.textContent = '训练板块或平台已变化，请重新整理指令。';
      return;
    }
    const revision = sourceRevision;
    try {
      await navigator.clipboard.writeText(prompt.value);
      if (panel.isConnected && revision === sourceRevision) promptStatus.textContent = '指令已复制。';
    } catch {
      if (!panel.isConnected || revision !== sourceRevision) return;
      prompt.focus();
      prompt.select();
      promptStatus.textContent = '指令已选中，可手动复制。';
    }
  });

  function renderDraftRows() {
    const document = panel.ownerDocument;
    const fragment = document.createDocumentFragment();
    for (const [index, row] of rows.entries()) {
      const card = document.createElement('article');
      card.className = 'q-card';
      card.dataset.assignmentDraftRow = String(index + 1);
      const heading = document.createElement('h3');
      heading.textContent = `第 ${index + 1} 题`;
      card.append(heading);
      for (const [key, label, lineCount] of [
        ['question', '顾客弹幕', 2],
        ['answer', '参考话术', 3],
        ['keyPoints', '评分要点（每行一条）', 3],
      ]) {
        const field = document.createElement('div');
        field.className = 'field';
        const title = document.createElement('label');
        const editor = document.createElement('textarea');
        editor.id = `assignmentDraft-${index}-${key}`;
        editor.rows = lineCount;
        editor.dataset.draftField = key;
        editor.value = key === 'keyPoints' ? row.keyPoints.join('\n') : row[key];
        title.htmlFor = editor.id;
        title.textContent = label;
        editor.addEventListener('input', () => {
          draftChanged();
          row[key] = key === 'keyPoints'
            ? editor.value.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
            : editor.value;
          invalidate();
          draftStatus.textContent = '草稿已编辑，请核对后重新确认。';
        });
        field.append(title, editor);
        card.append(field);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn soft small';
      remove.dataset.removeDraftQuestion = '';
      remove.textContent = `移除第 ${index + 1} 题`;
      remove.addEventListener('click', () => {
        draftChanged();
        rows.splice(index, 1);
        invalidate();
        renderDraftRows();
        draftStatus.textContent = rows.length ? `剩余 ${rows.length} 题，请重新确认。` : '草稿已清空。';
        (rowsContainer.querySelector('[data-remove-draft-question]') || find('ReadResponse')).focus();
      });
      card.append(remove);
      fragment.append(card);
    }
    rowsContainer.replaceChildren(fragment);
    reviewFields.hidden = rows.length === 0;
  }

  response.addEventListener('input', () => {
    draftChanged();
    if (!rows.length) return;
    rows = [];
    invalidate();
    renderDraftRows();
    draftStatus.textContent = '结果已更改，请重新读取草稿。';
  });

  find('ReadResponse').addEventListener('click', () => {
    draftChanged();
    invalidate();
    rows = [];
    try {
      const repeated = reviewRepeatedDraftQuestions(readAssignmentDraftResponse(response.value));
      rows = repeated.questions;
      origin = '手动导入草稿';
      generatedScope = undefined;
      originNote.textContent = origin;
      draftStatus.textContent = `已读取 ${rows.length} 道草稿题。核对后请确认用于本次作业。` + repeatedDraftNote(repeated);
    } catch (error) {
      draftStatus.textContent = error instanceof Error ? error.message : '读取草稿失败，请检查 JSON。';
    }
    renderDraftRows();
    if (rows.length) originNote.focus();
  });

  find('Confirm').addEventListener('click', () => {
    if (!rows.length) return;
    draftChanged();
    try {
      if (generatedScope && !sameScope(generatedScope)) throw new Error('训练板块或平台已更改，请按当前范围重新出题。');
      if (generatedScope && rows.some(row => !row.keyPoints.length)) throw new Error('每道草稿题至少需要一条评分要点。');
      confirm(rows.map(row => ({ ...row, keyPoints: [...row.keyPoints] })), origin);
      draftStatus.textContent = `已设为本次作业，共 ${rows.length} 题。可点击「发布作业」。`;
    } catch (error) {
      draftStatus.textContent = error instanceof Error ? error.message : '请检查草稿后重新确认。';
    }
  });
}
