/**
 * Hardcover GraphQL client. Queries, the search normalization and the result
 * parsing match the Android app (HardcoverApi.kt). Hardcover answers browser
 * requests from any origin, so the web app calls it directly.
 */
import { appFetch } from '../net';

const ENDPOINT = 'https://api.hardcover.app/v1/graphql';

/** Hardcover reading statuses, as `status_id`. */
export const HardcoverStatus = {
	WANT_TO_READ: 1,
	CURRENTLY_READING: 2,
	READ: 3
} as const;

export interface HardcoverBook {
	id: string;
	title: string;
	image: { url: string | null } | null;
	contributions: { author: { name: string } | null }[] | null;
}

export class HardcoverAuthError extends Error {
	constructor() {
		super('HARDCOVER_AUTH');
	}
}

export function authorsOf(book: HardcoverBook): string {
	const names = (book.contributions ?? []).map((c) => c.author?.name).filter(Boolean);
	return names.length ? names.join(', ') : '';
}

/**
 * Normalize a title into a search query: drop part/volume/chapter numbering
 * and leading track numbers, collapse whitespace, append the author.
 */
export function buildSearchString(title: string, author: string): string {
	let cleaned = title;
	for (const re of [
		/\b(book|part|chapter|volume|vol\.?)\s+\d+\b/gi,
		/\b\d+\s*-\s*/gi,
		/^\d+\.\s*/i
	])
		cleaned = cleaned.replace(re, '');
	cleaned = cleaned.replace(/\s+/g, ' ').trim();
	return author ? `${cleaned}, ${author}` : cleaned;
}

function authHeader(token: string): string {
	return /^bearer /i.test(token) ? token : `Bearer ${token}`;
}

async function query<T>(token: string, q: string, variables?: Record<string, unknown>): Promise<T> {
	const res = await appFetch(ENDPOINT, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: authHeader(token.trim()) },
		body: JSON.stringify({ query: q, variables })
	});
	if (res.status === 401 || res.status === 403) throw new HardcoverAuthError();
	if (!res.ok) throw new Error(`Hardcover HTTP ${res.status}`);
	const body = (await res.json()) as { data?: T; errors?: { message?: string }[] };
	if (body.errors?.length) {
		const msg = body.errors[0]?.message ?? 'Hardcover error';
		if (/jwt|auth|token/i.test(msg)) throw new HardcoverAuthError();
		throw new Error(msg);
	}
	if (!body.data) throw new Error('Hardcover returned no data');
	return body.data;
}

const BOOK_FIELDS = 'id title image { url } contributions { author { name } }';

function normalizeBook(raw: Record<string, unknown>): HardcoverBook | null {
	if (raw.id === undefined || raw.id === null || typeof raw.title !== 'string') return null;
	const image = raw.image as { url?: string | null } | null | undefined;
	// Search documents carry `image` as an object and authors as `contributions`.
	return {
		id: String(raw.id),
		title: raw.title,
		image: image ? { url: image.url ?? null } : null,
		contributions: (raw.contributions as HardcoverBook['contributions']) ?? null
	};
}

/** `search.results` is an array, a JSON string, or a Typesense `{ hits: [{ document }] }`. */
export function parseResults(results: unknown): HardcoverBook[] {
	let r = results;
	if (typeof r === 'string') {
		try {
			r = JSON.parse(r);
		} catch {
			return [];
		}
	}
	let docs: unknown[] = [];
	if (Array.isArray(r)) docs = r;
	else if (r && typeof r === 'object' && Array.isArray((r as { hits?: unknown[] }).hits))
		docs = (r as { hits: { document?: unknown }[] }).hits.map((h) => h.document);
	return docs
		.map((d) => (d && typeof d === 'object' ? normalizeBook(d as Record<string, unknown>) : null))
		.filter((b): b is HardcoverBook => b !== null);
}

export const hardcover = {
	/** The account behind a token. Throws HardcoverAuthError for a bad token. */
	async me(token: string): Promise<{ id: string; username: string | null }> {
		const data = await query<{ me: unknown }>(token, 'query { me { id username } }');
		const me = (Array.isArray(data.me) ? data.me[0] : data.me) as
			{ id?: unknown; username?: string | null } | undefined;
		if (!me || me.id === undefined) throw new HardcoverAuthError();
		return { id: String(me.id), username: me.username ?? null };
	},

	async search(token: string, text: string): Promise<HardcoverBook[]> {
		const data = await query<{ search: { results: unknown } | null }>(
			token,
			`query GetBooks($query: String!, $per_page: Int!) {
				search(query: $query, query_type: "book", per_page: $per_page, page: 1) { results }
			}`,
			{ query: text, per_page: 20 }
		);
		return parseResults(data.search?.results);
	},

	async popular(token: string): Promise<HardcoverBook[]> {
		const data = await query<{ books: Record<string, unknown>[] }>(
			token,
			`query PopularBooks { books(order_by: {users_count: desc}, limit: 20) { ${BOOK_FIELDS} } }`
		);
		return (data.books ?? []).map(normalizeBook).filter((b): b is HardcoverBook => b !== null);
	},

	async book(token: string, id: string): Promise<HardcoverBook | null> {
		const n = Number(id);
		if (!Number.isInteger(n)) return null;
		const data = await query<{ books_by_pk: Record<string, unknown> | null }>(
			token,
			`query GetBook($id: Int!) { books_by_pk(id: $id) { ${BOOK_FIELDS} } }`,
			{ id: n }
		);
		return data.books_by_pk ? normalizeBook(data.books_by_pk) : null;
	},

	/** Put a book on a reading-status shelf. Returns the user_book id. */
	async setStatus(token: string, bookId: string, statusId: number): Promise<string | null> {
		const data = await query<{ insert_user_book: { id?: unknown } | null }>(
			token,
			`mutation InsertUserBook($book_id: Int!, $status_id: Int!) {
				insert_user_book(object: {book_id: $book_id, status_id: $status_id}) { id }
			}`,
			{ book_id: Number(bookId), status_id: statusId }
		);
		const id = data.insert_user_book?.id;
		return id === undefined || id === null ? null : String(id);
	}
};
