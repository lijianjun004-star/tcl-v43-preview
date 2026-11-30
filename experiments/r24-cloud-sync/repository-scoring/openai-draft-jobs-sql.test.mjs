import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';

const migration = name => readFile(new URL('../cloudbase/' + name, import.meta.url), 'utf8');
const install = await migration('schema-openai-draft-jobs.sql');
const team = 'r24-pilot', owner = 'operator_437', model = 'gpt-6.1-terra';
const prompt = '合成测试资料';
const questions = [{question:'合成问题',answer:'合成回答',keyPoints:['要点']}];
const usage = {prompt_tokens:6, completion_tokens:5, total_tokens:11};
const roles = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role pilot_owner;
  grant create on schema public to pilot_owner;
  do $$ begin execute format('grant create on database %I to pilot_owner', current_database()); end $$;
  set role pilot_owner;
`;

function queue(query) {
  const rpc = async (name, args) => {
    const params = args.map((_, index) => '$' + (index+1)).join(',');
    const rows = (await query('select * from public.tcl_r24_sync_v1_draft_' + name + '(' + params + ')', args)).rows;
    assert.equal(rows.length, 1);
    return rows[0].value;
  };
  return {
    enqueue: (id, text=prompt, count=1, daily=null, operator=owner, org=team) =>
      rpc('enqueue',[id, org, operator, text, count, daily]),
    read: (id, operator=owner, org=team) => rpc('read',[id, org, operator]),
    claim: lease => rpc('claim',[lease]),
    finish: (id, lease, items=questions, tokens=usage, target=model) =>
      rpc('finish',[id, lease, JSON.stringify(items), target, JSON.stringify(tokens)]),
    fail: (id, lease, code='DRAFT_MODEL_ERROR') => rpc('fail',[id, lease, code]),
    cleanup: () => rpc('cleanup',[]),
  };
}

test('temporary draft RPCs in isolated PGlite', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(roles);
  await db.exec(await migration('schema-ai-drafts.sql'));
  await db.exec(install);
  const q = queue(db.query.bind(db));
  const query = async (sql,args=[]) => (await db.query(sql,args)).rows;
  async function actor(role, claimRole=role) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({role:claimRole})]);
    await db.exec('set role ' + role);
  }
  async function inspect(id) {
    await actor('pilot_owner');
    const rows = await query('select * from r24_draft_jobs.jobs where id=$1',[id]);
    await actor('service_role');
    return rows[0];
  }
  async function age(id, column) {
    await actor('pilot_owner');
    await query("update r24_draft_jobs.jobs set " + column + "=now()-interval '3 minutes' where id=$1",[id]);
    await actor('service_role');
  }
  await actor('service_role');

  await t.test('owner scope, deduplication, immutable idempotent result and one quota reservation', async () => {
    const id=randomUUID(), lease=randomUUID(), wrong=randomUUID();
    assert.deepEqual(await q.enqueue(id,prompt,1,1), {id,state:'queued',created:true});
    assert.deepEqual(await q.enqueue(id,prompt,1,1), {id,state:'queued',created:false});
    const conflict = {code:'23505',message:'AI_DRAFT_REQUEST_CONFLICT'};
    for (const attempt of [
      () => q.enqueue(id,'another source',1,1), () => q.enqueue(id,prompt,2),
      () => q.enqueue(id,prompt,1,null,'other'), () => q.enqueue(id,prompt,1,null,owner,'other'),
    ]) await assert.rejects(attempt(),conflict);
    const excess = randomUUID();
    await assert.rejects(q.enqueue(excess,prompt,1,1), {code:'P0001',message:'AI_DRAFT_LIMIT'});
    for (const read of [q.read(excess),q.read(id,'other'),q.read(id,owner,'other')]) assert.equal(await read,null);
    assert.deepEqual(await q.claim(lease),{id,prompt,count:1});
    assert.equal((await inspect(id)).prompt,null);
    assert.deepEqual(await q.enqueue(id,prompt,1,1),{id,state:'running',created:false});
    assert.deepEqual(await q.read(id),{id,state:'running'});
    assert.equal(await q.claim(lease),null);
    assert.equal(await q.claim(wrong),null);
    assert.equal(await q.finish(id,wrong),false);
    assert.equal(await q.fail(id,wrong),false);
    for (const items of [[], [...questions,...questions], [{...questions[0],privateField:'secret'}],
      [{...questions[0],keyPoints:'bad'}], [{...questions[0],keyPoints:[]}],
      [{...questions[0],keyPoints:Array(6).fill('point')}], [{...questions[0],question:null}]]) {
      assert.equal(await q.finish(id,lease,items),false);
    }
    for (const tokens of [null, {total_tokens:1}, {...usage,prompt_tokens:-1},
      {...usage,completion_tokens:1.5}, {...usage,debug:'raw data'}]) {
      assert.equal(await q.finish(id,lease,questions,tokens),false);
    }
    assert.equal(await q.finish(id,lease,questions,usage,'other-model'),false);
    assert.equal(await q.finish(id,lease),true);
    assert.equal(await q.finish(id,lease),true);
    assert.equal(await q.finish(id,lease,questions,{...usage,total_tokens:15}),false);
    assert.equal(await q.fail(id,lease),false);
    assert.deepEqual(await q.read(id),{id,state:'completed',count:1,questions,model,usage});
    assert.equal(await q.read(id,'other'),null);
    assert.equal(await q.read(id,owner,'other'),null);
    assert.deepEqual(await q.enqueue(id,prompt,1,1),{id,state:'completed',created:false});
    await assert.rejects(q.enqueue(id,'modified'),conflict);
    await actor('pilot_owner');
    assert.deepEqual(await query('select reserved_calls from public.tcl_r24_sync_v1_ai_draft_quota'),[{reserved_calls:1}]);
    await assert.rejects(db.exec(install),{code:'42P06'});
    await actor('service_role');
    assert.equal((await q.read(id)).state,'completed');
  });

  await t.test('a lost worker response or expired lease never releases a second paid attempt', async () => {
    const id=randomUUID(), lease=randomUUID();
    await q.enqueue(id);
    assert.equal((await q.claim(lease)).id,id);
    await age(id,'deadline');
    assert.equal(await q.finish(id,lease),false);
    assert.equal(await q.fail(id,lease),false);
    assert.equal(await q.claim(randomUUID()),null);
    assert.deepEqual(await q.read(id),{id,state:'failed',code:'AI_DRAFT_RUN_TIMEOUT'});
    assert.equal((await q.enqueue(id)).created,false);
    assert.equal((await inspect(id)).prompt,null);
    const failed=randomUUID(), failedLease=randomUUID();
    await q.enqueue(failed);
    await q.claim(failedLease);
    assert.equal(await q.fail(failed,failedLease,'raw model error with input text'),false);
    assert.equal(await q.fail(failed,failedLease,'INVALID_AI_JSON'),true);
    assert.equal(await q.fail(failed,failedLease,'INVALID_AI_JSON'),true);
    assert.equal(await q.fail(failed,failedLease,'DRAFT_MODEL_ERROR'),false);
    assert.equal(await q.finish(failed,failedLease),false);
    assert.deepEqual(await q.read(failed),{id:failed,state:'failed',code:'INVALID_AI_JSON'});
  });

  await t.test('owner polling recovers a lost wake at most once per two minutes; only fresh jobs can run', async () => {
    const id=randomUUID();
    await q.enqueue(id,prompt,1,0);
    assert.deepEqual(await q.read(id),{id,state:'queued'});
    await age(id,'last_wake_at');
    assert.equal(await q.read(id,'other'),null);
    assert.equal(await q.read(id,owner,'other'),null);
    assert.deepEqual(await q.read(id),{id,state:'queued',wake:true});
    assert.deepEqual(await q.read(id),{id,state:'queued'});
    await age(id,'deadline');
    await age(id,'last_wake_at');
    assert.deepEqual(await q.read(id),{id,state:'failed',code:'AI_DRAFT_QUEUE_TIMEOUT'});
    assert.equal((await inspect(id)).prompt,null);
    assert.equal(await q.claim(randomUUID()),null);
  });

  await t.test('scheduled cleanup expires idle queues and purges all retained material at 24h', async () => {
    const id=randomUUID(), completed=randomUUID();
    await q.enqueue(completed);
    const lease=randomUUID();
    await q.claim(lease);
    await q.finish(completed,lease);
    await q.enqueue(id);
    await actor('pilot_owner');
    assert.deepEqual(await query(`select deadline-queued_at=interval '15 minutes' as queue_ok,
      purge_at-queued_at=interval '24 hours' as ttl_ok from r24_draft_jobs.jobs where id=$1`,[id]),
      [{queue_ok:true,ttl_ok:true}]);
    await age(id,'deadline');
    assert.equal(await q.cleanup(),1);
    assert.equal((await inspect(id)).prompt,null);
    await age(id,'purge_at');
    await age(completed,'purge_at');
    assert.equal(await q.cleanup(),2);
    assert.equal(await q.cleanup(),0);
    assert.equal(await inspect(completed),undefined);
    assert.equal(await q.read(id),null);
    await actor('pilot_owner');
    await query(`insert into r24_draft_jobs.jobs(id,team,owner_id,prompt,prompt_hash,requested_count,purge_at)
      select gen_random_uuid(),'bulk',n::text,'draft',sha256('draft'::bytea),1,now()-n*interval '1 second'
      from generate_series(1,10129) as s(n)`);
    await actor('service_role');
    const fresh=randomUUID();
    await q.enqueue(fresh);
    assert.equal((await q.claim(randomUUID())).id,fresh);
    await actor('pilot_owner');
    assert.equal((await query("select count(*)::integer as n from r24_draft_jobs.jobs where team='bulk'"))[0].n,10001);
    await actor('service_role');
    // A scheduled worker sends a single claim and exits. Its bounded sweep
    // removes the 10,000 oldest rows without starving a newer queue entry.
    assert.equal(await q.claim(randomUUID()),null);
    await actor('pilot_owner');
    assert.deepEqual(await query("select owner_id from r24_draft_jobs.jobs where team='bulk'"),[{owner_id:'1'}]);
    await actor('service_role');
    assert.equal(await q.cleanup(),1);
  });

  await t.test('invalid arguments, direct SQL, anonymous requests and mismatched signed roles cannot read jobs', async () => {
    const id=randomUUID(), lease=randomUUID();
    for (const args of [[id,'',1], [id,prompt,0], [id,prompt,16], [id,'中'.repeat(43700)],
      [id,prompt,1,-1], [id,prompt,1,10001], [id,prompt,1,null,'operator space']]) {
      await assert.rejects(q.enqueue(...args),{code:'22023'});
    }
    const denied={code:'42501'};
    await assert.rejects(query('select * from r24_draft_jobs.jobs'),denied);
    await assert.rejects(query('update r24_draft_jobs.jobs set prompt=null'),denied);
    await assert.rejects(query('select r24_draft_jobs.sweep(null,null,null,1)'),denied);
    for (const role of ['anon','authenticated','service_role']) {
      await actor(role,role==='service_role' ? 'authenticated' : 'service_role');
      for (const call of [() => q.enqueue(id),() => q.read(id),() => q.claim(lease),
        () => q.finish(id,lease),() => q.fail(id,lease),() => q.cleanup()]) await assert.rejects(call(),denied);
    }
    // Check each SECURITY DEFINER guard independently from its outer EXECUTE ACL.
    await actor('pilot_owner');
    await db.exec('grant execute on all functions in schema public to authenticated');
    await actor('authenticated','service_role');
    for (const call of [() => q.enqueue(id),() => q.read(id),() => q.claim(lease),
      () => q.finish(id,lease),() => q.fail(id,lease),() => q.cleanup()]) await assert.rejects(call(),denied);
  });
});

// R24_DRAFT_TEST_PG_BIN points to the directory containing initdb and pg_ctl.
// Always creates its own empty cluster on a private Unix socket.
test('independent PostgreSQL sessions contend for enqueue, wake, claim and save', {
  skip: !process.env.R24_DRAFT_TEST_PG_BIN && 'set R24_DRAFT_TEST_PG_BIN to run the multi-session test',
}, async () => {
  const bin=process.env.R24_DRAFT_TEST_PG_BIN, run=promisify(execFile);
  const dir=await mkdtemp(join(tmpdir(),'r24-draft-pg-'));
  const data=join(dir,'data'), clients=[];
  let started=false;
  try {
    await run(join(bin,'initdb'),['-D',data,'-A','trust','--no-locale','-E','UTF8','-U','test_admin']);
    await run(join(bin,'pg_ctl'),['-D',data,'-l',join(dir,'server.log'),'-o',
      "-k " + dir + " -c listen_addresses='' -p 5432",'-w','start']);
    started=true;
    for (let i=0; i<3; i++) {
      const client=new pg.Client({host:dir,port:5432,database:'postgres',user:'test_admin',password:''});
      await client.connect();
      clients.push(client);
      await client.query("set statement_timeout = '5s'");
    }
    const [admin,a,b]=clients, qa=queue(a.query.bind(a)), qb=queue(b.query.bind(b));
    await admin.query(roles);
    await admin.query(await migration('schema-ai-drafts.sql'));
    await admin.query(install);
    for (const c of [a,b]) await c.query('set role service_role');
    const id=randomUUID();
    const submitted=await Promise.all([qa.enqueue(id,prompt,1,1),qb.enqueue(id,prompt,1,1)]);
    assert.deepEqual(submitted.map(row => row.created).sort(),[false,true]);
    assert.equal((await admin.query('select reserved_calls from public.tcl_r24_sync_v1_ai_draft_quota')).rows[0].reserved_calls,1);
    await admin.query("update r24_draft_jobs.jobs set last_wake_at=now()-interval '3 minutes' where id=$1",[id]);
    const polls=await Promise.all([qa.read(id),qb.read(id)]);
    assert.equal(polls.filter(row => row.wake).length,1);
    const other=randomUUID(), lease=randomUUID(), otherLease=randomUUID();
    await qb.enqueue(other);
    await a.query('begin');
    assert.equal((await qa.claim(lease)).id,id);
    // a still holds the first row lock, so b must skip it and return the second row.
    assert.equal((await qb.claim(otherLease)).id,other);
    await a.query('commit');
    assert.equal(await qb.claim(lease),null);
    assert.deepEqual(await Promise.all([qa.finish(id,lease),qb.finish(id,lease)]),[true,true]);
    assert.equal(await qa.claim(randomUUID()),null);
    // A save that began before the deadline may commit after it. A poll must
    // wait for that row before it can declare the job terminal.
    await admin.query("update r24_draft_jobs.jobs set deadline=clock_timestamp()+interval '400 milliseconds' where id=$1",[other]);
    await a.query('begin');
    assert.equal(await qa.finish(other,otherLease),true);
    await admin.query('select pg_sleep(0.45)');
    const reading=qb.read(other);
    await admin.query('select pg_sleep(0.05)');
    await a.query('commit');
    assert.equal((await reading).state,'completed');
  } finally {
    await Promise.allSettled(clients.map(client => client.end()));
    if (started) await run(join(bin,'pg_ctl'),['-D',data,'-m','immediate','-w','stop']);
    await rm(dir,{recursive:true,force:true});
  }
});
