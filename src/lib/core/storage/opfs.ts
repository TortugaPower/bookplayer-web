/**
 * Origin Private File System implementation of FileStore. Files live under
 * `processed/<relativePath>` in the browser's per-site storage; nothing here
 * is visible to the user's file manager.
 */
import { CRITICAL_FREE_BYTES, type FileStore } from './files';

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
	const [dir, name] = await dirFor(relativePath, true);
	const fh = await dir.getFileHandle(name, { create: true });
	const writable = await fh.createWritable();
	await blob.stream().pipeTo(writable);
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
		read: readFile,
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
			const f = await readFile(from);
			if (!f) return;
			await writeFile(to, f);
			await deleteFile(from);
		},
		playbackUrl: async (p) => {
			const f = await readFile(p);
			return f ? URL.createObjectURL(f) : null;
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
