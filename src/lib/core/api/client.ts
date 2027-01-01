/**
 * HTTP client for the BookPlayer backend. Every request carries
 * `x-app-version` and, once signed in, the bearer token. File bytes go to
 * presigned URLs through `putPresigned`, with no auth header.
 */
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { loadToken } from '../auth/session';
import { appFetch, resolveApiBase } from '../net';
import { isTauri } from '../platform';

/**
 * This app and its version, as the API reads them: `web/1.2.3` or `desktop/1.2.3`.
 * Without it the API takes the app for an old version and answers with S3 links,
 * which stop working within hours, instead of CloudFront's, which last a week.
 */
const APP_VERSION = `${isTauri() ? 'desktop' : 'web'}/${__APP_VERSION__}`;

export const API_BASE = resolveApiBase(PUBLIC_API_BASE_URL || 'https://api.bookplayer.app/v1');

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string | null,
		message: string,
		public body: unknown
	) {
		super(message);
		this.name = 'ApiError';
	}
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RequestOptions {
	auth?: boolean;
	query?: Record<string, string | number | boolean | undefined | null>;
	signal?: AbortSignal;
}

function buildQuery(query?: RequestOptions['query']): string {
	if (!query) return '';
	const params = new URLSearchParams();
	for (const [k, v] of Object.entries(query)) {
		if (v === undefined || v === null) continue;
		params.set(k, String(v));
	}
	const s = params.toString();
	return s ? `?${s}` : '';
}

async function request<T>(
	method: Method,
	path: string,
	body?: unknown,
	opts: RequestOptions = {}
): Promise<T> {
	const headers = new Headers({ 'x-app-version': APP_VERSION, Accept: 'application/json' });
	if (opts.auth !== false) {
		const token = await loadToken();
		if (token) headers.set('Authorization', `Bearer ${token}`);
	}
	const init: RequestInit = { method, headers, signal: opts.signal };
	if (body !== undefined) {
		headers.set('Content-Type', 'application/json');
		init.body = JSON.stringify(body);
	}
	const res = await appFetch(`${API_BASE}${path}${buildQuery(opts.query)}`, init);
	const text = await res.text();
	let parsed: unknown = null;
	if (text) {
		try {
			parsed = JSON.parse(text);
		} catch {
			parsed = text;
		}
	}
	if (!res.ok) {
		// Error bodies are `{message, error?}`; older routes used `code`.
		const obj = (parsed ?? {}) as { message?: string; error?: string; code?: string };
		throw new ApiError(
			res.status,
			obj.error ?? obj.code ?? null,
			obj.message ?? `HTTP ${res.status}`,
			parsed
		);
	}
	return parsed as T;
}

export const http = {
	get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, undefined, opts),
	post: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
		request<T>('POST', path, body, opts),
	put: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
		request<T>('PUT', path, body, opts),
	patch: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
		request<T>('PATCH', path, body, opts),
	delete: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
		request<T>('DELETE', path, body, opts)
};

/** Upload raw bytes to a presigned URL. No auth header, PUT, Content-Length set by the browser. */
export async function putPresigned(
	url: string,
	body: Blob,
	contentType?: string,
	signal?: AbortSignal
): Promise<void> {
	const headers = new Headers();
	if (contentType) headers.set('Content-Type', contentType);
	const res = await appFetch(url, { method: 'PUT', body, headers, signal });
	if (!res.ok)
		throw new ApiError(res.status, null, `Presigned upload failed: HTTP ${res.status}`, null);
}

/** Signed links carry their expiry in the query string. */
export function presignedExpiresAt(url: string): number | null {
	try {
		const u = new URL(url);
		// CloudFront: when it stops working, in Unix seconds.
		const until = u.searchParams.get('Expires');
		if (until) return Number(until) * 1000;
		// S3: when it was signed, and for how long.
		const date = u.searchParams.get('X-Amz-Date');
		const expires = u.searchParams.get('X-Amz-Expires');
		if (!date || !expires) return null;
		// 20240201T120000Z
		const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`;
		return Date.parse(iso) + parseInt(expires, 10) * 1000;
	} catch {
		return null;
	}
}

export function presignedIsFresh(url: string | null, marginMs = 60_000): boolean {
	if (!url) return false;
	const exp = presignedExpiresAt(url);
	if (exp === null) return true;
	return exp - marginMs > Date.now();
}
