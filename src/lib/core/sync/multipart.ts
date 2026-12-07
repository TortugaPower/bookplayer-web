/**
 * Multipart upload of a book's file to S3 through /v1/library/upload, as the
 * Android app does it (MultipartUploadProcessor). One run of the task:
 *
 * 1. Find the file by uuid; drop an empty one, park one over 10 GiB.
 * 2. Forget a held upload whose file size changed (no restart counted).
 * 3. No uploadId → `start` (`exists` = already backed up). Save the state
 *    before sending anything, so a reload resumes instead of restarting.
 * 4. Ask S3 which parts it holds, send the rest 4 at a time, fetching each
 *    part's URL just before it goes.
 * 5. `complete`; the server alone marks the book synced.
 *
 * Restarts (S3 lost or refused the upload) are budgeted at 3, counted across
 * retries and reloads; past that the task parks for a manual retry.
 */
import { ApiError } from '../api/client';
import { libraryApi } from '../api/library';
import { appFetch } from '../net';
import type { LibraryItem, SyncTask } from '../types';
import type { StoredFile } from '../storage/files';
import { ParkedError, saveTaskPayload } from './outbox';

const MiB = 1024 * 1024;
export const MAX_FILE_SIZE = 10 * 1024 * MiB;
export const REQUESTED_PART_SIZE = 64 * MiB;
export const WINDOW = 4;
export const RESTART_BUDGET = 3;
export const ATTEMPTS_PER_PART = 5;
/**
 * Part URLs asked for per request (the server takes up to 32). A few windows'
 * worth, so URLs aren't held long enough to expire before their part goes.
 */
export const URL_BATCH = 8;
/**
 * How long a prefetched URL is used before asking again. Timed on this
 * device's clock from when it was fetched, never against the server's expiry,
 * so a clock that's off can't make every URL look stale. A URL S3 refuses
 * (403) is fetched again anyway.
 */
const PREFETCH_FRESH_MS = 5 * 60_000;
export const PARTS_MISSING_ROUNDS = 5;

export interface UploadState {
	uploadId: string | null;
	partSize: number | null;
	fileSize: number | null;
	restartCount: number;
	/** 0..100, for the Tasks view. */
	progress?: number;
}

export function readState(payload: Record<string, unknown>): UploadState {
	return {
		uploadId: (payload.uploadId as string | null) ?? null,
		partSize: (payload.partSize as number | null) ?? null,
		fileSize: (payload.fileSize as number | null) ?? null,
		restartCount: Number(payload.restartCount ?? 0)
	};
}

/** Which bytes each part covers: every part `partSize` long except the last. */
export class Plan {
	readonly partCount: number;
	constructor(
		readonly fileSize: number,
		readonly partSize: number
	) {
		this.partCount = Math.max(1, Math.ceil(fileSize / partSize));
	}
	range(n: number): [number, number] {
		return [(n - 1) * this.partSize, Math.min(n * this.partSize, this.fileSize)];
	}
}

/** A coded failure: the code is shown in Tasks and decides retry, restart or park. */
class UploadError extends Error {
	constructor(
		readonly code: string,
		message = code
	) {
		super(message);
	}
}

type SendResult = { kind: 'sent' } | { kind: 'restart'; cause: string };

// Cancelled on sign-out or when the tier lapses; a cancelled part is simply
// missing from S3's list on the next run.
const inFlight = new Set<AbortController>();
export function cancelUploads(): void {
	for (const c of inFlight) c.abort();
	inFlight.clear();
}

async function putPart(url: string, body: Blob): Promise<number | null> {
	return cancellable(async (signal) => {
		// No extra headers: the signature covers `host` only.
		const res = await appFetch(url, { method: 'PUT', body, signal });
		return res.status;
	});
}

/** A part's send, which `cancelUploads` can stop; null when it failed or was stopped. */
async function cancellable(send: (signal: AbortSignal) => Promise<number | null>) {
	const controller = new AbortController();
	inFlight.add(controller);
	try {
		return await send(controller.signal);
	} catch {
		return null;
	} finally {
		inFlight.delete(controller);
	}
}

