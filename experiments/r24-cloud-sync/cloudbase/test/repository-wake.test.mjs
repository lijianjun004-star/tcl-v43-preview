import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomBytes} from 'node:crypto';
import test from 'node:test';
import {handleWake} from '../repository-wake.mjs';
import {createRepositoryNotifier} from '../repository-notifier.mjs';

const proof = randomBytes(32).toString('base64url');
const namedSecret = 'r24-shanghai-github-wake';
const repo = 'lijianjun004-star/tcl-r24-score-archive';
const env = {
  R24_WAKE_CALL_PROOF_SHA256: createHash('sha256').update(proof).digest('hex'),
  R24_REPO_WAKE_ENABLED: 'true', R24_REPO_WAKE_REPOSITORY: repo, R24_REPO_WAKE_REPOSITORY_ID: '1474053872',
  R24_REPO_WAKE_APP_ID: '5966109', R24_REPO_WAKE_INSTALLATION_ID: '186820782',
  R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_NAME: namedSecret, R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_VERSION: 'v1',
  TENCENTCLOUD_SECRETID: 'test-id', TENCENTCLOUD_SECRETKEY: 'test-key', TENCENTCLOUD_SESSIONTOKEN: 'test-session',
};
const saved = {signal: 'submission_saved', proof};
const draft = {signal: 'draft_requested', proof};
const check = {signal: 'connection_check', proof};

test('only fixed authenticated wake signals are accepted', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; };
  for (const event of [
    null, [], JSON.stringify(saved), Object.create(saved), {body: saved}, {...saved, extra: 'noise'},
    {proof}, {signal: 'submission_saved'}, {...saved, signal: 'sweep'}, {...check, proof: env.R24_WAKE_CALL_PROOF_SHA256},
    {...draft, material: 'synthetic'}, {...draft, workflow: 'alternate.yml'}, {...draft, proof: '0'.repeat(48)},
    {...saved, proof: 42}, {...saved, proof: 'x'.repeat(42)}, {...saved, proof: 'x'.repeat(129)}, {...saved, proof: proof + ' '},
  ]) assert.deepEqual(await handleWake(event, {env, fetchImpl}), {ok: false});
  for (const digest of [undefined, '', '1'.repeat(63), 'g'.repeat(64), '0'.repeat(64)]) {
    assert.deepEqual(await handleWake(saved, {env: {...env, R24_WAKE_CALL_PROOF_SHA256: digest}, fetchImpl}), {ok: false});
  }
  assert.deepEqual(await handleWake(check, {env, fetchImpl}), {ok: true, signal: 'connection_check'});
  assert.equal(calls, 0);
});

test('valid submissions require the fixed App, repository, installation and managed v1 key', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; };
  for (const overrides of [
    {R24_REPO_WAKE_ENABLED: 'false'}, {R24_REPO_WAKE_APP_ID: '5'}, {R24_REPO_WAKE_INSTALLATION_ID: '6'},
    {R24_REPO_WAKE_REPOSITORY: 'test/other'}, {R24_REPO_WAKE_REPOSITORY_ID: '7'},
    {R24_REPO_WAKE_APP_PRIVATE_KEY: 'test-injected'}, {R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_NAME: 'another'},
    {R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_VERSION: 'v2'}, {R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_VERSION: undefined},
  ]) {
    await assert.rejects(handleWake(saved, {env: {...env, ...overrides}, fetchImpl}), {message: 'Repository wake failed'});
  }
  assert.equal(calls, 0);
});

const pem = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({type: 'pkcs1', format: 'pem'});
const metadata = {private: true, visibility: 'private', id: 1474053872, full_name: repo, default_branch: 'main'};
function transport(dispatch) {
  const calls = [];
  async function fetchImpl(url, opts) {
    calls.push({url, opts});
    if (url === 'https://ssm.tencentcloudapi.com/') {
      return Response.json({Response: {SecretName: namedSecret, VersionId: 'v1', SecretString: pem}});
    }
    if (url.endsWith('/access_tokens')) return Response.json({token: 'synthetic-token'}, {status: 201});
    if (opts.method === 'GET') return Response.json(metadata);
    return dispatch();
  }
  return {calls, fetchImpl};
}

test('the helper shares a 20s budget across the fixed data-free dispatch and direct callers keep 3s', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const {calls, fetchImpl} = transport(() => new Response(null, {status: 204}));
  assert.deepEqual(await handleWake(saved, {env, fetchImpl}), {ok: true, signal: 'submission_saved'});
  assert.deepEqual(calls.map(c => c.url), [
    'https://ssm.tencentcloudapi.com/', 'https://api.github.com/app/installations/186820782/access_tokens',
    'https://api.github.com/repos/' + repo, 'https://api.github.com/repos/' + repo + '/actions/workflows/r24-private-score-archive.yml/dispatches',
  ]);
  assert.deepEqual(JSON.parse(calls[0].opts.body), {SecretName: namedSecret, VersionId: 'v1'});
  assert.deepEqual(JSON.parse(calls[1].opts.body), {repository_ids: [1474053872], permissions: {actions: 'write'}});
  assert.deepEqual(JSON.parse(calls[3].opts.body), {ref: 'main', inputs: {signal: 'submission_saved'}});
  assert.ok(calls.every(({opts}) => opts.signal === calls[0].opts.signal));
  assert.equal(await createRepositoryNotifier({env, fetchImpl})(), true);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[20000], [3000]]);
});

test('negative and throwing GitHub replies become a fixed retryable SCF function error', async () => {
  for (const dispatch of [() => new Response(null, {status: 403}), () => { throw new Error('sensitive upstream value'); }]) {
    const {fetchImpl} = transport(dispatch);
    await assert.rejects(handleWake(saved, {env, fetchImpl}), err => {
      assert.equal(err.message, 'Repository wake failed');
      assert.equal(err.cause, undefined);
      assert.doesNotMatch(err.stack, /sensitive upstream value/);
      return true;
    });
  }
});

test('authenticated drafts wake the fixed private draft workflow with no job material', async () => {
  const {calls, fetchImpl} = transport(() => new Response(null, {status: 204}));
  assert.deepEqual(await handleWake(draft, {env, fetchImpl}), {ok: true, signal: 'draft_requested'});
  assert.equal(calls.length, 4);
  assert.deepEqual(JSON.parse(calls[1].opts.body), {repository_ids: [1474053872], permissions: {actions: 'write'}});
  assert.equal(calls[3].url, 'https://api.github.com/repos/' + repo + '/actions/workflows/r24-private-draft.yml/dispatches');
  assert.deepEqual(JSON.parse(calls[3].opts.body), {ref: 'main', inputs: {signal: 'draft_requested'}});
});
