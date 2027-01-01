/**
 * Import pipeline: picked files are written into the Origin Private File
 * System, metadata is parsed, rows are created with natural-order ranks, the
 * parent is rolled up, and cloud upload tasks are queued by tier.
 */
import { uuid } from '../id';
import { isAudioFile, joinPath, naturalCompare, stripExtension, withMediaType } from '../paths';
import { ItemType, type Chapter, type LibraryItem } from '../types';
import { getFiles } from '../storage/files';
import { ensureVideoArtwork } from './thumbnail';
import { syntheticChapter, probeDuration, type ParsedMetadata } from './metadata';
import { parseOffThread } from './metadata-thread';
import { queueAutoMatch } from '../integrations/hardcover-sync';
import * as repo from './repository';
import { fetchNow, queueUploadMetadata } from '../sync/engine';

/** Nothing was added: the files of a bound book never opened here couldn't be listed. */
export class FilesNotListedError extends Error {}

export type Placement =
	| { kind: 'here' }
	| { kind: 'newFolder'; name: string }
	| { kind: 'existingFolder'; folder: LibraryItem }
	| { kind: 'bound'; name: string };

export interface ImportProgress {
	total: number;
	done: number;
	current: string;
}

export interface ImportResult {
	imported: LibraryItem[];
	duplicates: string[];
	skipped: string[];
}

export function pickAudioFiles(files: FileList | File[]): File[] {
	return [...files].filter((f) => isAudioFile(f.name));
}

function uniqueName(name: string, taken: Set<string>): string {
	if (!taken.has(name)) return name;
	const dot = name.lastIndexOf('.');
	const base = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : '';
	for (let i = 1; ; i++) {
		const candidate = `${base}-${i}${ext}`;
		if (!taken.has(candidate)) return candidate;
	}
}

/** A file to import: picked by the person, or already written to storage (a download). */
interface Source {
	name: string;
	parse(): Promise<ParsedMetadata>;
	/** The length from the platform's own decoder, when the tags have none. */
	probe(): Promise<number | null>;
	/** Store it under the new book's uuid. */
	place(uuid: string): Promise<void>;
	/**
	 * For a video's first frame. Absent for stored files: reading one back would
	 * load the whole video, so its frame is taken when it is first played.
	 */
	file?: File;
}

function pickedSource(file: File): Source {
	return {
		name: file.name,
		parse: () => parseOffThread(file),
		probe: () => probeDuration(withMediaType(file, file.name)),
		place: async (id) => (await getFiles()).write(id, file),
		file
	};
}

/**
 * A file already written to storage under `key`, such as a finished download.
 * It is read in pieces and moved into place, never copied or held whole.
 */
function storedSource(key: string, name: string): Source {
	return {
		name,
		parse: async () => {
			const stored = await (await getFiles()).open(key);
			if (!stored) throw new Error('Stored file is missing');
			return parseOffThread(stored);
		},
		probe: async () => {
			const files = await getFiles();
			const url = await files.playbackUrl(key, name);
			if (!url) return null;
			try {
				return await probeDuration(url);
			} finally {
				files.releaseUrl(url);
			}
		},
		place: async (id) => (await getFiles()).move(key, id)
	};
}

export async function importFiles(
	files: File[],
	currentFolder: LibraryItem | null,
	placement: Placement,
	onProgress?: (p: ImportProgress) => void
): Promise<ImportResult> {
	const audio = pickAudioFiles(files).sort((a, b) => naturalCompare(a.name, b.name));
	return importSources(audio.map(pickedSource), currentFolder, placement, onProgress);
}

/**
 * Import files already in storage (`key`) under the given names, in the order
 * given. A file that isn't imported (a duplicate, or one that failed) stays
 * under its key for the caller to delete.
 */
