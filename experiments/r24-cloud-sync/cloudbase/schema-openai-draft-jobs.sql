-- Dedicated, temporary operator draft queue for shared PostgreSQL/PostgREST.
-- Run once as the pilot owner. Name collisions abort the entire installation.
do $install$
begin
create schema r24_draft_jobs;
revoke all on schema r24_draft_jobs from public, anon, authenticated, service_role;

create table r24_draft_jobs.jobs (
  id uuid primary key,
  team text collate "C" not null,
  owner_id text collate "C" not null,
  requested_count integer not null check (requested_count between 1 and 15),
  prompt_hash bytea not null,
  prompt text,
  queued_at timestamptz not null default statement_timestamp(),
  last_wake_at timestamptz not null default statement_timestamp(),
  deadline timestamptz not null default (statement_timestamp() + interval '15 minutes'),
  purge_at timestamptz not null default (statement_timestamp() + interval '24 hours'),
  state text not null default 'queued' check (state in ('queued','running','completed','failed')),
  lease uuid unique,
  questions jsonb,
  model text,
  usage jsonb,
  code text,
  check ((state = 'queued') = (prompt is not null)),
  check (state not in ('running','completed') or lease is not null),
  check ((state = 'completed') = (questions is not null and model is not null)),
  check ((state = 'failed') = (code is not null))
);
create index on r24_draft_jobs.jobs(queued_at,id) where state = 'queued';
create index on r24_draft_jobs.jobs(deadline) where state in ('queued','running');
create index on r24_draft_jobs.jobs(purge_at);
alter table r24_draft_jobs.jobs enable row level security;

create function r24_draft_jobs.require_service() returns void
language plpgsql stable security invoker set search_path = pg_catalog, pg_temp as $$
declare
  caller text := coalesce(nullif(current_setting('role', true), 'none'), session_user::text);
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if caller is distinct from 'service_role'
     or (claims is not null and claims->>'role' is distinct from 'service_role') then
    raise exception using errcode='42501', message='draft service identity required';
  end if;
end
$$;

-- Called by the scheduled worker even when there is nothing to claim. A scoped
-- poll also expires its own job. Locked rows can be serviced by the next pass.
create function r24_draft_jobs.sweep(p_id uuid, p_team text, p_owner text, p_limit integer) returns integer
language sql security invoker set search_path = pg_catalog, pg_temp as $$
  with global_due as (
    select j.id from r24_draft_jobs.jobs j where p_id is null
      and (j.purge_at <= statement_timestamp()
        or (j.state in ('queued','running') and j.deadline <= statement_timestamp()))
    order by j.purge_at, j.id limit p_limit for update skip locked
  ), scoped_due as (
    -- An owner poll must await an in-flight save before declaring a timeout.
    select j.id from r24_draft_jobs.jobs j where j.id=p_id and j.team=p_team and j.owner_id=p_owner
      and (j.purge_at <= statement_timestamp()
        or (j.state in ('queued','running') and j.deadline <= statement_timestamp()))
    for update
  ), due as materialized (
    select id from global_due union all select id from scoped_due
  ), purged as (
    delete from r24_draft_jobs.jobs j using due
      where j.id = due.id and j.purge_at <= statement_timestamp() returning j.id
  ), expired as (
    update r24_draft_jobs.jobs j
      set state='failed', prompt=null, code=case when j.state = 'queued'
        then 'AI_DRAFT_QUEUE_TIMEOUT' else 'AI_DRAFT_RUN_TIMEOUT' end
      from due where j.id = due.id and j.purge_at > statement_timestamp() returning j.id
  )
  select ((select count(*) from purged) + (select count(*) from expired))::integer;
$$;

create function public.tcl_r24_sync_v1_draft_enqueue(
  p_id uuid, p_team text, p_owner text, p_prompt text, p_count integer, p_daily_limit integer default null
) returns table(value jsonb)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  digest bytea;
  job_state text;
  created boolean;
