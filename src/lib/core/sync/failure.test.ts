import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { JobType, QueueKey, SyncTask } from '../types';

vi.mock('$env/static/public', () => ({ PUBLIC_API_BASE_URL: '' }));
vi.mock('../db', () => ({ getStore: async () => ({}) }));

const { classifyFailure } = await import('./failure');

const task = (jobType: JobType, queueKey: QueueKey = 'sync') => ({ jobType, queueKey }) as SyncTask;
const coded = (status: number, code: string | null) => new ApiError(status, code, 'no', null);

describe('classifyFailure', () => {
	it('retries anything without an error code: network, 5xx, a bare 4xx', () => {
		expect(classifyFailure(new TypeError('Failed to fetch'), task('move'))).toBe('retry');
		expect(classifyFailure(coded(500, 'internal'), task('move'))).toBe('retry');
		expect(classifyFailure(coded(400, null), task('move'))).toBe('retry');
	});

	it('holds every account queue when the answer is about the plan', () => {
		expect(classifyFailure(coded(400, 'not_subscribed'), task('update'))).toBe('account');
		expect(classifyFailure(coded(403, 'tier_required'), task('upload_file', 'file'))).toBe(
			'account'
		);
	});

	it('parks a leaf task alone, and holds the queue behind a structural one', () => {
		expect(classifyFailure(coded(404, 'item_not_found'), task('update'))).toBe('task');
		expect(classifyFailure(coded(404, 'item_not_found'), task('move'))).toBe('queue');
		expect(classifyFailure(coded(409, 'conflict'), task('upload_metadata'))).toBe('queue');
	});

	it('leaves Hardcover and media-server work to their own handling', () => {
		expect(classifyFailure(coded(400, 'bad'), task('external_update', 'servers'))).toBe('retry');
	});
});
