import {sign as signCloudApi} from '@cloudbase/signature-nodejs';

const host = 'scf.tencentcloudapi.com';
const endpoint = 'https://' + host + '/';
const proofPattern = /^[A-Za-z0-9_-]{43,128}$/;
const requestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const diagnosticCodes = new Set([
  'UnauthorizedOperation', 'AuthFailure.UnauthorizedOperation', 'AuthFailure.SecretIdNotFound',
  'AuthFailure.SignatureFailure', 'AuthFailure.SignatureExpire', 'AuthFailure.TokenFailure',
  'AuthFailure.InvalidAuthorization', 'ResourceNotFound', 'ResourceNotFound.Function',
  'ResourceNotFound.Namespace', 'RequestLimitExceeded', 'LimitExceeded', 'InternalError',
]);

async function invokeWake(signal, env, fetchImpl, onDiagnostic) {
  function fail(reason, httpStatus, envelope) {
    if (onDiagnostic) {
      const detail = {reason};
      if (Number.isInteger(httpStatus)) detail.httpStatus = httpStatus;
      if (diagnosticCodes.has(envelope?.Error?.Code)) detail.code = envelope.Error.Code;
      if (typeof envelope?.RequestId === 'string' && requestIdPattern.test(envelope.RequestId)) {
        detail.requestId = envelope.RequestId;
      }
      onDiagnostic(detail);
    }
    return false;
  }

  const proof = env.R24_WAKE_CALL_PROOF;
  if (typeof proof !== 'string' || !proofPattern.test(proof)) return fail('proof_unconfigured');
  // SCF refreshes temporary runtime credentials. Read them on every invocation.
  const {TENCENTCLOUD_SECRETID: secretId, TENCENTCLOUD_SECRETKEY: secretKey, TENCENTCLOUD_SESSIONTOKEN: token} = env;
  if (!secretId || !secretKey || !token) return fail('credentials_unavailable');
  const check = signal === 'connection_check';
  const params = {
    FunctionName: 'tcl-r24-score-wake', Namespace: 'default',
    InvocationType: check ? 'RequestResponse' : 'Event', LogType: 'None',
    ClientContext: JSON.stringify({signal, proof}),
  };
  const headers = {Host: host, 'Content-Type': 'application/json'};
  let response, envelope;
  try {
    const {authorization, timestamp} = signCloudApi({
      method: 'POST', url: endpoint, headers, params, service: 'scf', secretId, secretKey,
      timestamp: Math.floor(Date.now() / 1000), isCloudApi: true,
    });
    response = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(check ? 12000 : 3000),
      body: JSON.stringify(params),
      headers: {...headers, Authorization: authorization, 'X-TC-Timestamp': String(timestamp),
        'X-TC-Action': 'Invoke', 'X-TC-Region': 'ap-shanghai', 'X-TC-Version': '2018-04-16',
        'X-TC-Token': token},
    });
    envelope = (await response.json()).Response;
  } catch {
    return fail('request_failed', response?.status);
  }
  if (!response.ok || envelope?.Error) return fail('scf_error', response.status, envelope);
  const result = envelope?.Result;
  if (typeof result?.FunctionRequestId !== 'string' || !result.FunctionRequestId.trim() ||
      (result.InvokeResult != null && result.InvokeResult !== 0) || result.ErrMsg) {
    return fail('invocation_failed', response.status, envelope);
  }
  // An Event receipt acknowledges enqueue only. A connection check must run the helper.
  if (!check) return result.RetMsg == null || result.RetMsg === '';
  if (typeof result.RetMsg === 'string' && result.RetMsg.length <= 512) {
    try {
      const decoded = JSON.parse(result.RetMsg);
      const reply = typeof decoded === 'string' ? JSON.parse(decoded) : decoded;
      if (reply?.ok === true && reply.signal === 'connection_check' && Object.keys(reply).length === 2) {
        return true;
      }
    } catch {
      // The provider may return runtime error text. Never forward it to diagnostics.
    }
  }
  return fail('helper_rejected', response.status, envelope);
}

export function createScoreWakeNotifier({env = process.env, fetchImpl = fetch} = {}) {
  if (env.R24_REPO_WAKE_ENABLED !== 'true') return undefined;
  return () => invokeWake('submission_saved', env, fetchImpl);
}

export function createDraftWakeNotifier({env = process.env, fetchImpl = fetch} = {}) {
  if (env.R24_REPO_WAKE_ENABLED !== 'true') return undefined;
  return () => invokeWake('draft_requested', env, fetchImpl);
}

// For a directly invoked administrative check before submissions are enabled.
export function checkScoreWakeConnection({env = process.env, fetchImpl = fetch, onDiagnostic} = {}) {
  return invokeWake('connection_check', env, fetchImpl, onDiagnostic);
}