/**
 * Send every part S3 lacks, at most `WINDOW` at a time. 2xx done; 403 the URL
 * died, fetch a new one and resend; 404 S3 lost the upload, restart; anything
 * else counted and resent. Five refusals or five failures of one part end the
 * run with a retryable error (the next run resumes from S3's list).
 */
async function sendParts(
	uuid: string,
	uploadId: string,
	plan: Plan,
	file: StoredFile,
	onProgress: (bytes: number) => void
): Promise<SendResult> {
	const held = new Set(
		(await libraryApi.uploadedParts(uuid, uploadId))
			.map((p) => p.partNumber)
			.filter((n) => n >= 1 && n <= plan.partCount)
	);
	const pending: number[] = [];
	for (let n = 1; n <= plan.partCount; n++) if (!held.has(n)) pending.push(n);
	let doneBytes = [...held].reduce((sum, n) => sum + (plan.range(n)[1] - plan.range(n)[0]), 0);
	onProgress(doneBytes);

	let restart: string | null = null;
	let failure: UploadError | null = null;

	// Part URLs come in batches: the one needed now plus the next parts not yet
	// started. Each URL is used once; a refused (403) one is fetched again.
	const urls = new Map<number, { url: string; fetchedAt: number }>();
	const started = new Set<number>();
	let refill: Promise<void> | null = null;
	const take = (n: number, maxAge: number): string | null => {
		const hit = urls.get(n);
		urls.delete(n);
		return hit && Date.now() - hit.fetchedAt < maxAge ? hit.url : null;
	};
	const urlFor = async (n: number): Promise<string> => {
		// Prefetched by another part's request, or that request is under way.
		if (refill) await refill;
		const prefetched = take(n, PREFETCH_FRESH_MS);
		if (prefetched) return prefetched;
		const ask = [n, ...pending.filter((p) => p !== n && !started.has(p) && !urls.has(p))].slice(
			0,
			URL_BATCH
		);
		const request = libraryApi.partUrls({ uuid, uploadId, partNumbers: ask }).then((parts) => {
			const now = Date.now();
			for (const p of parts) if (p.url) urls.set(p.partNumber, { url: p.url, fetchedAt: now });
		});
		// Waiters only need it settled; the error reaches this part's own await.
		refill = request
			.catch(() => {})
			.finally(() => {
				if (refill === guarded) refill = null;
			});
		const guarded = refill;
		await request;
		// Fetched for this part just now: used as is.
		const own = take(n, Infinity);
		if (!own) throw new UploadError('no_part_url');
		return own;
	};

	const sendOne = async (n: number) => {
		started.add(n);
		const [from, to] = plan.range(n);
		let refusals = 0;
		let failures = 0;
		for (;;) {
			if (restart || failure) return;
			const url = await urlFor(n);
			const status = file.putRange
				? await cancellable((signal) => file.putRange!(url, from, to, signal))
				: await putPart(url, await file.slice(from, to));
			if (status !== null && status >= 200 && status < 300) {
				doneBytes += to - from;
				onProgress(doneBytes);
				return;
			}
			if (status === 404) {
				restart = 'NoSuchUpload';
				cancelUploads();
				return;
			}
			if (status === 403) refusals++;
			else failures++;
			if (refusals >= ATTEMPTS_PER_PART || failures >= ATTEMPTS_PER_PART) {
				failure = new UploadError(
					'part_failed',
					`Part ${n} failed ${ATTEMPTS_PER_PART} times (${status ?? 'no response'})`
				);
				return;
			}
		}
	};

	let next = 0;
	const worker = async () => {
		while (next < pending.length && !restart && !failure) await sendOne(pending[next++]);
	};
	await Promise.all(Array.from({ length: Math.min(WINDOW, pending.length) }, worker));
	if (restart) return { kind: 'restart', cause: restart };
	if (failure) throw failure;
	return { kind: 'sent' };
}

