function queueError(code) {
  return Object.assign(new Error(code), {code});
}

const states = new Set(['queued', 'running', 'completed', 'failed']);

export function createRepositoryDraftQueue({postgres, prefix = 'tcl_r24_sync_v1', notify, dailyLimit = null}) {
  async function wake() {
    try { await notify?.(); } catch { /* The durable job remains available for a later wake. */ }
  }

  async function call(operation, args) {
    let reply;
    try {
      reply = await postgres.rpc(prefix + '_draft_' + operation, args);
      if (reply?.error) throw reply.error;
    } catch (error) {
      if (error?.code === 'P0001' && error.message === 'AI_DRAFT_LIMIT') throw queueError('AI_DRAFT_LIMIT');
      if (error?.code === '23505' && error.message === 'AI_DRAFT_REQUEST_CONFLICT') throw queueError('AI_DRAFT_REQUEST_CONFLICT');
      throw queueError('AI_DRAFT_QUEUE_UNAVAILABLE');
    }
    if (!Array.isArray(reply?.data) || reply.data.length !== 1 || !Object.hasOwn(reply.data[0] ?? {}, 'value')) {
      throw queueError('AI_DRAFT_QUEUE_UNAVAILABLE');
    }
    return reply.data[0].value;
  }

  return {
    async enqueue({id, actor, prompt, count}) {
      const value = await call('enqueue', {
        p_id: id, p_team: actor.teamId, p_owner: actor.id, p_prompt: prompt, p_count: count, p_daily_limit: dailyLimit,
      });
      if (value?.id !== id || !states.has(value.state) || typeof value.created !== 'boolean') {
        throw queueError('AI_DRAFT_QUEUE_UNAVAILABLE');
      }
      if (value.created) await wake();
      return {id, state: value.state};
    },
    async read({id, actor}) {
      const value = await call('read', {p_id: id, p_team: actor.teamId, p_owner: actor.id});
      if (value === null) return null;
      if (value?.id !== id || !states.has(value.state)) throw queueError('AI_DRAFT_QUEUE_UNAVAILABLE');
      if (value.state === 'queued' && value.wake === true) await wake();
      return value;
    },
  };
}
