/**
 * Metadata of a file in hand or a stored file, read in the metadata worker so a
 * long parse doesn't hold up the page (and the player with it). Where a worker
 * can't start (tests, or one that fails to load), it is read here instead.
 */
import type { StoredFile } from '../storage/files';
import { parseLocal, parseStored, type ParsedMetadata } from './local-metadata';

type Outgoing =
	| { type: 'range'; id: number; key: number; start: number; end: number }
	| { type: 'done'; id: number; meta: ParsedMetadata }
	| { type: 'failed'; id: number; message: string };

interface Job {
	source: Blob | StoredFile;
	resolve: (meta: ParsedMetadata) => void;
	reject: (err: Error) => void;
}

let worker: Promise<Worker | null> | null = null;
const jobs = new Map<number, Job>();
let nextId = 0;

function inPage(source: Blob | StoredFile): Promise<ParsedMetadata> {
	return source instanceof Blob ? parseLocal(source) : parseStored(source);
}

/** How the worker is made; tests put a fake in its place. */
let createWorker = async (): Promise<Worker> => {
	const { default: MetadataWorker } = await import('./metadata.worker?worker');
	return new MetadataWorker();
};

/** Set by tests, where there is no real Worker: start one from their factory anyway. */
let fakeWorkers = false;

/** For tests: use `factory` for the next worker, or none (null). */
export function useWorkerForTests(factory: (() => Worker) | null): void {
	fakeWorkers = true;
	createWorker = async () => {
		if (!factory) throw new Error('No worker');
		return factory();
	};
	worker = null;
}

function start(): Promise<Worker | null> {
	if (worker) return worker;
	worker = (async () => {
		if (typeof Worker === 'undefined' && !fakeWorkers) return null;
		try {
			const w = await createWorker();
			w.addEventListener('message', (e: MessageEvent<Outgoing>) => void onMessage(w, e.data));
			// The worker itself failed: what it held is read here, and it is stopped,
			// so nothing it still runs waits on the page.
			w.addEventListener('error', () => {
				worker = Promise.resolve(null);
				w.terminate();
				for (const [id, job] of jobs) {
					jobs.delete(id);
					inPage(job.source).then(job.resolve, job.reject);
				}
			});
			return w;
		} catch (err) {
			console.warn('Metadata worker unavailable', err);
			return null;
		}
	})();
	return worker;
}

async function onMessage(w: Worker, msg: Outgoing): Promise<void> {
	const job = jobs.get(msg.id);
	if (!job) {
		// A job that moved to the page: the worker's read fails instead of hanging.
		if (msg.type === 'range') w.postMessage({ type: 'range', key: msg.key, data: null });
		return;
	}
	if (msg.type === 'range') {
		let data: ArrayBuffer | null = null;
		try {
			const blob = await (job.source as StoredFile).slice(msg.start, msg.end);
			data = await blob.arrayBuffer();
		} catch (err) {
			console.warn('Range read for the metadata worker failed', err);
		}
		w.postMessage({ type: 'range', key: msg.key, data }, data ? [data] : []);
		return;
	}
	jobs.delete(msg.id);
	if (msg.type === 'done') job.resolve(msg.meta);
	else job.reject(new Error(msg.message));
}

/** A file's duration, artwork and chapters, read off the page's thread where possible. */
export async function parseOffThread(source: Blob | StoredFile): Promise<ParsedMetadata> {
	const w = await start();
	if (!w) return inPage(source);
	return new Promise((resolve, reject) => {
		const id = nextId++;
		jobs.set(id, { source, resolve, reject });
		// A browser's stored file has a Blob the worker can read itself.
		const blob = source instanceof Blob ? source : source.blob;
		w.postMessage(blob ? { type: 'parse', id, blob } : { type: 'parse', id, size: source.size });
	});
}