export interface UploadDeps {
	/** The book's file, found by uuid every run and read a part at a time. Null = no local file. */
	readFile: (item: LibraryItem) => Promise<StoredFile | null>;
	/** The server confirmed the file: mark the local row synced. */
	markSynced: (item: LibraryItem) => Promise<void>;
	/** `item_not_found`: register the book again (its answer queues a fresh upload). */
	reregister: (item: LibraryItem) => Promise<void>;
}

const reregistered = new Set<string>();

/** One run of an upload_file task. Returns when done; throws to retry or park. */
export async function runUpload(
	task: SyncTask,
	item: LibraryItem,
	deps: UploadDeps
): Promise<void> {
	const file = await deps.readFile(item);
	if (!file || file.size === 0) return;
	if (file.size > MAX_FILE_SIZE)
		throw new ParkedError('file_too_large: over 10 GiB, it stays on this device');

	let s = readState(task.payload);
	const save = async (next: UploadState) => {
		s = next;
		await saveTaskPayload(task.id, { ...next });
	};
	const restartWith = async (cause: string) => {
		if (s.restartCount < RESTART_BUDGET) {
			await save({ ...s, uploadId: null, restartCount: s.restartCount + 1, progress: 0 });
			return;
		}
		// Out of restarts: start clean on the manual retry.
		await save({ ...s, uploadId: null, restartCount: 0, progress: 0 });
		throw new ParkedError(
			`${cause}: the upload kept failing; it starts over on Retry or the next launch`
		);
	};

	if (s.uploadId && s.fileSize !== file.size) await save({ ...s, uploadId: null });

	let lastPct = -1;
	const onProgress = (bytes: number) => {
		const pct = Math.floor((bytes / file.size) * 100);
		if (pct === lastPct) return;
		lastPct = pct;
		void saveTaskPayload(task.id, { progress: pct });
	};

	let partsMissingRounds = 0;
	try {
		for (;;) {
			if (!s.uploadId) {
				const r = await libraryApi.uploadStart({
					uuid: item.uuid,
					fileSize: file.size,
					partSize: REQUESTED_PART_SIZE
				});
				if (r.status === 'exists') return deps.markSynced(item);
				// Saved before any part goes: a reload must resume, not start (which aborts).
				await save({ ...s, uploadId: r.uploadId, partSize: r.partSize, fileSize: file.size });
			}
			const plan = new Plan(s.fileSize!, s.partSize!);
			const sent = await sendParts(item.uuid, s.uploadId!, plan, file, onProgress);
			if (sent.kind === 'restart') {
				await restartWith(sent.cause);
				continue;
			}
			try {
				await libraryApi.uploadComplete({
					uuid: item.uuid,
					uploadId: s.uploadId!,
					partCount: plan.partCount,
					fileSize: file.size
				});
				await saveTaskPayload(task.id, { progress: 100 });
				return deps.markSynced(item);
			} catch (err) {
				const code = err instanceof ApiError ? err.code : null;
				// Gaps: sendParts re-reads S3 and resends them.
				if (code === 'parts_missing' && ++partsMissingRounds < PARTS_MISSING_ROUNDS) continue;
				if (code === 'parts_missing' || code === 'upload_not_found' || code === 'invalid_parts') {
					partsMissingRounds = 0;
					await restartWith(code);
					continue;
				}
				throw err;
			}
		}
	} catch (err) {
		if (err instanceof ApiError && err.code === 'item_not_found') {
			// Once per book per session; the registration's answer queues a fresh upload.
			if (!reregistered.has(item.uuid)) {
				reregistered.add(item.uuid);
				await deps.reregister(item);
			}
			return;
		}
		if (err instanceof ApiError && err.code === 'upload_not_found') {
			// Raised by GET/POST /parts: S3 lost the upload.
			await restartWith(err.code);
			throw new UploadError('upload_not_found', 'Upload restarted; retrying');
		}
		if (err instanceof ApiError && err.code === 'invalid_request')
			throw new ParkedError(`invalid_request: ${err.message}`);
		throw err;
	}
}
