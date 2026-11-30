import assert from 'node:assert/strict';
import test from 'node:test';
import {checkScoreWakeConnection, createDraftWakeNotifier, createScoreWakeNotifier} from '../score-wake-client.mjs';

const env = {
  R24_REPO_WAKE_ENABLED: 'true', R24_WAKE_CALL_PROOF: '0123456789abcdef'.repeat(4),
  TENCENTCLOUD_SECRETID: 'test-role-id', TENCENTCLOUD_SECRETKEY: 'test-role-secret',
  TENCENTCLOUD_SESSIONTOKEN: 'test-role-token',
};
const requestId = '00000000-0000-4000-8000-000000000000';
const receipt = {FunctionRequestId: 'function-request', InvokeResult: 0, ErrMsg: '', RetMsg: ''};
const connection = {ok: true, signal: 'connection_check'};

function setup(response, config = env) {
  const calls = [], details = [];
  const options = {env: config, fetchImpl: async (url, init) => {
    calls.push({url, init});
    return typeof response === 'function' ? response(init) : Response.json(response);
  }, onDiagnostic: detail => details.push(detail)};
  return {notify: createScoreWakeNotifier(options), notifyDraft: createDraftWakeNotifier(options),
    check: () => checkScoreWakeConnection(options), calls, details};
}

test('new submissions request only the fixed Shanghai helper with an authenticated Event', async t => {
  t.mock.method(Date, 'now', () => 1700000000000);
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const {notify, calls} = setup({Response: {RequestId: requestId, Result: receipt}});
  // Even if a caller passes data, only the fixed signal and runtime proof can be sent.
  assert.equal(await notify({submission: 'private text', signal: 'connection_check'}), true);
  assert.equal(calls.length, 1);
  const [{url, init}] = calls;
  assert.equal(url, 'https://scf.tencentcloudapi.com/');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.signal, timeout.mock.calls[0].result);
  assert.deepEqual(timeout.mock.calls[0].arguments, [3000]);
  assert.deepEqual(JSON.parse(init.body), {
    FunctionName: 'tcl-r24-score-wake', Namespace: 'default', LogType: 'None', InvocationType: 'Event',
    ClientContext: JSON.stringify({signal: 'submission_saved', proof: env.R24_WAKE_CALL_PROOF}),
  });
  assert.deepEqual(init.headers, {
    Host: 'scf.tencentcloudapi.com', 'Content-Type': 'application/json', 'X-TC-Timestamp': '1700000000',
    'X-TC-Region': 'ap-shanghai', 'X-TC-Action': 'Invoke', 'X-TC-Version': '2018-04-16',
    'X-TC-Token': 'test-role-token', Authorization: 'TC3-HMAC-SHA256 Credential=test-role-id/2023-11-14/scf/tc3_request, SignedHeaders=content-type;host, Signature=f8a45bf7a11cbdd614e449ff97a0b123694b7bb3f34441a263a77867f46de24d',
  });
});

test('draft requests enqueue only their fixed signal and proof with the existing SCF role', async () => {
  const {notifyDraft, calls} = setup({Response: {RequestId: requestId, Result: receipt}});
  assert.equal(await notifyDraft({signal: 'submission_saved', prompt: 'synthetic private text'}), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    FunctionName: 'tcl-r24-score-wake', Namespace: 'default', LogType: 'None', InvocationType: 'Event',
    ClientContext: JSON.stringify({signal: 'draft_requested', proof: env.R24_WAKE_CALL_PROOF}),
  });
  assert.equal(setup({}, {...env, R24_REPO_WAKE_ENABLED: 'false'}).notifyDraft, undefined);
  const noProof = setup({}, {...env, R24_WAKE_CALL_PROOF: ''});
  assert.equal(await noProof.notifyDraft(), false);
  assert.equal(noProof.calls.length, 0);
});

