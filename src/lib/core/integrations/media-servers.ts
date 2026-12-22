/**
 * Jellyfin and Audiobookshelf clients behind one interface. Endpoints, headers
 * and field mapping follow the Android app (JellyfinService.kt,
 * AudiobookshelfService.kt, ExternalServiceUtils.kt).
 *
 * The browser difference: an <audio> or <img> element cannot send headers, so
 * media and cover links carry the token in the query (`api_key` for Jellyfin,
 * `token` for Audiobookshelf) where Android sends it as a header. Those links
 * are built right before use: an Audiobookshelf access token lasts an hour
 * (abs-session.ts).
 */
import { appFetch } from '../net';
import { isTauri } from '../platform';

export type ServerKind = 'jellyfin' | 'audiobookshelf';

export const CLIENT_NAME = 'BookPlayer';
export const CLIENT_VERSION = '1.0.0';

export interface ServerAuth {
	/** Base URL with a trailing slash. */
	url: string;
	/** Replaced in place when `renew` hands back a new one. */
	token: string | null;
	headers: Record<string, string>;
	/** Audiobookshelf's session (2.26.0+), on the device only: sent to end it on logout. */
	refreshToken?: string | null;
	/**
	 * After the server refused `rejected` (a 401): a new token, or null when
	 * there's no session to refresh or the server ended it.
	 */
	renew?: (rejected: string) => Promise<string | null>;
}

export interface ServerProbe {
	name: string;
	version: string | null;
	stableId: string | null;
	quickConnect: boolean;
	password: boolean;
	/** Audiobookshelf single sign-on; not offered on the web yet. */
	sso: boolean;
}

export interface ServerLogin {
	token: string;
	/** Audiobookshelf 2.26.0 and later: renews `token`, which then expires. */
	refreshToken?: string | null;
	userId: string;
	username: string;
	name: string | null;
	stableId: string | null;
}

export interface ServerLibrary {
	id: string;
	name: string;
}

export interface ServerBook {
	id: string;
	title: string;
	author: string | null;
	/** Seconds. */
	duration: number;
	coverUrl: string | null;
	/** Server-side file path (Jellyfin only). */
	path: string | null;
	fileName: string | null;
	genres: string;
}

export interface ServerPage {
	items: ServerBook[];
	total: number;
}

export const PAGE_SIZE = 50;

/** The token was refused on an authenticated call: sign in again. */
export class SessionExpiredError extends Error {
	constructor(
		/** 401: signed out. 403: signed in, but this user can't open that item. */
		readonly status = 401
	) {
		super('SESSION_EXPIRED');
	}
}

/** The server could not be reached at all (offline, wrong address, CORS, mixed content). */
export class UnreachableError extends Error {
	constructor(
		readonly url: string,
		/** What the browser or the desktop HTTP layer said, for the user to see. */
		readonly detail = ''
	) {
		super('UNREACHABLE');
	}
}

function describe(err: unknown): string {
	if (err instanceof Error) return err.message || err.name;
	return typeof err === 'string' ? err : JSON.stringify(err);
}

export class ServerHttpError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
	}
}