begin
  perform r24_draft_jobs.require_service();
  if (p_id is not null and p_team collate "C" ~ '^[A-Za-z0-9_-]{1,128}$'
      and p_owner collate "C" ~ '^[A-Za-z0-9_-]{1,128}$'
      and octet_length(p_prompt) between 1 and 131072 and btrim(p_prompt) <> ''
      and p_count between 1 and 15 and coalesce(p_daily_limit,0) between 0 and 10000) is not true then
    raise exception using errcode='22023', message='AI_DRAFT_INPUT_INVALID';
  end if;
  digest := sha256(convert_to(p_prompt,'UTF8'));
  insert into r24_draft_jobs.jobs(id,team,owner_id,prompt,prompt_hash,requested_count)
    values (p_id,p_team,p_owner,p_prompt,digest,p_count)
    on conflict (id) do nothing returning state into job_state;
  created := found;
  if created then
    -- The existing Shanghai quota upsert and the new job commit together.
    if coalesce(p_daily_limit,0) > 0 then
      if not public.tcl_r24_sync_v1_reserve_ai_draft(p_daily_limit) then
        raise exception using errcode='P0001', message='AI_DRAFT_LIMIT';
      end if;
    end if;
  else
    perform r24_draft_jobs.sweep(p_id,p_team,p_owner,1);
    select j.state into job_state from r24_draft_jobs.jobs j
      where j.id=p_id and j.team=p_team and j.owner_id=p_owner and j.requested_count=p_count
        and j.prompt_hash=digest and j.purge_at > statement_timestamp();
    if not found then
      raise exception using errcode='23505', message='AI_DRAFT_REQUEST_CONFLICT';
    end if;
  end if;
  return query select jsonb_build_object('id',p_id,'state',job_state,'created',created);
end
$$;

create function public.tcl_r24_sync_v1_draft_read(p_id uuid, p_team text, p_owner text)
returns table(value jsonb)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  job r24_draft_jobs.jobs%rowtype;
  result jsonb;
begin
  perform r24_draft_jobs.require_service();
  if p_id is not null then
    perform r24_draft_jobs.sweep(p_id,p_team,p_owner,1);
    select j.* into job from r24_draft_jobs.jobs j
      where j.id=p_id and j.team=p_team and j.owner_id=p_owner and j.purge_at > statement_timestamp();
    if found then
      result := jsonb_build_object('id',job.id,'state',job.state);
      if job.state='queued' and job.last_wake_at <= clock_timestamp()-interval '2 minutes' then
        -- Only one concurrent owner poll can reserve the next notification.
        update r24_draft_jobs.jobs j set last_wake_at=clock_timestamp()
          where j.id=p_id and j.team=p_team and j.owner_id=p_owner and j.state='queued'
            and j.deadline>clock_timestamp() and j.purge_at>clock_timestamp()
            and j.last_wake_at <= clock_timestamp()-interval '2 minutes';
        if found then result := result || jsonb_build_object('wake',true); end if;
      elsif job.state='completed' then
        result := result || jsonb_build_object('count',job.requested_count,'questions',job.questions,
          'model',job.model,'usage',job.usage);
      elsif job.state='failed' then
        result := result || jsonb_build_object('code',job.code);
      end if;
    end if;
  end if;
  return query select result;
end
$$;

create function public.tcl_r24_sync_v1_draft_cleanup() returns table(value integer)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform r24_draft_jobs.require_service();
  return query select r24_draft_jobs.sweep(null,null,null,10000);
end
$$;

create function public.tcl_r24_sync_v1_draft_claim(p_lease uuid) returns table(value jsonb)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  job r24_draft_jobs.jobs%rowtype;
begin
  perform r24_draft_jobs.require_service();
  if p_lease is null or exists(select 1 from r24_draft_jobs.jobs where lease=p_lease) then
    return query select null::jsonb;
    return;
  end if;
  select j.* into job from r24_draft_jobs.jobs j
    where j.state='queued' and j.deadline > clock_timestamp() and j.purge_at > clock_timestamp()
    order by j.queued_at, j.id limit 1 for update skip locked;
  if not found then
    -- The scheduled worker makes exactly one claim on an empty queue.
    perform r24_draft_jobs.sweep(null,null,null,10000);
    return query select null::jsonb;
    return;
  end if;
  perform r24_draft_jobs.sweep(null,null,null,128);
  -- Reserve the only potentially billable attempt before replying and remove
  -- the source text immediately. A lost response can never requeue this job.
  begin
    update r24_draft_jobs.jobs set state='running', lease=p_lease, prompt=null,
      deadline=clock_timestamp()+interval '10 minutes' where id=job.id;
  exception when unique_violation then
    -- Two racing requests submitted the same lease for different jobs.
    return query select null::jsonb;
    return;
  end;
  return query select jsonb_build_object('id',job.id,'prompt',job.prompt,'count',job.requested_count);
end
$$;

create function r24_draft_jobs.valid_result(p_questions jsonb, p_usage jsonb) returns boolean
language plpgsql immutable security invoker set search_path = pg_catalog, pg_temp as $$
declare
  q jsonb;
