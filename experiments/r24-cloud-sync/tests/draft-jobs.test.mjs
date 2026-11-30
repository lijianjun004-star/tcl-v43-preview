import assert from 'node:assert/strict';
import test from 'node:test';

import {createApi} from '../backend/api.mjs';
import {createMemoryStore} from '../backend/memory-store.mjs';
import {createRepositoryDraftQueue} from '../cloudbase/draft-queue.mjs';

const jobId = 'e788416b-b5e6-4fda-bc4c-8ac8d9b6f94b';
const draftPath = '/assignments/draft';
const source = {material: '合成资料：A123 练习款电视送装前要提前一天预约。', boardId: '01', platform: '京东', count: 3};
const question = {question: '想要明天安装电视，应怎么安排？', answer: '请提前一天预约送装。', keyPoints: ['提前一天预约']};
const usage = {prompt_tokens: 75, completion_tokens: 34, total_tokens: 109};
const owner = {id: 'ops-one', teamId: 'team-one', role: 'operator', displayName: '合成运营甲', active: true};
const identities = {
  owner,
  colleague: {...owner, id: 'ops-two', displayName: '合成运营乙'},
  outside: {...owner, teamId: 'team-two'},
  anchor: {...owner, id: 'anchor-one', role: 'anchor', displayName: '合成主播'},
  denied: {...owner, id: 'ops-denied'},
};

function client(jobs) {
  const audit = [];
  const api = createApi({
    authenticate: async token => identities[token] ?? null,
    store: createMemoryStore(),
    draftGeneration: {
      mode: 'github_openai', model: 'gpt-6.1-terra', source: 'openai_repository', jobs,
      canGenerate: actor => actor.role === 'operator' && actor.id !== identities.denied.id,
      async generate() { assert.fail('repository draft must use its queue'); },
    },
    logDraft: entry => audit.push(entry),
  });
  async function call(method, path, as, body) {
    const headers = new Headers();
    if (as) headers.set('authorization', 'Bearer ' + as);
    if (body) headers.set('content-type', 'application/json');
    const response = await api(new Request('https://r24.example.test' + path,
      {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}));
    return {status: response.status, data: await response.json()};
  }
  return {call, audit};
}

const jobPath = draftPath + '/jobs/' + jobId;
const body = {...source, clientRequestId: jobId};
const enqueueRpc = 'tcl_r24_sync_v1_draft_enqueue';
const readRpc = 'tcl_r24_sync_v1_draft_read';
const reply = value => ({data: [{value}], error: null});

function fixture(rpc, options = {}) {
  const calls = [];
  let wakes = 0;
  const jobs = createRepositoryDraftQueue({
    postgres: {async rpc(name, args) { calls.push({name, args}); return rpc(name, args); }},
    async notify() { wakes++; },
    ...options,
  });
  return {...client(jobs), calls, wakes: () => wakes};
}

test('only eligible operators can enqueue or poll, and older clients cannot create paid jobs', async () => {
  const f = fixture(() => { throw new Error('unexpected queue access'); });
  for (const [method, path, payload] of [['POST', draftPath, body], ['GET', jobPath, undefined]]) {
    assert.equal((await f.call(method, path, null, payload)).status, 401);
    const anchor = await f.call(method, path, 'anchor', payload);
    assert.equal(anchor.status, 403);
    assert.equal(anchor.data.error.code, 'OPERATOR_REQUIRED');
    const denied = await f.call(method, path, 'denied', payload);
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error.code, 'AI_DRAFT_UNAVAILABLE');
  }
  const legacy = await f.call('POST', draftPath, 'owner', source);
  assert.equal(legacy.status, 409);
  assert.equal(legacy.data.error.code, 'DRAFT_CLIENT_UPDATE_REQUIRED');
  const invalid = await f.call('POST', draftPath, 'owner', {...body, clientRequestId: 'bad-id'});
  assert.equal(invalid.status, 422);
  assert.equal(invalid.data.error.code, 'AI_DRAFT_INPUT_INVALID');
  const spoof = await f.call('POST', draftPath, 'owner', {...body, owner: identities.colleague.id});
  assert.equal(spoof.status, 422);
  for (const count of [0, 16]) {
    assert.equal((await f.call('POST', draftPath, 'owner', {...body, count})).status, 422);
  }
  assert.deepEqual(f.calls, []);
  assert.equal(f.wakes(), 0);
});

test('replayed submission keeps one job, reserves the Shanghai-scoped limit, and wakes once', async () => {
  let created = true;
  const f = fixture((name, args) => {
    assert.equal(name, enqueueRpc);
    assert.deepEqual(Object.keys(args).sort(), ['p_count', 'p_daily_limit', 'p_id', 'p_owner', 'p_prompt', 'p_team']);
    assert.equal(args.p_daily_limit, 3);
    assert.equal(args.p_id, jobId);
    assert.equal(args.p_owner, owner.id);
    assert.equal(args.p_team, owner.teamId);
    assert.equal(args.p_count, source.count);
    assert.ok(args.p_prompt.includes(source.material));
    const result = reply({id: jobId, state: 'queued', created});
    created = false;
    return result;
  }, {dailyLimit: 3});
  const responses = await Promise.all([f.call('POST', draftPath, 'owner', body), f.call('POST', draftPath, 'owner', body)]);
  for (const response of responses) {
    assert.equal(response.status, 202);
    assert.equal(response.data.id, jobId);
    assert.equal(response.data.requestId, jobId);
    assert.equal(response.data.source, 'openai_repository');
    assert.equal(response.data.state, 'queued');
    assert.ok(!JSON.stringify(response.data).includes(source.material));
    assert.ok(!Object.hasOwn(response.data, 'questions'));
  }
  assert.deepEqual(f.calls[0], f.calls[1]);
  assert.equal(f.wakes(), 1);
  assert.ok(!JSON.stringify(f.audit).includes(source.material));
});