export async function importStored(
	stored: { key: string; name: string }[],
	currentFolder: LibraryItem | null,
	placement: Placement,
	onProgress?: (p: ImportProgress) => void
): Promise<ImportResult> {
	const audio = stored.filter((s) => isAudioFile(s.name));
	return importSources(
		audio.map((s) => storedSource(s.key, s.name)),
		currentFolder,
		placement,
		onProgress
	);
}

async function importSources(
	audio: Source[],
	currentFolder: LibraryItem | null,
	placement: Placement,
	onProgress?: (p: ImportProgress) => void
): Promise<ImportResult> {
	const result: ImportResult = { imported: [], duplicates: [], skipped: [] };
	if (audio.length === 0) return result;

	let target: LibraryItem | null = currentFolder;
	if (placement.kind === 'newFolder')
		target = await repo.createFolder(currentFolder, placement.name, ItemType.FOLDER);
	else if (placement.kind === 'existingFolder') target = placement.folder;
	else if (placement.kind === 'bound')
		target = await repo.createFolder(currentFolder, placement.name, ItemType.BOUND);

	const folderPath = target?.relativePath ?? '';
	let siblings = await repo.childrenOf(folderPath);
	// A bound book never opened on this device: its own files first. Knowing only the
	// new ones, it would be as long as those, with its place past their end.
	if (placement.kind === 'existingFolder' && target?.type === ItemType.BOUND && !siblings.length) {
		onProgress?.({ total: audio.length, done: 0, current: '' });
		try {
			await fetchNow(folderPath);
		} catch {
			throw new FilesNotListedError();
		}
		siblings = await repo.childrenOf(folderPath);
	}
	const taken = new Set(
		siblings.map((s) => s.relativePath.slice(folderPath ? folderPath.length + 1 : 0))
	);
	let rank = await repo.nextOrderRank(folderPath);

	for (let i = 0; i < audio.length; i++) {
		const file = audio[i];
		onProgress?.({ total: audio.length, done: i, current: file.name });
		const name = uniqueName(file.name, taken);
		const relativePath = joinPath(folderPath, name);
		if (await repo.getItemByPath(relativePath)) {
			result.duplicates.push(file.name);
			continue;
		}
		taken.add(name);
		let meta: ParsedMetadata | null = null;
		try {
			meta = await file.parse();
		} catch (err) {
			console.warn('Metadata parse failed for', file.name, err);
		}
		const id = uuid();
		const duration = meta?.duration || (await file.probe()) || 0;
		const item: LibraryItem = {
			uuid: id,
			title: stripExtension(name),
			author: null,
			duration,
			currentTime: 0,
			percentCompleted: 0,
			relativePath,
			remoteURL: null,
			artworkURL: null,
			originalFileName: file.name,
			orderRank: rank++,
			isFinished: false,
			lastPlayDate: null,
			parentFolderUuid: target?.uuid ?? null,
			type: ItemType.BOOK,
			synced: false,
			hasLocalFile: true
		};
		try {
			await file.place(id);
		} catch (err) {
			console.warn('Could not store file', file.name, err);
			result.skipped.push(file.name);
			continue;
		}
		await repo.putItem(item);
		const chapters: Chapter[] =
			meta && meta.chapters.length > 0
				? meta.chapters.map((c) => ({ ...c, bookUuid: id }))
				: [syntheticChapter(id, item.title, duration)];
		await repo.putChapters(id, chapters);
		if (meta?.artwork) await repo.putArtwork(id, meta.artwork);
		else if (file.file) await ensureVideoArtwork(item, file.file);
		result.imported.push(item);
		await queueUploadMetadata(item, { withFile: true, withArtwork: !!meta?.artwork });
		// Like Android, only single books are matched, not books inside a bound folder.
		if (target?.type !== ItemType.BOUND) await queueAutoMatch(item);
	}
	onProgress?.({ total: audio.length, done: audio.length, current: '' });
	if (folderPath) {
		await repo.rollupPath(folderPath);
		if (target) await queueUploadMetadata(target);
	}
	return result;
}
