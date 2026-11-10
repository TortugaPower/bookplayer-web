import { http } from './client';
import type { ContentsResponse, ExternalResourceWire, SyncableItem } from '../types';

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

	/** GET /library/bookmarks: a book's active bookmarks, by uuid (its path for older rows). */
	bookmarks: (uuid: string, relativePath: string) =>
		http
			.get<{
				bookmarks?: { key: string; time: number; note: string | null }[];
			}>('/library/bookmarks', { query: { uuid, relativePath } })
			.then((r) => r.bookmarks ?? []),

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

	/**
	 * POST /library/status: of these uuids, the ones no row has, active or deleted
	 * (`unknown`), and the books with no file (`unsynced`).
	 */
	status: (uuids: string[]) =>
		http
			.post<{ unknown?: string[]; unsynced?: string[] }>('/library/status', { uuids })
			.then((r) => ({ unknown: r.unknown ?? [], unsynced: r.unsynced ?? [] })),

	matchUuids: (items: Record<string, string>) =>
		http.post<{ applied?: string[]; conflicts?: { key: string; uuid: string }[] }>(
			'/library/uuids',
			{ items }
		),

	// Multipart upload (/v1/library/upload/*). The server is stateless: the
	// client holds the uploadId and S3's part list is the truth.
	uploadStart: (body: { uuid: string; fileSize: number; partSize: number }) =>
		http.post<
			| { status: 'started'; uploadId: string; partSize: number; partCount: number }
			| { status: 'exists' }
		>('/library/upload/start', body),

	uploadedParts: (uuid: string, uploadId: string) =>
		http
			.get<{
				parts?: { partNumber: number; size: number }[];
			}>('/library/upload/parts', { query: { uuid, uploadId } })
			.then((r) => r.parts ?? []),

	partUrls: (body: { uuid: string; uploadId: string; partNumbers: number[] }) =>
		http
			.post<{
				parts?: { partNumber: number; url: string; expiresAt?: string }[];
			}>('/library/upload/parts', body)
			.then((r) => r.parts ?? []),

	uploadComplete: (body: { uuid: string; uploadId: string; partCount: number; fileSize: number }) =>
		http.post<{ synced?: boolean }>('/library/upload/complete', body),

	/** PUT /library/external: link an item to another service. Idempotent per (item, provider, id). */
	putExternal: (body: ExternalResourceWire & { uuid: string }) =>
		http.put<unknown>('/library/external', body),

	/** DELETE /library/external: drop one link. */
	deleteExternal: (body: { uuid: string; providerName: string; providerId: string }) =>
		http.delete<unknown>('/library/external', body),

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