/** Android's ConnectionError.fromResponse: short plain-text bodies are shown, anything else gets the code. */
async function httpError(res: Response): Promise<ServerHttpError> {
	let body = '';
	try {
		body = (await res.text()).trim();
	} catch {
		/* ignore */
	}
	const readable = body && body.length <= 200 && !/^[<{[]/.test(body);
	return new ServerHttpError(
		res.status,
		readable ? body : `Unexpected server response (Code: ${res.status})`
	);
}

const DEVICE_ID_KEY = 'bookplayer.jellyfin.deviceId';

function deviceId(): string {
	try {
		let id = localStorage.getItem(DEVICE_ID_KEY);
		if (!id) {
			id = crypto.randomUUID();
			localStorage.setItem(DEVICE_ID_KEY, id);
		}
		return id;
	} catch {
		return 'BookPlayerWebID';
	}
}

function headerSafe(s: string): string {
	return s.replace(/["\\]/g, '').replace(/[^\x20-\x7e]/g, '');
}

/** RFC 7230 token names, printable values, never Authorization (ExternalServiceUtils.sanitizeCustomHeaders). */
export function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(headers)) {
		const name = k.trim();
		if (!name || name.toLowerCase() === 'authorization') continue;
		if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(name)) continue;
		if (!/^[\x20-\x7e\t]*$/.test(v)) continue;
		out[name] = v;
	}
	return out;
}

async function call(
	auth: ServerAuth,
	path: string,
	init: {
		method?: string;
		body?: unknown;
		/** A function of the token, to sign the retry after a renewal. */
		authorization?: string | null | ((token: string | null) => string | null);
		authed?: boolean;
		headers?: Record<string, string>;
		signal?: AbortSignal;
	} = {}
): Promise<Response> {
	const send = async (token: string | null) => {
		const headers: Record<string, string> = {
			...sanitizeHeaders(auth.headers),
			Accept: 'application/json',
			...init.headers
		};
		const authorization =
			typeof init.authorization === 'function' ? init.authorization(token) : init.authorization;
		if (authorization) headers.Authorization = authorization;
		if (init.body !== undefined) headers['Content-Type'] = 'application/json';
		try {
			return await appFetch(auth.url + path, {
				method: init.method ?? 'GET',
				headers,
				body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
				signal: init.signal
			});
		} catch (err) {
			console.warn(`[media server] ${init.method ?? 'GET'} ${auth.url + path} failed`, err);
			throw new UnreachableError(auth.url, describe(err));
		}
	};
	let res = await send(auth.token);
	// An expired Audiobookshelf token: renew it and send once more (iOS).
	if (init.authed && res.status === 401 && auth.token && auth.renew) {
		const next = await auth.renew(auth.token);
		if (next) {
			auth.token = next;
			res = await send(next);
		}
	}
	// 403: this user can't open that item.
	if (init.authed && (res.status === 401 || res.status === 403))
		throw new SessionExpiredError(res.status);
	if (!res.ok) throw await httpError(res);
	return res;
}

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

function extOf(name: string | null | undefined): string | null {
	if (!name) return null;
	const base = name.split(/[\\/]/).pop() ?? '';
	const dot = base.lastIndexOf('.');
	return dot > 0 ? base.slice(dot + 1).toLowerCase() : null;
}

/** One audio file of a server item: `path` is relative to the server URL. */
export interface StreamFile {
	path: string;
	/** The file's path inside the item's folder, as the server reports it. */
	name: string;
	/** Seconds. */
	duration: number;
}

/** What importing an item needs: its real extension, and its audio files. */
export interface ImportInfo {
	ext: string;
	/** Every audio file in order (Audiobookshelf); empty when one URL serves the item (Jellyfin). */
	files: StreamFile[];
}

export interface MediaServerClient {
	kind: ServerKind;
	probe(auth: ServerAuth): Promise<ServerProbe>;
	login(auth: ServerAuth, username: string, password: string): Promise<ServerLogin>;
	libraries(auth: ServerAuth): Promise<ServerLibrary[]>;
	books(auth: ServerAuth, libraryId: string, startIndex: number): Promise<ServerPage>;
	/** Per item id; items with no audio file are absent. */
	importInfo(auth: ServerAuth, ids: string[]): Promise<Record<string, ImportInfo>>;
	/**
	 * The item's files, asked for each time since Audiobookshelf's file ids change
	 * when a file is replaced. Null: the server serves a whole item from one URL (Jellyfin).
	 */
	streamFiles(auth: ServerAuth, id: string): Promise<StreamFile[] | null>;
	/** A link the browser can play or download without headers. */
	mediaUrl(auth: ServerAuth, id: string): string;
	/** The book's cover with the current token (`book.coverUrl` has the one it was listed with). */
	coverUrl(auth: ServerAuth, book: ServerBook): string | null;
	/** The same file with the token in a header, for fetch(). */
	downloadRequest(auth: ServerAuth, id: string): { url: string; headers: Record<string, string> };
	/** One file of a multi-file item, playable without headers. */
	fileUrl(auth: ServerAuth, path: string): string;
	/** The same file with the token in a header, for fetch(). */
	fileRequest(auth: ServerAuth, path: string): { url: string; headers: Record<string, string> };
	reportProgress(auth: ServerAuth, id: string, p: ProgressReport): Promise<void>;
	logout(auth: ServerAuth): Promise<void>;
}

export interface ProgressReport {
	currentTime: number;
	/** 0..1 */
	percentCompleted: number;
	isFinished: boolean;
	/** Epoch ms. */
	lastPlayDate: number | null;
}

// ---------- Jellyfin ----------

function mediaBrowser(token: string | null): string {
	const device = isTauri() ? 'BookPlayer Desktop' : 'BookPlayer Web';
	const parts = [
		`Client="${CLIENT_NAME}"`,
		`Device="${headerSafe(device)}"`,
		`DeviceId="${deviceId()}"`,
		`Version="${CLIENT_VERSION}"`
	];
	if (token) parts.push(`Token="${token}"`);
	return `MediaBrowser ${parts.join(', ')}`;
}

interface JfAuthResult {
	AccessToken?: string;
	User?: { Id?: string; Name?: string };
}

async function jfFinishLogin(auth: ServerAuth, r: JfAuthResult): Promise<ServerLogin> {
	if (!r.AccessToken || !r.User?.Id) throw new ServerHttpError(500, 'Jellyfin returned no session');
	// Best effort: without System/Info the server keeps a generic name and no stable id.
	let name: string | null = 'Jellyfin Server';
	let stableId: string | null = null;
	try {
		const info = await json<{ ServerName?: string; Id?: string }>(
			await call(auth, 'System/Info', { authorization: mediaBrowser(r.AccessToken) })
		);
		name = info.ServerName ?? null;
		stableId = info.Id ?? null;
	} catch {
		/* keep the defaults */
	}
	return { token: r.AccessToken, userId: r.User.Id, username: r.User.Name ?? '', name, stableId };
}

export const jellyfin: MediaServerClient & {
	quickConnectInitiate(auth: ServerAuth): Promise<{ code: string; secret: string }>;
	quickConnectPoll(auth: ServerAuth, secret: string): Promise<boolean>;
	quickConnectExchange(auth: ServerAuth, secret: string): Promise<ServerLogin>;
} = {
	kind: 'jellyfin',

	async probe(auth) {
		const info = await json<{ ServerName?: string; Id?: string; Version?: string }>(
			await call(auth, 'System/Info/Public')
		);
		let quickConnect = false;
		try {
			quickConnect =
				(await json<unknown>(
					await call(auth, 'QuickConnect/Enabled', { authorization: mediaBrowser(null) })
				)) === true;
		} catch {
			/* Quick Connect stays off */
		}
		return {
			name: info.ServerName ?? 'Jellyfin Server',
			version: info.Version ?? null,
			stableId: info.Id ?? null,
			quickConnect,
			password: true,
			sso: false
		};
	},

	async login(auth, username, password) {
		const r = await json<JfAuthResult>(
			await call(auth, 'Users/AuthenticateByName', {
				method: 'POST',
				authorization: mediaBrowser(null),
				body: { Username: username, Pw: password }
			})
		);
		return jfFinishLogin(auth, r);
	},

	async quickConnectInitiate(auth) {
		const r = await json<{ Secret?: string; Code?: string }>(
			await call(auth, 'QuickConnect/Initiate', {
				method: 'POST',
				authorization: mediaBrowser(null)
			})
		);
		if (!r.Secret || !r.Code) throw new ServerHttpError(0, 'NO_CODE');
		return { code: r.Code, secret: r.Secret };
	},

	async quickConnectPoll(auth, secret) {
		const r = await json<{ Authenticated?: boolean }>(
			await call(auth, `QuickConnect/Connect?secret=${encodeURIComponent(secret)}`, {
				authorization: mediaBrowser(null)
			})
		);
		return r.Authenticated === true;
	},

	async quickConnectExchange(auth, secret) {
		const r = await json<JfAuthResult>(
			await call(auth, 'Users/AuthenticateWithQuickConnect', {
				method: 'POST',
				authorization: mediaBrowser(null),
				body: { Secret: secret }
			})
		);
		return jfFinishLogin(auth, r);
	},

	async libraries(auth) {
		const r = await json<{ Items?: { Id: string; Name: string }[] }>(
			await call(auth, 'UserViews', { authorization: mediaBrowser(auth.token), authed: true })
		);
		return (r.Items ?? []).map((v) => ({ id: v.Id, name: v.Name }));
	},

	async books(auth, libraryId, startIndex) {
		const q = new URLSearchParams({
			IncludeItemTypes: 'Audiobook',
			Recursive: 'true',
			Fields: 'PrimaryImageAspectRatio,BasicSyncInfo,Path,Genres,ArtistItems',
			StartIndex: String(startIndex),
			Limit: String(PAGE_SIZE),
			SortBy: 'SortName',
			SortOrder: 'Ascending',
			ParentId: libraryId
		});
		const r = await json<{
			Items?: {
				Id: string;
				Name?: string;
				ArtistItems?: { Name?: string }[];
				RunTimeTicks?: number;
				ImageTags?: Record<string, string>;
				Path?: string;
				Genres?: string[];
			}[];
			TotalRecordCount?: number;
		}>(await call(auth, `Items?${q}`, { authorization: mediaBrowser(auth.token), authed: true }));
		return {
			total: r.TotalRecordCount ?? 0,
			items: (r.Items ?? []).map((i) => ({
				id: i.Id,
				title: i.Name ?? '',
				author: i.ArtistItems?.[0]?.Name ?? null,
				duration: (i.RunTimeTicks ?? 0) / 10_000_000,
				coverUrl: i.ImageTags?.Primary
					? `${auth.url}Items/${i.Id}/Images/Primary?fillHeight=300&fillWidth=300&quality=90`
					: null,
				path: i.Path ?? null,
				fileName: i.Path ? (i.Path.split(/[\\/]/).pop() ?? null) : null,
				genres: (i.Genres ?? []).join(', ')
			}))
		};
	},

	async importInfo(auth, ids) {
		const out: Record<string, ImportInfo> = {};
		for (let i = 0; i < ids.length; i += 100) {
			const chunk = ids.slice(i, i + 100);
			const r = await json<{
				Items?: {
					Id: string;
					Path?: string;
					MediaSources?: { Container?: string; Path?: string }[];
				}[];
			}>(
				await call(auth, `Items?Ids=${chunk.join(',')}&Fields=MediaSources,Path`, {
					authorization: mediaBrowser(auth.token),
					authed: true
				})
			);
			for (const it of r.Items ?? []) {
				const src = it.MediaSources?.[0];
				const ext =
					src?.Container?.split(',')[0]?.trim().toLowerCase() || extOf(src?.Path) || extOf(it.Path);
				// Jellyfin serves a whole item from one URL, as the phone apps treat it.
				if (ext) out[it.Id] = { ext, files: [] };
			}
		}
		return out;
	},

	async streamFiles() {
		return null;
	},

	mediaUrl(auth, id) {
		return `${auth.url}Items/${id}/Download?api_key=${encodeURIComponent(auth.token ?? '')}`;
	},

	// Jellyfin's images need no token.
	coverUrl(_auth, book) {
		return book.coverUrl;
	},

	fileUrl(auth, path) {
		return `${auth.url}${path}?api_key=${encodeURIComponent(auth.token ?? '')}`;
	},

	fileRequest(auth, path) {
		return {
			url: `${auth.url}${path}`,
			headers: {
				...sanitizeHeaders(auth.headers),
				Authorization: `MediaBrowser Token="${auth.token ?? ''}"`
			}
		};
	},

	downloadRequest(auth, id) {
		return {
			url: `${auth.url}Items/${id}/Download`,
			headers: {
				...sanitizeHeaders(auth.headers),
				Authorization: `MediaBrowser Token="${auth.token ?? ''}"`
			}
		};
	},

	async reportProgress(auth, id, p) {
		await call(auth, `UserItems/${id}/UserData`, {
			method: 'POST',
			authorization: mediaBrowser(auth.token),
			authed: true,
			body: {
				PlaybackPositionTicks: Math.round(p.currentTime * 10_000_000),
				PlayedPercentage: p.percentCompleted * 100,
				Played: p.isFinished,
				...(p.lastPlayDate ? { LastPlayedDate: new Date(p.lastPlayDate).toISOString() } : {})
			}
		});
	},

	async logout(auth) {
		await call(auth, 'Sessions/Logout', {
			method: 'POST',
			authorization: mediaBrowser(auth.token)
		});
	}
};

// ---------- Audiobookshelf ----------

const bearer = (token: string | null) => (token ? `Bearer ${token}` : null);

const absCover = (auth: ServerAuth, id: string) =>
	`${auth.url}api/items/${id}/cover?token=${encodeURIComponent(auth.token ?? '')}`;

const present = (s: unknown): string | null => (typeof s === 'string' && s ? s : null);

/**
 * The tokens an Audiobookshelf sign-in or refresh answers: `accessToken` (and,
 * asked with `x-return-tokens`, `refreshToken`) since 2.26.0, else the legacy
 * `token` that never expires, which 3.0.0 removed.
 */
export function absSignInTokens(user: {
	token?: unknown;
	accessToken?: unknown;
	refreshToken?: unknown;
}): { accessToken: string; refreshToken: string | null } | null {
	const accessToken = present(user.accessToken) ?? present(user.token);
	return accessToken ? { accessToken, refreshToken: present(user.refreshToken) } : null;
}

/**
 * A refresh sits in front of playback's fall-through to the cloud copy and of
 * every call: an unreachable server must not hold them up.
 */
export const ABS_REFRESH_TIMEOUT_MS = 5_000;

/**
 * `POST /auth/refresh` with the refresh token: a new pair (the refresh token
 * rotates). Throws `ServerHttpError` 401 when the server ended the session,
 * `UnreachableError` when it didn't answer in time.
 */
export async function absRefresh(
	auth: Pick<ServerAuth, 'url' | 'headers'>,
	refreshToken: string
): Promise<{ accessToken: string; refreshToken: string | null }> {
	const r = await json<{ user?: Record<string, unknown> }>(
		await call({ ...auth, token: null }, 'auth/refresh', {
			method: 'POST',
			headers: { 'x-refresh-token': refreshToken },
			signal: AbortSignal.timeout(ABS_REFRESH_TIMEOUT_MS)
		})
	);
	const tokens = r.user ? absSignInTokens(r.user) : null;
	if (!tokens) throw new ServerHttpError(500, 'Audiobookshelf returned no session');
	return tokens;
}

export interface AbsItem {
	id: string;
	media?: {
		duration?: number;
		coverPath?: string | null;
		metadata?: { title?: string; authorName?: string; genres?: string[] };
		audioFiles?: { index?: number; metadata?: { filename?: string; ext?: string } }[];
		/** Expanded items only (batch/get, `?expanded=1`). */
		tracks?: {
			index?: number;
			/** Since ABS 2.18; older servers only have it inside `contentUrl`. */
			ino?: string;
			contentUrl?: string;
			duration?: number;
			metadata?: { relPath?: string; filename?: string };
		}[];
	};
}

/**
 * An expanded item's playable files, in track order (Android's
 * AudiobookshelfService.streamFiles). The path is built from the track's `ino`
 * against the saved server URL rather than taken from `contentUrl`, which is
 * absolute from the server root and breaks a URL with a subpath.
 */
export function absStreamFiles(item: AbsItem): StreamFile[] {
	return [...(item.media?.tracks ?? [])]
		.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
		.flatMap((t) => {
			const url = t.contentUrl ?? '';
			const at = url.lastIndexOf('/file/');
			const ino =
				t.ino?.trim() ||
				(at >= 0
					? url
							.slice(at + 6)
							.split('?')[0]
							.trim()
					: '');
			if (!ino) return [];
			return [
				{
					path: `api/items/${item.id}/file/${ino}`,
					name: t.metadata?.relPath?.trim() || t.metadata?.filename || '',
					duration: t.duration ?? 0
				}
			];
		});
}

function absFirstAudio(item: AbsItem) {
	return [...(item.media?.audioFiles ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))[0];
}

export const audiobookshelf: MediaServerClient = {
	kind: 'audiobookshelf',

	async probe(auth) {
		await call(auth, 'ping');
		let methods: string[] = [];
		try {
			const s = await json<{ authMethods?: string[]; serverVersion?: string }>(
				await call(auth, 'status')
			);
			methods = s.authMethods ?? [];
		} catch {
			/* no status: assume password sign-in */
		}
		return {
			name: new URL(auth.url).hostname,
			version: null,
			stableId: null,
			quickConnect: false,
			password: methods.length === 0 || methods.includes('local'),
			sso: methods.includes('openid')
		};
	},

	async login(auth, username, password) {
		const r = await json<{
			user?: {
				token?: string;
				accessToken?: string;
				refreshToken?: string;
				id?: string;
				username?: string;
			};
			serverSettings?: { serverName?: string; id?: string };
		}>(
			await call(auth, 'login', {
				method: 'POST',
				// The refresh token in the answer, not only in a cookie this app can't use.
				headers: { 'x-return-tokens': 'true' },
				body: { username: username.trim(), password: password.trim() }
			})
		);
		const tokens = r.user ? absSignInTokens(r.user) : null;
		if (!tokens || !r.user?.id)
			throw new ServerHttpError(500, 'Audiobookshelf returned no session');
		return {
			token: tokens.accessToken,
			refreshToken: tokens.refreshToken,
			userId: r.user.id,
			username: r.user.username ?? username,
			name: r.serverSettings?.serverName || 'Audiobookshelf',
			stableId: r.serverSettings?.id ?? null
		};
	},

	async libraries(auth) {
		const r = await json<{ libraries?: { id: string; name: string; mediaType?: string }[] }>(
			await call(auth, 'api/libraries', { authorization: bearer, authed: true })
		);
		return (r.libraries ?? [])
			.filter((l) => l.mediaType === 'book')
			.map((l) => ({ id: l.id, name: l.name }));
	},

	async books(auth, libraryId, startIndex) {
		const q = new URLSearchParams({
			limit: String(PAGE_SIZE),
			page: String(Math.floor(startIndex / PAGE_SIZE)),
			sort: 'media.metadata.title',
			desc: '0',
			include: 'media'
		});
		const r = await json<{ results?: AbsItem[]; total?: number }>(
			await call(auth, `api/libraries/${libraryId}/items?${q}`, {
				authorization: bearer,
				authed: true
			})
		);
		return {
			total: r.total ?? 0,
			items: (r.results ?? []).map((i) => {
				const first = absFirstAudio(i);
				const fileName = first?.metadata?.filename ?? null;
				return {
					id: i.id,
					title:
						i.media?.metadata?.title || (fileName ? fileName.replace(/\.[^.]+$/, '') : '') || '',
					author: i.media?.metadata?.authorName ?? null,
					duration: i.media?.duration ?? 0,
					coverUrl: i.media?.coverPath ? absCover(auth, i.id) : null,
					path: null,
					fileName,
					genres: (i.media?.metadata?.genres ?? []).join(', ')
				};
			})
		};
	},

	async importInfo(auth, ids) {
		if (!ids.length) return {};
		const r = await json<{ libraryItems?: AbsItem[] }>(
			await call(auth, 'api/items/batch/get', {
				method: 'POST',
				authorization: bearer,
				authed: true,
				body: { libraryItemIds: ids }
			})
		);
		const out: Record<string, ImportInfo> = {};
		for (const it of r.libraryItems ?? []) {
			const first = absFirstAudio(it);
			const ext =
				first?.metadata?.ext?.replace(/^\./, '').toLowerCase() || extOf(first?.metadata?.filename);
			if (!ext) continue;
			out[it.id] = { ext, files: absStreamFiles(it) };
		}
		return out;
	},

	async streamFiles(auth, id) {
		const item = await json<AbsItem>(
			await call(auth, `api/items/${id}?expanded=1`, {
				authorization: bearer,
				authed: true
			})
		);
		return absStreamFiles({ ...item, id: item.id ?? id });
	},

	mediaUrl(auth, id) {
		return `${auth.url}api/items/${id}/download?token=${encodeURIComponent(auth.token ?? '')}`;
	},

	coverUrl(auth, book) {
		return book.coverUrl ? absCover(auth, book.id) : null;
	},

	downloadRequest(auth, id) {
		return {
			url: `${auth.url}api/items/${id}/download`,
			headers: { ...sanitizeHeaders(auth.headers), Authorization: `Bearer ${auth.token ?? ''}` }
		};
	},

	fileUrl(auth, path) {
		return `${auth.url}${path}?token=${encodeURIComponent(auth.token ?? '')}`;
	},

	fileRequest(auth, path) {
		return {
			url: `${auth.url}${path}`,
			headers: { ...sanitizeHeaders(auth.headers), Authorization: `Bearer ${auth.token ?? ''}` }
		};
	},

	async reportProgress(auth, id, p) {
		await call(auth, `api/me/progress/${id}`, {
			method: 'PATCH',
			authorization: bearer,
			authed: true,
			body: {
				progress: p.percentCompleted,
				currentTime: p.currentTime,
				isFinished: p.isFinished,
				...(p.lastPlayDate ? { lastUpdate: p.lastPlayDate } : {})
			}
		});
	},

	/** With a session, its refresh token ends it; without, it would live on until it expires. */
	async logout(auth) {
		await call(auth, 'logout', {
			method: 'POST',
			authorization: bearer(auth.token),
			headers: auth.refreshToken ? { 'x-refresh-token': auth.refreshToken } : {}
		});
	}
};

export function clientFor(kind: ServerKind): MediaServerClient {
	return kind === 'jellyfin' ? jellyfin : audiobookshelf;
}
