/**
 * Re-attach a missing audio file to an existing library row: store the bytes
 * under the row's relativePath, refresh duration, chapters and artwork from
 * the file, and mark the row as locally available.
 */
import { isAudioFile } from '../paths';
import type { Chapter, LibraryItem } from '../types';
import { audioWrite } from './audio';
import { ensureVideoArtwork } from './thumbnail';
import { syntheticChapter } from './metadata';
import { parseOffThread } from './metadata-thread';
import * as repo from './repository';

export async function relinkFile(item: LibraryItem, file: File): Promise<LibraryItem> {
	if (!isAudioFile(file.name) && !file.type.startsWith('audio/')) throw new Error('NOT_AUDIO');
	await audioWrite(item, file);
	let updated: LibraryItem = {
		...item,
		hasLocalFile: true,
		originalFileName: item.originalFileName ?? file.name
	};
	try {
		const meta = await parseOffThread(file);
		if (meta.duration) updated = { ...updated, duration: meta.duration };
		const chapters: Chapter[] =
			meta.chapters.length > 0
				? meta.chapters.map((c) => ({ ...c, bookUuid: item.uuid }))
				: [syntheticChapter(item.uuid, updated.title, updated.duration)];
		await repo.putChapters(item.uuid, chapters);
		if (meta.artwork && !(await repo.getArtwork(item.uuid)))
			await repo.putArtwork(item.uuid, meta.artwork);
		else await ensureVideoArtwork(updated, file);
	} catch (err) {
		console.warn('Metadata parse failed after relink', err);
	}
	await repo.putItem(updated);
	return updated;
}
