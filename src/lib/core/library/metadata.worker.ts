/**
 * Reads a file's metadata off the page's thread (metadata-thread.ts talks to
 * it). The parser can be slow: an MP3 with no length in its tags is measured by
 * walking every frame, which is the whole file.
 *
 * A browser's stored file arrives as a Blob, which this worker reads itself.
 * The desktop's has no Blob, and a worker can't reach Tauri, so the worker asks
 * the page for each range it needs (`range`) and gets the bytes back.
 */
import { parseLocal, parseStored } from './local-metadata';

type Incoming =
	| { type: 'parse'; id: number; blob: Blob }
	| { type: 'parse'; id: number; size: number }
	| { type: 'range'; key: number; data: ArrayBuffer | null };

const ranges = new Map<number, (data: ArrayBuffer | null) => void>();
let nextKey = 0;

function readRange(id: number, start: number, end: number): Promise<Blob> {
	return new Promise((resolve, reject) => {
		const key = nextKey++;
		ranges.set(key, (data) =>
			data ? resolve(new Blob([data])) : reject(new Error('Range read failed'))
		);
		postMessage({ type: 'range', id, key, start, end });
	});
}

addEventListener('message', async (e: MessageEvent<Incoming>) => {
	const msg = e.data;
	if (msg.type === 'range') {
		ranges.get(msg.key)?.(msg.data);
		ranges.delete(msg.key);
		return;
	}
	try {
		const meta =
			'blob' in msg
				? await parseLocal(msg.blob)
				: await parseStored({
						size: msg.size,
						blob: null,
						slice: (start, end) => readRange(msg.id, start, end)
					});
		postMessage({ type: 'done', id: msg.id, meta });
	} catch (err) {
		postMessage({ type: 'failed', id: msg.id, message: String(err) });
	}
});
