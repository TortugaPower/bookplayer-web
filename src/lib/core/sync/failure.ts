/**
 * How a failed task is handled, mirroring iOS (SyncFailurePolicy): only an
 * answer with an error code parks, since it can never succeed as sent.
 * Anything else (network, 5xx, an answer with no code) keeps retrying, so a
 * new kind of failure never strands tasks.
 */
import { ApiError } from '../api/client';
import type { JobType, SyncTask } from '../types';
import { ACCOUNTLESS_QUEUES, type FailureAction } from './outbox';

/** The server's answers about the account rather than the task. */
export const ACCOUNT_CODES = new Set(['not_subscribed', 'tier_required']);

/**
 * Jobs nothing later depends on park alone; every other account job changes
 * what exists, where or under which uuid, so its queue waits behind it (iOS
 * SyncFailurePolicy.scope).
 */
const PARKS_ALONE = new Set<JobType>([
	'update',
	'upload_artwork',
	'upload_file',
	'fetch_contents',
	'sync_identifiers',
	'fetch_preferences',
	'upload_preference',
	'sync_integration'
]);

export function classifyFailure(err: unknown, task: SyncTask): FailureAction {
	if (ACCOUNTLESS_QUEUES.includes(task.queueKey)) return 'retry';
	if (!(err instanceof ApiError) || !err.code || err.status < 400 || err.status >= 500)
		return 'retry';
	if (ACCOUNT_CODES.has(err.code)) return 'account';
	return PARKS_ALONE.has(task.jobType) ? 'task' : 'queue';
}
