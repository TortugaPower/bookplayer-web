/**
 * Desktop app only: pick audio files with the system's own open dialog and
 * import them from disk. The webview's file input on macOS left M4B files out
 * of its dialog; this one filters by extension, so every format we import is
 * listed. The picked files are copied natively into the store, never read
 * through the webview.
 */
import { uuid } from '../id';
import { AUDIO_EXTENSIONS } from '../paths';
import type { LibraryItem } from '../types';
import { getFiles } from '../storage/files';
import { importStored, type ImportProgress, type ImportResult, type Placement } from './import';

/** A file picked on disk: what the import dialog lists, and where to copy it from. */
export interface DiskFile {
	name: string;
	size: number;
	path: string;
}

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The files picked, or none when the dialog was cancelled. */
export async function pickDiskFiles(): Promise<DiskFile[]> {
	const { open } = await import('@tauri-apps/plugin-dialog');
	const picked = await open({
		multiple: true,
		directory: false,
		filters: [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS] }]
	});
	const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
	const fs = await import('@tauri-apps/plugin-fs');
	return Promise.all(
		paths.map(async (path) => ({ name: baseName(path), size: (await fs.stat(path)).size, path }))
	);
}

/** Copy the files into the store, then import them as stored files. */
export async function importDiskFiles(
	files: DiskFile[],
	currentFolder: LibraryItem | null,
	placement: Placement,
	onProgress?: (p: ImportProgress) => void
): Promise<ImportResult> {
	const { copyIntoStore } = await import('../storage/tauri-files');
	const store = await getFiles();
	const copied: { key: string; name: string }[] = [];
	try {
		for (const [i, f] of files.entries()) {
			onProgress?.({ total: files.length, done: i, current: f.name });
			const key = `incoming-${uuid()}`;
			await copyIntoStore(f.path, key);
			copied.push({ key, name: f.name });
		}
		return await importStored(copied, currentFolder, placement, onProgress);
	} finally {
		// Imported files were moved under their book; what's left (a duplicate, a
		// failure, or the rest after an error) is deleted.
		for (const c of copied) await store.delete(c.key);
	}
}
