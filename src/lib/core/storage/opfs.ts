/**
 * Origin Private File System implementation of FileStore. Files live under
 * `processed/<relativePath>` in the browser's per-site storage; nothing here
 * is visible to the user's file manager.
 */
import { CRITICAL_FREE_BYTES, type FileStore } from './files';
import { withMediaType } from '../paths';

export function opfsSupported(): boolean {
	return typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
}

async function root(): Promise<FileSystemDirectoryHandle> {
	const r = await navigator.storage.getDirectory();
	return r.getDirectoryHandle('processed', { create: true });
}

async function dirFor(
	relativePath: string,
	create: boolean
): Promise<[FileSystemDirectoryHandle, string]> {
	const parts = relativePath.split('/');
	const name = parts.pop()!;
	let dir = await root();
	for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
	return [dir, name];
}

/** FileSystemFileHandle.move: in Chrome, Firefox and Safari's private file system, not yet in TypeScript's DOM types. */
type MovableHandle = FileSystemFileHandle & {
	move?: (dir: FileSystemDirectoryHandle, name: string) => Promise<void>;
};

async function readFile(relativePath: string): Promise<File | null> {
	try {
		const [dir, name] = await dirFor(relativePath, false);
		const fh = await dir.getFileHandle(name);
		return await fh.getFile();
	} catch {
		return null;
	}
}

async function writeFile(relativePath: string, blob: Blob): Promise<void> {
	await writeStream(relativePath, blob.stream());
}

async function writeStream(
	relativePath: string,
	stream: ReadableStream<Uint8Array>
): Promise<number> {
	const [dir, name] = await dirFor(relativePath, true);
	const fh = await dir.getFileHandle(name, { create: true });
	const writable = await fh.createWritable();
	let bytes = 0;
	const count = new TransformStream<Uint8Array, Uint8Array>({
		transform(chunk, controller) {
			bytes += chunk.byteLength;
			controller.enqueue(chunk);
		}
	});
	// pipeTo closes the file on success and aborts it (nothing kept) on failure.
	await stream.pipeThrough(count).pipeTo(writable);
	return bytes;
}

async function deleteFile(relativePath: string): Promise<void> {
	try {
		const [dir, name] = await dirFor(relativePath, false);
		await dir.removeEntry(name);
	} catch {
		/* already gone */
	}
}

export function createOpfsFiles(): FileStore {
	return {
		write: writeFile,
		writeStream,
		read: readFile,
		// A File from the origin private file system is read from disk as it is sliced.
		open: async (p) => {
			const f = await readFile(p);
			return f ? { size: f.size, slice: async (a, b) => f.slice(a, b), blob: f } : null;
		},
		exists: async (p) => (await readFile(p)) !== null,
		delete: deleteFile,
		deleteTree: async (p) => {
			try {
				const [dir, name] = await dirFor(p, false);
				await dir.removeEntry(name, { recursive: true });
			} catch {
				/* already gone */
			}
		},
		move: async (from, to) => {
			// A real move where the browser has one: copying a multi-GB download
			// needs twice its size free until the copy ends.
			try {
				const [fromDir, fromName] = await dirFor(from, false);
				const fh = (await fromDir.getFileHandle(fromName)) as MovableHandle;
				if (typeof fh.move === 'function') {
					const [toDir, toName] = await dirFor(to, true);
					await deleteFile(to);
					await fh.move(toDir, toName);
					return;
				}
			} catch {
				/* fall back to copying */
			}
			const f = await readFile(from);
			if (!f) return;
			await writeFile(to, f);
			await deleteFile(from);
		},
		playbackUrl: async (p, name) => {
			const f = await readFile(p);
			if (!f) return null;
			return URL.createObjectURL(name ? withMediaType(f, name) : f);
		},
		releaseUrl: (url) => {
			if (url.startsWith('blob:')) URL.revokeObjectURL(url);
		},
		estimate: async () => {
			const e = await navigator.storage.estimate();
			return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
		},
		requestPersistence: async () => {
			try {
				if (await navigator.storage.persisted()) return true;
				return await navigator.storage.persist();
			} catch {
				return false;
			}
		},
		storageCritical: async () => {
			try {
				const e = await navigator.storage.estimate();
				const quota = e.quota ?? 0;
				return quota > 0 && quota - (e.usage ?? 0) < CRITICAL_FREE_BYTES;
			} catch {
				return false;
			}
		}
	};
}
