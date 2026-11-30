import {createGitHubDraftWorkerVerifier, createGitHubWorkerVerifier, oidcFailureReason} from './worker-oidc.mjs';

const operations = new Map([
  ['claim', {rpc: 'claim', fields: ['lease']}],
  ['start', {rpc: 'start_attempt', fields: ['id', 'lease']}],
  ['save', {rpc: 'save_result', fields: ['id', 'lease', 'result', 'receipt']}],
  ['ack', {rpc: 'ack', fields: ['id', 'lease']}],
  ['hold', {rpc: 'hold', fields: ['id', 'lease', 'reason']}],
]);
const draftOperations = new Map([
  ['drafts/claim', {rpc: 'draft_claim', fields: ['lease']}],
  ['drafts/finish', {rpc: 'draft_finish', fields: ['id', 'lease', 'questions', 'model', 'usage']}],
  ['drafts/fail', {rpc: 'draft_fail', fields: ['id', 'lease', 'code']}],
]);
const draftUsageFields = ['prompt_tokens', 'completion_tokens', 'total_tokens'];
const draftFailures = new Set(['DRAFT_MODEL_ERROR', 'INVALID_AI_JSON']);
const draftControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u;
const holdReasons = new Set(['invalid_receipt', 'invalid_input', 'score_unconfirmed', 'invalid_result']);
const hexJob = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const equalFields = (value, fields) => object(value) && Object.keys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field));

function json(body, status = 200) {
  return Response.json(body, {status, headers: {'cache-control': 'no-store'}});
}

function scoreMatches(result, receipt, id) {
  return object(result) && object(receipt) && receipt.jobId === id && receipt.schemaVersion === 1 &&
    receipt.reviewStatus === 'pending_review' && receipt.model === result.model &&
    Number.isInteger(receipt.overallScore) && receipt.overallScore >= 0 && receipt.overallScore <= 100 &&
    result.overallScore === receipt.overallScore && result.grade === receipt.grade &&
    Array.isArray(result.items) && Array.isArray(receipt.items) &&
    result.items.length >= 1 && result.items.length <= 15 && result.items.length === receipt.items.length &&
    (receipt.origin === 'submission' ||
      (receipt.origin === 'openai_review' && result.source === 'openai_offline' && result.model === 'gpt-6.1-terra'));
}

function rpcArguments(op, fields, body) {
  if (!equalFields(body, fields) || typeof body.lease !== 'string' || !uuid.test(body.lease) ||
      (op !== 'claim' && (typeof body.id !== 'string' || !hexJob.test(body.id)))) return null;
  const params = {p_lease: body.lease};
  if (op !== 'claim') params.p_job_id = body.id;
  if (op === 'hold') {
    if (!holdReasons.has(body.reason)) return null;
    params.p_reason = body.reason;
  }
  if (op === 'save') {
    if (!scoreMatches(body.result, body.receipt, body.id)) return null;
    params.p_result = body.result;
    params.p_receipt = body.receipt;
  }
  return params;
}

function validDraftText(text, min, max) {
  return typeof text === 'string' && text.length <= max && text.trim().length >= min && !draftControl.test(text);
}

function validDraftQuestion(row) {
  return equalFields(row, ['question', 'answer', 'keyPoints']) &&
    validDraftText(row.question, 2, 500) && validDraftText(row.answer, 2, 3000) &&
    Array.isArray(row.keyPoints) && row.keyPoints.length >= 1 && row.keyPoints.length <= 5 &&
    row.keyPoints.every(point => validDraftText(point, 1, 200));
}

function draftRpcArguments(op, fields, body) {
  if (!equalFields(body, fields) || typeof body.lease !== 'string' || !uuid.test(body.lease)) return null;
  if (op === 'drafts/claim') return {p_lease: body.lease};
  if (typeof body.id !== 'string' || !uuid.test(body.id)) return null;
  const params = {p_id: body.id, p_lease: body.lease};
  if (op === 'drafts/fail') return draftFailures.has(body.code) ? {...params, p_code: body.code} : null;
  if (body.model !== 'gpt-6.1-terra' || !Array.isArray(body.questions) ||
      body.questions.length < 1 || body.questions.length > 15 || !body.questions.every(validDraftQuestion) ||
      !equalFields(body.usage, draftUsageFields) ||
      !draftUsageFields.every(key => Number.isSafeInteger(body.usage[key]) && body.usage[key] >= 0)) return null;
  return {...params, p_questions: body.questions, p_model: body.model, p_usage: body.usage};
}

function validReply(op, value) {
  if (op === 'drafts/claim') return value === null || (equalFields(value, ['id', 'prompt', 'count']) &&
    typeof value.id === 'string' && uuid.test(value.id) && typeof value.prompt === 'string' &&
    value.prompt.trim().length > 0 && Buffer.byteLength(value.prompt, 'utf8') <= 128 * 1024 &&
    Number.isInteger(value.count) && value.count >= 1 && value.count <= 15);
  if (op === 'claim') return value === null || (object(value) && typeof value.jobId === 'string' &&
    hexJob.test(value.jobId) && ['ready', 'scored'].includes(value.state));
  return typeof value === 'boolean';
}

export function createWorkerRelay({db, envId, prefix, verifyToken, verifyDraftToken}) {
  return async (request, next) => {
    const path = new URL(request.url).pathname;
    if (!path.startsWith('/worker/')) return next(request);
    const op = path.slice('/worker/'.length);
    const draft = draftOperations.get(op);
    const spec = draft ?? operations.get(op);
    if (!spec || envId !== 'unknown-roadrunner-d7cap6e21f517' || prefix !== 'tcl_r24_sync_v1' ||
        request.method !== 'POST' || request.headers.has('origin')) {
      return json({error: {code: 'ROUTE_NOT_FOUND'}}, 404);
    }
    const header = request.headers.get('authorization') || '';
    const token = header.length <= 16384 && /^Bearer ([^\s,]+)$/i.exec(header)?.[1];
    if (!token) return json({error: {code: 'WORKER_AUTH_REQUIRED'}}, 401);
    try {
      const verify = draft ? (verifyDraftToken ??= createGitHubDraftWorkerVerifier())
        : (verifyToken ??= createGitHubWorkerVerifier());
      if (await verify(token) !== true) throw new Error('Invalid identity');
    } catch (error) {
      console.warn(draft ? 'R24_DRAFT_WORKER_OIDC' : 'R24_SCORE_WORKER_OIDC', oidcFailureReason(error));
      return json({error: {code: 'WORKER_AUTH_FAILED'}}, 401);
    }
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json({error: {code: 'INVALID_WORKER_ARGUMENTS'}}, 400);
    }
    const body = await request.json().catch(() => null);
    const params = draft ? draftRpcArguments(op, spec.fields, body) : rpcArguments(op, spec.fields, body);
    if (!params) return json({error: {code: 'INVALID_WORKER_ARGUMENTS'}}, 400);
    try {
      const reply = await db.rpc(prefix + (draft ? '_' : '_worker_') + spec.rpc, params);
      if (reply?.error || !Array.isArray(reply?.data) || reply.data.length !== 1 ||
          !equalFields(reply.data[0], ['value'])) throw new Error('Unexpected queue response');
      const {value} = reply.data[0];
      if (validReply(op, value)) return json({value});
    } catch { /* Service errors can contain private database data. */ }
    return json({error: {code: 'QUEUE_UNAVAILABLE'}}, 503);
  };
}
