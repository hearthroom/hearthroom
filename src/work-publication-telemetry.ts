import { emit } from './analytics';
import { bumpOp, type WorkPublicationStage } from './ops-metrics';
import { HttpError, type Env } from './types';
import { d1ReadFailure } from './work-read-failures';

function failureOutcome(stage: WorkPublicationStage, error: unknown) {
  if (error instanceof HttpError) {
    if (error.status === 409) return 'conflict';
    return error.status < 500 ? 'denied' : 'unavailable';
  }
  if (stage === 'provider_receipt' || stage === 'provider_commit' || stage === 'provider_state') {
    return error instanceof Error && error.name === 'TimeoutError' ? 'provider_timeout' : 'unavailable';
  }
  return d1ReadFailure(error, true);
}

export async function recordPublicationFailure(env: Env, stage: WorkPublicationStage, error: unknown): Promise<void> {
  const outcome = failureOutcome(stage, error);
  console.warn('Work publication failed', stage, outcome);
  emit(env, undefined, { event: 'work_publication_failure', client: 'server', detail: stage, outcome });
  await bumpOp(env.DB, 'work_publication_failure', stage, outcome);
}

export async function publicationStep<T>(env: Env, stage: WorkPublicationStage, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    await recordPublicationFailure(env, stage, error);
    throw error;
  }
}