test('queue errors map to stable public codes without exposing an RPC error or waking a worker', async () => {
  const cases = [
    [{error: {code: 'P0001', message: 'AI_DRAFT_LIMIT'}}, 429, 'AI_DRAFT_LIMIT'],
    [{error: {code: '23505', message: 'AI_DRAFT_REQUEST_CONFLICT'}}, 409, 'AI_DRAFT_REQUEST_CONFLICT'],
    [{error: {code: '08006', message: 'private database connection detail'}}, 503, 'AI_DRAFT_QUEUE_UNAVAILABLE'],
    [new TypeError('private database transport detail'), 503, 'AI_DRAFT_QUEUE_UNAVAILABLE'],
    [{data: [], error: null}, 503, 'AI_DRAFT_QUEUE_UNAVAILABLE'],
  ];
  for (const [failure, http, code] of cases) {
    const f = fixture(() => {
      if (failure instanceof Error) throw failure;
      return failure;
    });
    const response = await f.call('POST', draftPath, 'owner', body);
    assert.equal(response.status, http);
    assert.equal(response.data.error.code, code);
    assert.doesNotMatch(JSON.stringify(response.data), /private database/);
    assert.equal(f.wakes(), 0);
  }
});

test('a draft can be read only with the original team and operator, even if its UUID is known', async () => {
  const f = fixture((name, args) => {
    assert.equal(name, readRpc);
    assert.deepEqual(Object.keys(args).sort(), ['p_id', 'p_owner', 'p_team']);
    assert.equal(args.p_id, jobId);
    return reply(args.p_owner === owner.id && args.p_team === owner.teamId ? {id: jobId, state: 'queued'} : null);
  });
  for (const [as, id, team] of [
    ['colleague', identities.colleague.id, owner.teamId],
    ['outside', owner.id, identities.outside.teamId],
  ]) {
    const response = await f.call('GET', jobPath, as);
    assert.equal(response.status, 404);
    assert.equal(response.data.error.code, 'AI_DRAFT_JOB_NOT_FOUND');
    assert.deepEqual(f.calls.at(-1).args, {p_id: jobId, p_team: team, p_owner: id});
  }
  const own = await f.call('GET', jobPath, 'owner');
  assert.ok([200, 202].includes(own.status));
  assert.equal(own.data.id, jobId);
  assert.equal(own.data.state, 'queued');
  assert.equal(f.wakes(), 0);
});

test('only a validated completed Terra draft, its real usage and public identifiers are returned', async () => {
  const completed = {id: jobId, state: 'completed', count: 3, questions: [question], model: 'gpt-6.1-terra', usage};
  const f = fixture(() => reply(completed));
  const response = await f.call('GET', jobPath, 'owner');
  assert.equal(response.status, 200);
  const result = response.data;
  assert.equal(result.id, jobId);
  assert.equal(result.requestId, jobId);
  assert.equal(result.state, 'completed');
  assert.equal(result.source, 'openai_repository');
  assert.equal(result.model, completed.model);
  assert.equal(result.degraded, false);
  assert.deepEqual(result.questions, [question]);
  assert.deepEqual(result.usage, usage);

  for (const patch of [
    {model: 'hy3'}, {usage: {total_tokens: 12}}, {usage: {...usage, prompt_tokens: -1}},
    {questions: [{...question, keyPoints: []}]}, {questions: []}, {count: 1, questions: [question, question]},
  ]) {
    const faulty = fixture(() => reply({...completed, ...patch}));
    const bad = await faulty.call('GET', jobPath, 'owner');
    assert.equal(bad.status, 502);
    assert.equal(bad.data.error.code, 'INVALID_AI_JSON');
    assert.ok(!JSON.stringify(bad.data).includes(question.answer));
    assert.equal(faulty.wakes(), 0);
  }
});

test('an uncapped queued job remains accepted when the first wake notification is unavailable', async () => {
  let notifications = 0;
  const f = fixture((_name, args) => {
    assert.equal(args.p_daily_limit, null);
    return reply({id: jobId, state: 'queued', created: true});
  }, {notify: async () => {
    notifications++;
    throw new Error('wake service unavailable');
  }});
  const response = await f.call('POST', draftPath, 'owner', body);
  assert.equal(response.status, 202);
  assert.equal(response.data.id, jobId);
  assert.equal(notifications, 1);
});

test('polling a queued job respects the database wake flag and hides it from the operator', async () => {
  let notifications = 0;
  const polls = [true, false, undefined];
  const f = fixture(() => {
    const wake = polls.shift();
    return reply({id: jobId, state: 'queued', ...(wake === undefined ? {} : {wake})});
  }, {notify: async () => {
    notifications++;
    throw new Error('synthetic wake outage');
  }});
  for (let poll = 0; poll < 3; poll++) {
    const response = await f.call('GET', jobPath, 'owner');
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, {id: jobId, state: 'queued'});
    assert.equal(notifications, 1);
  }
});

test('operators can read terminal failures including both queue and model-run timeouts', async () => {
  for (const code of ['DRAFT_MODEL_ERROR', 'INVALID_AI_JSON', 'AI_DRAFT_QUEUE_TIMEOUT', 'AI_DRAFT_RUN_TIMEOUT']) {
    const f = fixture(() => reply({id: jobId, state: 'failed', code, diagnostic: 'private upstream detail'}));
    const response = await f.call('GET', jobPath, 'owner');
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, {id: jobId, state: 'failed', code, requestId: jobId});
    assert.equal(f.wakes(), 0);
  }
});
