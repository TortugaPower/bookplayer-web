/**
 * Desktop app only: pick audio files with the system's own open dialog and
 * import them from disk. The webview's file input on macOS left M4B files out
 * of its dialog; this one filters by extension, so every format we import is
 * listed. The picked files are copied natively into the store, never read
 * through the webview.
 */
import { uuid } from '../id';
import { AUDIO_EXTENSIONS, naturalCompare } from '../paths';
import type { LibraryItem } from '../types';
import { getFiles } from '../storage/files';
import { importStored, type ImportProgress, type ImportResult, type Placement } from './import';

/** A file picked on disk: what the import dialog lists, and where to copy it from. */
export interface DiskFile {
	name: string;
	size: number;
	path: string;
}

/** A disk path's file name. Not `paths.ts`'s helper: Windows paths use `\\`. */
const diskBaseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The files picked, or none when the dialog was cancelled. `filterName` labels the dialog's file filter. */
export async function pickDiskFiles(filterName: string): Promise<DiskFile[]> {
	const { open } = await import('@tauri-apps/plugin-dialog');
	const picked = await open({
		multiple: true,
		directory: false,
		filters: [{ name: filterName, extensions: [...AUDIO_EXTENSIONS] }]
	});
	const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
	const fs = await import('@tauri-apps/plugin-fs');
	return Promise.all(
		paths.map(async (path) => ({
			name: diskBaseName(path),
			size: (await fs.stat(path)).size,
			path
		}))
	);
}

/**
 * Copy the files into the store, then import them as stored files, in natural
 * order as the browser import does. A file that can't be copied is skipped.
 */
export async function importDiskFiles(
	files: DiskFile[],
	currentFolder: LibraryItem | null,
	placement: Placement,
	onProgress?: (p: ImportProgress) => void
): Promise<ImportResult> {
	const { copyIntoStore } = await import('../storage/tauri-files');
	const store = await getFiles();
	const sorted = [...files].sort((a, b) => naturalCompare(a.name, b.name));
	const keys: string[] = [];
	const copied: { key: string; name: string }[] = [];
	const skipped: string[] = [];
	try {
		for (const [i, f] of sorted.entries()) {
			onProgress?.({ total: sorted.length, done: i, current: f.name });
			const key = `incoming-${uuid()}`;
			// Kept before copying, so a copy that fails partway is deleted too.
			keys.push(key);
			try {
				await copyIntoStore(f.path, key);
				copied.push({ key, name: f.name });
			} catch (err) {
				console.warn('Could not copy', f.name, err);
				skipped.push(f.name);
			}
		}
		const result = await importStored(copied, currentFolder, placement, onProgress);
		result.skipped.push(...skipped);
		return result;
	} finally {
		// Imported files were moved under their book; what's left (a duplicate, a
		// failure, or the rest after an error) is deleted.
		for (const key of keys) await store.delete(key);
	}
}