begin
  if jsonb_typeof(p_questions) is distinct from 'array' or octet_length(p_questions::text)>393216 then
    return false;
  end if;
  if jsonb_array_length(p_questions) not between 1 and 15 then return false; end if;
  for q in select value from jsonb_array_elements(p_questions) loop
    if jsonb_typeof(q) is distinct from 'object' then return false; end if;
    if (q - array['question','answer','keyPoints'] <> '{}'::jsonb
       or jsonb_typeof(q->'question') is distinct from 'string'
       or jsonb_typeof(q->'answer') is distinct from 'string'
       or jsonb_typeof(q->'keyPoints') is distinct from 'array'
       or char_length(btrim(q->>'question')) not between 2 and 500
       or char_length(btrim(q->>'answer')) not between 2 and 3000) then return false; end if;
    if jsonb_array_length(q->'keyPoints') not between 1 and 5 or exists(
      select 1 from jsonb_array_elements(q->'keyPoints') as point(item)
      where jsonb_typeof(item) <> 'string' or char_length(btrim(item #>> '{}')) not between 1 and 200
    ) then return false; end if;
  end loop;
  if jsonb_typeof(p_usage) is distinct from 'object'
     or not p_usage ?& array['prompt_tokens','completion_tokens','total_tokens'] then return false; end if;
  return not exists (
    select 1 from jsonb_each(p_usage)
    where key not in ('prompt_tokens','completion_tokens','total_tokens')
      or jsonb_typeof(value) <> 'number' or value::text !~ '^[0-9]{1,16}$'
      or value > '9007199254740991'::jsonb
  );
end
$$;

create function public.tcl_r24_sync_v1_draft_finish(
  p_id uuid, p_lease uuid, p_questions jsonb, p_model text, p_usage jsonb
) returns table(value boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  saved boolean := false;
begin
  perform r24_draft_jobs.require_service();
  p_usage := nullif(p_usage,'null'::jsonb);
  if p_model = 'gpt-6.1-terra' and r24_draft_jobs.valid_result(p_questions,p_usage) then
    update r24_draft_jobs.jobs j set state='completed', questions=p_questions, model=p_model, usage=p_usage
      where j.id=p_id and j.lease=p_lease and j.state='running' and j.deadline>clock_timestamp()
        and j.purge_at>clock_timestamp() and jsonb_array_length(p_questions)<=j.requested_count;
    saved := found;
    if not saved then
      select exists(select 1 from r24_draft_jobs.jobs j where j.id=p_id and j.lease=p_lease
        and j.state='completed' and j.purge_at>clock_timestamp() and j.questions=p_questions
        and j.model=p_model and j.usage is not distinct from p_usage) into saved;
    end if;
  end if;
  return query select saved;
end
$$;

create function public.tcl_r24_sync_v1_draft_fail(p_id uuid, p_lease uuid, p_code text)
returns table(value boolean)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  saved boolean := false;
begin
  perform r24_draft_jobs.require_service();
  if p_code in ('DRAFT_MODEL_ERROR','INVALID_AI_JSON') then
    update r24_draft_jobs.jobs j set state='failed', code=p_code
      where j.id=p_id and j.lease=p_lease and j.state='running' and j.deadline>clock_timestamp()
        and j.purge_at>clock_timestamp();
    saved := found;
    if not saved then
      select exists(select 1 from r24_draft_jobs.jobs j where j.id=p_id and j.lease=p_lease
        and j.state='failed' and j.code=p_code and j.purge_at>clock_timestamp()) into saved;
    end if;
  end if;
  return query select saved;
end
$$;

revoke all on all tables in schema r24_draft_jobs from public, anon, authenticated, service_role;
revoke all on all functions in schema r24_draft_jobs from public, anon, authenticated, service_role;
revoke all on function
  public.tcl_r24_sync_v1_draft_enqueue(uuid,text,text,text,integer,integer),
  public.tcl_r24_sync_v1_draft_read(uuid,text,text),
  public.tcl_r24_sync_v1_draft_cleanup(),
  public.tcl_r24_sync_v1_draft_claim(uuid),
  public.tcl_r24_sync_v1_draft_finish(uuid,uuid,jsonb,text,jsonb),
  public.tcl_r24_sync_v1_draft_fail(uuid,uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function
  public.tcl_r24_sync_v1_draft_enqueue(uuid,text,text,text,integer,integer),
  public.tcl_r24_sync_v1_draft_read(uuid,text,text),
  public.tcl_r24_sync_v1_draft_cleanup(),
  public.tcl_r24_sync_v1_draft_claim(uuid),
  public.tcl_r24_sync_v1_draft_finish(uuid,uuid,jsonb,text,jsonb),
  public.tcl_r24_sync_v1_draft_fail(uuid,uuid,text)
  to service_role;
end
$install$;
