import { http } from './client';
import type { ContentsResponse, SyncableItem } from '../types';

export interface UploadMetadataResponse {
	content?: { url?: string };
}

export const libraryApi = {
	keys: () => http.get<{ content: string[] }>('/library/keys').then((r) => r.content ?? []),

	contents: (
		relativePath: string,
		opts: { sign?: boolean; uuid?: string; noLastItemPlayed?: boolean } = {}
	) =>
		http.get<ContentsResponse>('/library', {
			query: {
				relativePath: relativePath || undefined,
				sign: opts.sign ? 'true' : undefined,
				uuid: opts.uuid,
				noLastItemPlayed: opts.noLastItemPlayed ? 'true' : undefined
			}
		}),

	/** PUT /library: create metadata, returns a presigned PUT for the audio file. */
	uploadMetadata: (item: SyncableItem) => http.put<UploadMetadataResponse>('/library', item),

	/** POST /library: update fields, or confirm `synced: true` after the file upload. */
	update: (item: SyncableItem) => http.post<unknown>('/library', item),

	move: (originUuid: string, destinationUuid: string, uuid: string) =>
		http.post<unknown>('/library/move', { origin: originUuid, destination: destinationUuid, uuid }),

	rename: (relativePath: string, newName: string, uuid: string) =>
		http.post<unknown>('/library/rename', { relativePath, newName, uuid }),

	delete: (relativePath: string, uuid: string) =>
		http.delete<unknown>('/library', { relativePath, uuid }),

	deleteShallow: (relativePath: string, uuid: string) =>
		http.delete<unknown>('/library/folder_in_out', { relativePath, uuid }),

	setBookmark: (body: {
		key: string;
		time: number;
		active: boolean;
		uuid: string;
		note?: string | null;
	}) => http.put<unknown>('/library/bookmark', body),

	thumbnailSet: (body: {
		relativePath: string;
		thumbnail_name: string;
		uuid: string;
		uploaded: boolean;
	}) => http.post<{ thumbnail_url?: string }>('/library/thumbnail_set', body),

	matchUuids: (items: Record<string, string>) =>
		http.post<{ applied?: string[]; conflicts?: { key: string; uuid: string }[] }>(
			'/library/uuids',
			{ items }
		),

	lastPlayed: (sign = true) =>
		http
			.get<{ lastItemPlayed?: SyncableItem | null }>('/library/last_played', {
				query: { sign: sign ? 'true' : undefined }
			})
			.then((r) => r.lastItemPlayed ?? null)
};

export const preferencesApi = {
	get: (prefix: string) =>
		http
			.get<{ entries?: { key: string; value: Record<string, unknown> }[] }>('/user/preferences', {
				query: { prefix }
			})
			.then((r) => r.entries ?? []),
	patch: (entries: { key: string; value: Record<string, unknown> }[]) =>
		http.patch<unknown>('/user/preferences', { entries })
};