test('an SCF API request ID alone, runtime errors and malformed receipts cannot acknowledge a wake', async () => {
  for (const response of [
    () => {throw new Error('synthetic network failure');}, () => new Response('not JSON', {status: 503}),
    {Response: {Error: {Code: 'UnauthorizedOperation'}, Result: receipt}},
    {Response: {RequestId: requestId}}, {Response: {Result: {...receipt, FunctionRequestId: ' '}}},
    {Response: {Result: {...receipt, ErrMsg: 'error'}}}, {Response: {Result: {...receipt, InvokeResult: 1}}},
    {Response: {Result: {...receipt, RetMsg: 'unexpected synchronous reply'}}},
  ]) {
    assert.equal(await setup(response).notify(), false);
  }
});

test('submission wakes require opt-in and both invocation paths require proof and a temporary SCF session', async () => {
  for (const enabled of [undefined, 'false', 'TRUE']) {
    assert.equal(setup({}, {...env, R24_REPO_WAKE_ENABLED: enabled}).notify, undefined);
  }
  for (const overrides of [
    ...[undefined, 'x'.repeat(42), 'x'.repeat(129), 'x'.repeat(43) + '\n'].map(proof => ({R24_WAKE_CALL_PROOF: proof})),
    ...['TENCENTCLOUD_SECRETID', 'TENCENTCLOUD_SECRETKEY', 'TENCENTCLOUD_SESSIONTOKEN'].map(name => ({[name]: ''})),
  ]) {
    const {notify, check, calls, details} = setup({}, {...env, ...overrides});
    assert.equal(await notify(), false);
    assert.equal(await check(), false);
    assert.equal(calls.length, 0);
    assert.deepEqual(details, [{reason: 'R24_WAKE_CALL_PROOF' in overrides ? 'proof_unconfigured' : 'credentials_unavailable'}]);
  }
});

test('the administrative connection check uses a synchronous invocation before the master switch is enabled', async () => {
  const config = {...env, R24_REPO_WAKE_ENABLED: 'false', R24_WAKE_CALL_PROOF: 'b64url-_'.repeat(6)};
  const reply = JSON.stringify(connection);
  for (const RetMsg of [reply, JSON.stringify(reply)]) {
    const {check, calls, details} = setup({Response: {Result: {...receipt, RetMsg}}}, config);
    assert.equal(await check(), true);
    assert.deepEqual(details, []);
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      FunctionName: 'tcl-r24-score-wake', Namespace: 'default', InvocationType: 'RequestResponse', LogType: 'None',
      ClientContext: JSON.stringify({signal: 'connection_check', proof: config.R24_WAKE_CALL_PROOF}),
    });
  }
});

test('administrative checks require the exact helper response and expose bounded diagnostics on failure', async () => {
  for (const RetMsg of ['', 'malformed', JSON.stringify({ok: true, signal: 'submission_saved'}), JSON.stringify({ok: false}),
    JSON.stringify({...connection, unexpected: true}), JSON.stringify(JSON.stringify(JSON.stringify(connection)))]) {
    const {check, details} = setup({Response: {RequestId: requestId, Result: {...receipt, RetMsg}}});
    assert.equal(await check(), false);
    assert.deepEqual(details, [{reason: 'helper_rejected', httpStatus: 200, requestId}]);
  }
  const error = {Code: 'AuthFailure.UnauthorizedOperation', Message: 'simulated sensitive text'};
  const denied = setup(() => Response.json({Response: {RequestId: requestId, Error: error}}, {status: 403}));
  assert.equal(await denied.check(), false);
  assert.deepEqual(denied.details, [{reason: 'scf_error', httpStatus: 403, code: error.Code, requestId}]);
  const unknown = setup({Response: {RequestId: 'sensitive text', Error: {Code: env.R24_WAKE_CALL_PROOF}}});
  assert.equal(await unknown.check(), false);
  assert.deepEqual(unknown.details, [{reason: 'scf_error', httpStatus: 200}]);
});
