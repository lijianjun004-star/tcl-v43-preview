import {createHash, timingSafeEqual} from 'node:crypto';
import {createRepositoryNotifier} from './repository-notifier.mjs';

const target = {
  R24_REPO_WAKE_ENABLED: 'true',
  R24_REPO_WAKE_REPOSITORY: 'lijianjun004-star/tcl-r24-score-archive',
  R24_REPO_WAKE_REPOSITORY_ID: '1474053872',
  R24_REPO_WAKE_APP_ID: '5966109',
  R24_REPO_WAKE_INSTALLATION_ID: '186820782',
  R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_NAME: 'r24-shanghai-github-wake',
  R24_REPO_WAKE_APP_PRIVATE_KEY_SECRET_VERSION: 'v1',
};

export async function handleWake(event, {env = process.env, fetchImpl = fetch} = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).length !== 2 ||
      !Object.hasOwn(event, 'signal') || !Object.hasOwn(event, 'proof') ||
      !['connection_check', 'submission_saved', 'draft_requested'].includes(event.signal)) return {ok: false};

  const expected = env.R24_WAKE_CALL_PROOF_SHA256;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected) ||
      typeof event.proof !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(event.proof)) return {ok: false};
  const digest = createHash('sha256').update(event.proof, 'utf8').digest();
  if (!timingSafeEqual(digest, Buffer.from(expected, 'hex'))) return {ok: false};
  if (event.signal === 'connection_check') return {ok: true, signal: 'connection_check'};

  if (!env.R24_REPO_WAKE_APP_PRIVATE_KEY && Object.entries(target).every(([key, value]) => env[key] === value)) {
    try {
      const notify = createRepositoryNotifier({env, fetchImpl, wakeSignal: event.signal, timeoutMs: 20000});
      if (await notify()) return {ok: true, signal: event.signal};
    } catch {
      // Suppress transport and credential errors before reporting retryable failure to SCF.
    }
  }
  throw new Error('Repository wake failed');
}
