import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type ExternalResource, type LibraryItem, type SyncTask } from '../types';

// What importing a server book queues, in order.
const calls: string[] = [];
const rows = new Map<string, LibraryItem>();
const links: ExternalResource[] = [];
const stored = new Map<string, number>();

vi.mock('$env/static/public', () => ({
	PUBLIC_API_BASE_URL: '',
	PUBLIC_WEB_APP_URL: '',
	PUBLIC_REVENUECAT_API_KEY: ''
}));
vi.mock('../db', () => ({ getStore: async () => ({ getAll: async () => links }) }));
vi.mock('../auth/session', () => ({
	loadAccount: async () => ({ id: 'a1', email: 'a@b.c', tier: Tier.LITE, revenuecatId: null })
}));
vi.mock('../sync/outbox', () => ({ enqueue: vi.fn() }));
vi.mock('../sync/engine', () => ({
	queueUploadMetadata: async (i: LibraryItem) => void calls.push(`register:${i.title}`),
	queueDelete: async (items: LibraryItem[]) =>
		void calls.push(`delete:${items.map((i) => i.title).join(',')}`)
}));
vi.mock('../library/audio', () => ({ audioDelete: async () => {} }));
vi.mock('../library/repository', () => ({
	getItem: async (id: string) => rows.get(id),
	getItemByPath: async (p: string) => [...rows.values()].find((r) => r.relativePath === p),
	childrenOf: async (p: string) =>
		[...rows.values()].filter((r) => r.relativePath.startsWith(p + '/')),
	nextOrderRank: async () => 0,
	putItem: async (i: LibraryItem) => void rows.set(i.uuid, i),
	putChapters: async () => {},
	putArtwork: async () => {},
	deleteItemDeep: async (id: string) => {
		const gone = [...rows.values()].filter((r) => r.uuid === id || r.parentFolderUuid === id);
		for (const r of gone) rows.delete(r.uuid);
		return gone;
	}
}));
const importStored = vi.fn(async (list: { key: string; name: string }[], folder: LibraryItem) => {
	calls.push(`import:${list.map((l) => l.name).join(',')} into ${folder?.title ?? 'root'}`);
	for (const l of list) stored.delete(l.key);
	// Each file becomes a book under the folder, as the real import does.
	const imported = list.map((l, i) => {
		const row = {
			uuid: `${folder?.uuid ?? 'root'}-${i}`,
			title: l.name,
			type: ItemType.BOOK,
			parentFolderUuid: folder?.uuid ?? null,
			relativePath: `${folder?.relativePath ?? ''}/${l.name}`
		} as LibraryItem;
		rows.set(row.uuid, row);
		return row;
	});
	return { imported, duplicates: [] as string[], skipped: [] as string[] };
});
vi.mock('../library/import', () => ({ importStored }));
/** Set to stand in for the desktop's native download. */
let downloadInto: ((key: string, url: string) => Promise<unknown>) | undefined;
vi.mock('../storage/files', () => ({
	getFiles: async () => ({
		downloadInto,
		writeStream: async (key: string, body: ReadableStream<Uint8Array>) => {
			let n = 0;
			for await (const c of body as unknown as AsyncIterable<Uint8Array>) n += c.byteLength;
			stored.set(key, n);
			return n;
		},
		delete: async (key: string) => void stored.delete(key),
		deleteTree: async (dir: string) => void calls.push(`clear:${dir}`)
	})
}));
const appFetch = vi.fn();
vi.mock('../net', () => ({ appFetch }));
vi.mock('./external', () => ({
	saveResource: async (r: Omit<ExternalResource, 'id'>) => {
		links.push({ ...r, id: String(links.length) } as ExternalResource);
		calls.push(`link:${rows.get(r.libraryItemUuid)?.title}`);
	},
	resourcesOf: async (uuid: string) => links.filter((l) => l.libraryItemUuid === uuid)
}));
vi.mock('./hardcover-sync', () => ({ queueAutoMatch: async () => {} }));

// An Audiobookshelf book of two files, one per disc.
const FILES = [
	{ path: 'api/items/abs1/file/11', name: 'Disc 1/01.mp3', duration: 100 },
	{ path: 'api/items/abs1/file/12', name: 'Disc 2/01.mp3', duration: 200 }
];
const streamFiles = vi.fn<(auth: { url: string }) => Promise<typeof FILES>>(async () => FILES);
const reportProgress = vi.fn<(auth: { url: string }) => Promise<void>>(async () => undefined);
vi.mock('./media-servers', () => ({
	SessionExpiredError: class extends Error {},
	ServerHttpError: class extends Error {
		constructor(
			readonly status: number,
			message: string
		) {
			super(message);
		}
	},
	UnreachableError: class extends Error {},
	clientFor: () => ({
		importInfo: async (_: unknown, ids: string[]) =>
			Object.fromEntries(ids.map((id) => [id, { ext: 'mp3', files: id === 'abs1' ? FILES : [] }])),
		streamFiles,
		fileUrl: (auth: { url: string }, path: string) => `${auth.url}${path}?token=t`,
		fileRequest: (auth: { token: string }, path: string) => ({
			url: `https://abs/${path}`,
			headers: { Authorization: auth.token }
		}),
		downloadRequest: (auth: { token: string }, id: string) => ({
			url: `https://abs/${id}/download`,
			headers: { Authorization: auth.token }
		}),
		reportProgress,
		mediaUrl: (_: unknown, id: string) => `https://abs/${id}/download?token=t`
	})
}));
const markExpired = vi.fn();
type Auth = { url: string; token: string | null; headers: object };
const serverAuth = vi.fn<(c: { id: string }) => Promise<Auth>>(async () => ({
	url: 'https://abs/',
	token: 't',
	headers: {}
}));
const serversForResource = vi.fn(async () => ({
	servers: [{ id: 's1', kind: 'audiobookshelf', name: 'Home' }],
	known: true
}));
vi.mock('./servers', () => ({
	hostIdFor: () => 'host',
	isServerKind: () => true,
	markExpired,
	serverAuth,
	serversForResource,
	serverHeaders: async () => ({})
}));

const {
	clearStaleDownloads,
	downloadBooks,
	runServerTask,
	streamBooks,
	streamSourceFor,
	streamingLink
} = await import('./media-sync');
const { ServerHttpError, SessionExpiredError, UnreachableError } = await import('./media-servers');

const server = { id: 's1', kind: 'audiobookshelf' } as never;
const book = (id: string, title: string) =>
	({ id, title, author: 'Herbert', duration: 300 }) as never;
const audio = (bytes = 10) =>
	new Response(new Uint8Array(bytes), { headers: { 'content-type': 'audio/mpeg' } });

beforeEach(() => {
	calls.length = 0;
	rows.clear();
	links.length = 0;
	stored.clear();
	appFetch.mockReset();
	importStored.mockClear();
	downloadInto = undefined;
});

describe('streaming a server book', () => {
	it('registers a single-file book before queueing its link', async () => {
		const r = await streamBooks(server, [book('j1', 'Dune')]);
		expect(r.added).toHaveLength(1);
		expect(calls).toEqual(['register:Dune', 'link:Dune']);
	});

	it('streams a book of several files as a volume with one book per file, like the phone apps', async () => {
		const r = await streamBooks(server, [book('abs1', 'Dune: Part 1')]);
		const volume = r.added[0];
		expect(volume.type).toBe(ItemType.BOUND);
		expect(volume.relativePath).toBe('Dune_ Part 1');
		expect(volume.duration).toBe(300);
		const parts = [...rows.values()].filter((i) => i.parentFolderUuid === volume.uuid);
		expect(parts.map((p) => p.relativePath)).toEqual([
			'Dune_ Part 1/Disc 1 - 01.mp3',
			'Dune_ Part 1/Disc 2 - 01.mp3'
		]);
		// The volume first, so the server files its books under it; the link last, on the volume.
		expect(calls).toEqual([
			'register:Dune: Part 1',
			'register:Disc 1 - 01',
			'register:Disc 2 - 01',
			'link:Dune: Part 1'
		]);
	});

	it("plays a volume's book from its own file, found through the volume's link", async () => {
		const r = await streamBooks(server, [book('abs1', 'Dune')]);
		const second = [...rows.values()].find((i) => i.orderRank === 1 && i.type === ItemType.BOOK)!;
		expect(await streamSourceFor(second)).toEqual({
			kind: 'url',
			url: 'https://abs/api/items/abs1/file/12?token=t',
			server: { id: 's1', name: 'Home' }
		});
		// The volume itself has no file to play.
		expect((await streamSourceFor(r.added[0])).kind).toBe('missing');
	});
});

describe('a book whose server refused its sign-in', () => {
	it('asks to sign in again to that server, and marks it expired', async () => {
		const single = (await streamBooks(server, [book('j7', 'Dune')])).added[0];
		streamFiles.mockRejectedValueOnce(new SessionExpiredError());
		expect(await streamSourceFor(single)).toEqual({
			kind: 'expired',
			server: { id: 's1', name: 'Home' }
		});
		expect(markExpired).toHaveBeenCalledWith('s1');
	});

	it('a 403 is this account not being allowed to open it: refused, and the sign-in stands', async () => {
		const single = (await streamBooks(server, [book('j9', 'Dune')])).added[0];
		markExpired.mockClear();
		streamFiles.mockRejectedValueOnce(new ServerHttpError(403, 'HTTP 403'));
		expect(await streamSourceFor(single)).toEqual({
			kind: 'refused',
			status: 403
		});
		expect(markExpired).not.toHaveBeenCalled();
	});

	it('asks to sign in again when the session ended while renewing its token', async () => {
		const single = (await streamBooks(server, [book('j11', 'Dune')])).added[0];
		serverAuth.mockResolvedValueOnce({ url: 'https://abs/', token: null, headers: {} });
		expect(await streamSourceFor(single)).toMatchObject({ kind: 'expired' });
	});

	it("doesn't ask when the server is only away with an expired token", async () => {
		const single = (await streamBooks(server, [book('j10', 'Dune')])).added[0];
		markExpired.mockClear();
		streamFiles.mockClear();
		serverAuth.mockRejectedValueOnce(new UnreachableError('https://abs/'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await streamSourceFor(single)).toEqual({ kind: 'missing', provider: 'audiobookshelf' });
		expect(markExpired).not.toHaveBeenCalled();
		// Nor is it asked twice: the cloud copy is waiting.
		expect(streamFiles).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("isn't asked again in the same play once it couldn't be reached", async () => {
		const books = [book('j12', 'Dune'), book('j13', 'Emma'), book('j14', 'Ubik')];
		const [first, second, third] = (await streamBooks(server, books)).added;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		streamFiles.mockClear();
		streamFiles.mockRejectedValueOnce(new UnreachableError('https://abs/'));
		const away = new Set<string>();
		for (const file of [first, second])
			expect(await streamSourceFor(file, away)).toMatchObject({ kind: 'missing' });
		expect(streamFiles).toHaveBeenCalledTimes(1);
		// The next play asks, and finds it back.
		await streamSourceFor(second, new Set());
		expect(streamFiles).toHaveBeenCalledTimes(2);

		// One that answers, if only to refuse, is there.
		streamFiles.mockRejectedValueOnce(new ServerHttpError(502, 'HTTP 502'));
		const answered = new Set<string>();
		await streamSourceFor(third, answered);
		expect(answered.size).toBe(0);
		warn.mockRestore();
	});

	it('a server not saved here is still missing', async () => {
		const single = (await streamBooks(server, [book('j8', 'Dune')])).added[0];
		serversForResource.mockResolvedValueOnce({ servers: [], known: false });
		expect(await streamSourceFor(single)).toEqual({ kind: 'missing', provider: 'audiobookshelf' });
	});
});

describe("an Audiobookshelf book whose own server isn't here", () => {
	const abs = (id: string, name: string) => ({ id, kind: 'audiobookshelf', name });
	const notHere = () => Promise.reject(new ServerHttpError(404, 'HTTP 404'));
	/** What each of the two servers answers, by its id. */
	let answers: Record<string, () => Promise<typeof FILES>>;
	const asked: string[] = [];
	let warn: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		asked.length = 0;
		markExpired.mockClear();
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		serversForResource.mockResolvedValue({
			servers: [abs('home', 'Home'), abs('friend', "Ana's")],
			known: false
		});
		serverAuth.mockImplementation(async (c) => ({
			url: `https://${c.id}/`,
			token: 't',
			headers: {}
		}));
		streamFiles.mockImplementation((auth) => {
			const id = new URL(auth.url).hostname;
			asked.push(id);
			return answers[id]();
		});
	});
	afterEach(() => {
		warn.mockRestore();
		serversForResource.mockResolvedValue({ servers: [abs('s1', 'Home')], known: true });
		serverAuth.mockImplementation(async () => ({ url: 'https://abs/', token: 't', headers: {} }));
		streamFiles.mockImplementation(async () => FILES);
	});

	it('plays from the one that has it, without waiting for one that is away', async () => {
		answers = { home: () => new Promise(() => {}), friend: async () => [FILES[0]] };
		const single = (await streamBooks(server, [book('m1', 'Dune')])).added[0];
		expect(await streamSourceFor(single)).toEqual({
			kind: 'url',
			url: 'https://friend/api/items/abs1/file/11?token=t',
			server: { id: 'friend', name: "Ana's" }
		});
		// By the host of its link: a Jellyfin book is asked for nowhere else.
		expect(serversForResource).toHaveBeenLastCalledWith(
			expect.objectContaining({ hostId: 'host' })
		);
	});

	it("plays from the one that has it when another's sign-in ended, whose answer comes first", async () => {
		answers = {
			home: () => Promise.reject(new SessionExpiredError()),
			friend: () => new Promise((resolve) => setTimeout(() => resolve([FILES[0]]), 20))
		};
		const single = (await streamBooks(server, [book('m2', 'Dune')])).added[0];
		expect(await streamSourceFor(single)).toMatchObject({ kind: 'url', server: { id: 'friend' } });
	});

	it('asks only that one for the next book of a volume', async () => {
		answers = { home: notHere, friend: async () => FILES };
		const volume = (await streamBooks(server, [book('abs1', 'Dune: Part 2')])).added[0];
		const parts = [...rows.values()].filter((i) => i.parentFolderUuid === volume.uuid);
		for (const part of parts)
			expect(await streamSourceFor(part)).toMatchObject({ server: { id: 'friend' } });
		expect(asked).toEqual(['home', 'friend']);
	});

	it('is missing when none has it, and asks to sign in to one that may', async () => {
		answers = { home: notHere, friend: notHere };
		const single = (await streamBooks(server, [book('m3', 'Dune')])).added[0];
		expect(await streamSourceFor(single)).toEqual({ kind: 'missing', provider: 'audiobookshelf' });
		answers.friend = () => Promise.reject(new SessionExpiredError());
		expect(await streamSourceFor(single)).toMatchObject({
			kind: 'expired',
			server: { id: 'friend' }
		});
		expect(markExpired.mock.calls).toEqual([['friend']]);
	});

	it('asks every one again while none has answered yet', async () => {
		let [answer, renewed] = [() => {}, () => {}];
		const home = new Promise<void>((resolve) => (answer = resolve)).then(notHere);
		home.catch(() => {});
		answers = { home: () => home, friend: async () => [FILES[0]] };
		const single = (await streamBooks(server, [book('m4', 'Dune')])).added[0];
		// The friend's token is being renewed when the book is pressed a second time.
		const renewal = new Promise<void>((resolve) => (renewed = resolve));
		serverAuth.mockImplementation(async (c) => {
			if (c.id === 'friend') await renewal;
			return { url: `https://${c.id}/`, token: 't', headers: {} };
		});
		const first = streamSourceFor(single);
		await vi.waitFor(() => expect(asked).toEqual(['home']));
		const second = streamSourceFor(single);
		await new Promise((r) => setTimeout(r));
		answer();
		renewed();
		for (const press of [first, second]) expect(await press).toMatchObject({ kind: 'url' });
	});

	describe('its place', () => {
		const task = {
			payload: { providerName: 'audiobookshelf', providerId: 'm1', currentTime: 10 }
		} as unknown as SyncTask;
		/** Each server's answer to the place, by its id. */
		function taken(by: Record<string, () => Promise<void>>) {
			reportProgress.mockClear();
			reportProgress.mockImplementation((auth) => by[new URL(auth.url).hostname]());
		}
		const away = () => Promise.reject(new UnreachableError('home'));
		afterEach(() => void reportProgress.mockImplementation(async () => undefined));

		it('reaches the one that has it, whatever the one before says', async () => {
			const signedOut = () => Promise.reject(new SessionExpiredError());
			for (const home of [notHere, signedOut, away]) {
				taken({ home: home as () => Promise<void>, friend: async () => undefined });
				await expect(runServerTask(task)).resolves.toBeUndefined();
				expect(reportProgress).toHaveBeenCalledTimes(2);
			}
			expect(markExpired.mock.calls).toEqual([['home']]);
		});

		it('is written once: the other may be another person on the same server', async () => {
			taken({ home: async () => undefined, friend: async () => undefined });
			await runServerTask(task);
			expect(reportProgress.mock.calls.map(([auth]) => auth.url)).toEqual(['https://home/']);
		});

		it('waits for one that is away only when one of them is known to have it', async () => {
			taken({ home: away, friend: notHere as unknown as () => Promise<void> });
			await expect(runServerTask(task)).resolves.toBeUndefined();
			const servers = [abs('home', 'Home'), abs('friend', "Ana's")];
			serversForResource.mockResolvedValue({ servers, known: true });
			await expect(runServerTask(task)).rejects.toBeInstanceOf(UnreachableError);
		});
	});
});

describe("the server a book's cover names", () => {
	it('is the link of a streamed book, and of a volume for it and its books', async () => {
		const single = (await streamBooks(server, [book('j1', 'Dune')])).added[0];
		expect((await streamingLink(single))?.providerName).toBe('audiobookshelf');
		const volume = (await streamBooks(server, [book('abs1', 'Dune: Part 1')])).added[0];
		const part = [...rows.values()].find((i) => i.parentFolderUuid === volume.uuid)!;
		expect((await streamingLink(volume))?.providerId).toBe('abs1');
		expect((await streamingLink(part))?.providerId).toBe('abs1');
	});

	it('is none for a book with no server link', async () => {
		const plain = { uuid: 'p', relativePath: 'p.m4b', type: ItemType.BOOK } as LibraryItem;
		expect(await streamingLink(plain)).toBeNull();
	});
});

describe('downloading a server book', () => {
	it('gives each file a token that is current when it starts: a long download outlives one', async () => {
		let n = 0;
		serverAuth.mockImplementation(async () => ({
			url: 'https://abs/',
			token: `t${++n}`,
			headers: {}
		}));
		appFetch.mockImplementation(async () => audio());
		await downloadBooks(server, [book('abs1', 'Dune'), book('j1', 'Emma'), book('j2', 'Ubik')]);
		serverAuth.mockImplementation(async () => ({ url: 'https://abs/', token: 't', headers: {} }));
		const tokens = appFetch.mock.calls.map(([, init]) => init.headers.Authorization);
		expect(tokens).toHaveLength(4);
		expect(new Set(tokens).size).toBe(4);
	});

	it('a book this user may not download (403) fails alone, and the sign-in stands', async () => {
		markExpired.mockClear();
		appFetch
			.mockResolvedValueOnce(new Response(null, { status: 403 }))
			.mockResolvedValueOnce(audio());
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const r = await downloadBooks(server, [book('j1', 'Dune'), book('j2', 'Emma')]);
		expect(r.failed).toEqual(['Dune']);
		expect(r.added).toHaveLength(1);
		expect(markExpired).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it('signed out (401) stops the batch and marks the server expired', async () => {
		markExpired.mockClear();
		appFetch.mockResolvedValue(new Response(null, { status: 401 }));
		await expect(downloadBooks(server, [book('j1', 'Dune')])).rejects.toBeInstanceOf(
			SessionExpiredError
		);
		expect(markExpired).toHaveBeenCalledWith('s1');
	});

	it('downloads each file of a multi-file book and imports them into one volume', async () => {
		appFetch.mockImplementation(async () => audio());
		const r = await downloadBooks(server, [book('abs1', 'Dune')]);
		expect(appFetch.mock.calls.map(([url]) => url)).toEqual([
			'https://abs/api/items/abs1/file/11',
			'https://abs/api/items/abs1/file/12'
		]);
		expect(r.added[0].type).toBe(ItemType.BOUND);
		expect(calls).toEqual([
			'register:Dune',
			'import:Disc 1 - 01.mp3,Disc 2 - 01.mp3 into Dune',
			'link:Dune'
		]);
		expect(links[0].syncStatus).toBe('synced');
	});

	it('adds nothing and keeps no files when one of the files fails', async () => {
		appFetch
			.mockImplementationOnce(async () => audio())
			.mockImplementationOnce(async () => new Response('gone', { status: 500 }));
		const r = await downloadBooks(server, [book('abs1', 'Dune')]);
		expect(r.failed).toEqual(['Dune']);
		expect(importStored).not.toHaveBeenCalled();
		expect(rows.size).toBe(0);
		expect(stored.size).toBe(0);
	});

	it('skips a multi-file book already downloaded, instead of fetching every file again', async () => {
		appFetch.mockImplementation(async () => audio());
		await downloadBooks(server, [book('abs1', 'Dune')]);
		appFetch.mockClear();
		const again = await downloadBooks(server, [book('abs1', 'Dune')]);
		expect(again.skipped).toBe(1);
		expect(again.added).toHaveLength(0);
		expect(appFetch).not.toHaveBeenCalled();
	});

	it('undoes a volume when not every file could be stored', async () => {
		appFetch.mockImplementation(async () => audio());
		importStored.mockImplementationOnce(async (list) => {
			for (const l of list) stored.delete(l.key);
			return { imported: [], duplicates: [], skipped: list.map((l) => l.name) };
		});
		const r = await downloadBooks(server, [book('abs1', 'Dune')]);
		expect(r.failed).toEqual(['Dune']);
		expect(r.added).toHaveLength(0);
		expect(rows.size).toBe(0);
		expect(links).toHaveLength(0);
		// Registered with the server first, so removed there too.
		expect(calls).toContain('delete:Dune');
	});

	it('refuses a zip without keeping it', async () => {
		const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0]);
		appFetch.mockImplementation(
			async () => new Response(zip, { headers: { 'content-type': 'application/octet-stream' } })
		);
		const r = await downloadBooks(server, [book('j1', 'Dune')]);
		expect(r.failed).toEqual(['Dune (several files)']);
		expect(stored.size).toBe(0);
	});
});

describe('downloading on desktop', () => {
	const native = (head: number[], status = 200) =>
		vi.fn(async (key: string) => {
			if (status === 200) stored.set(key, 10);
			return { status, contentType: 'audio/mpeg', head: Uint8Array.from(head), written: 10 };
		});

	it('writes each file natively, never through the page', async () => {
		downloadInto = native([0x49, 0x44, 0x33, 4]);
		const r = await downloadBooks(server, [book('abs1', 'Dune')]);
		expect(appFetch).not.toHaveBeenCalled();
		expect((downloadInto as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1])).toEqual([
			'https://abs/api/items/abs1/file/11',
			'https://abs/api/items/abs1/file/12'
		]);
		expect(r.added[0].type).toBe(ItemType.BOUND);
	});

	it('refuses a zip it wrote, without keeping it', async () => {
		downloadInto = native([0x50, 0x4b, 3, 4]);
		const r = await downloadBooks(server, [book('j1', 'Dune')]);
		expect(r.failed).toEqual(['Dune (several files)']);
		expect(stored.size).toBe(0);
	});

	it("reports this device's own failure as itself, not as the server being unreachable", async () => {
		downloadInto = vi.fn(async () => {
			throw 'io: No space left on device (os error 28)';
		});
		const r = await downloadBooks(server, [book('j1', 'Dune')]);
		expect(r.failed).toEqual(['Dune']);
		expect(stored.size).toBe(0);
	});

	it("a 403 is one book this user can't have; a 401 is being signed out", async () => {
		markExpired.mockClear();
		downloadInto = native([], 403);
		const r = await downloadBooks(server, [book('j1', 'Dune'), book('j2', 'Emma')]);
		expect(r.failed).toEqual(['Dune', 'Emma']);
		expect(markExpired).not.toHaveBeenCalled();
		downloadInto = native([], 401);
		await expect(downloadBooks(server, [book('j1', 'Dune')])).rejects.toBeInstanceOf(
			SessionExpiredError
		);
		expect(markExpired).toHaveBeenCalledWith('s1');
	});

	it('fails a book the server refuses, writing nothing', async () => {
		downloadInto = native([], 500);
		const r = await downloadBooks(server, [book('j1', 'Dune')]);
		expect(r.failed).toEqual(['Dune']);
		expect(stored.size).toBe(0);
	});
});

describe('sending the place to the server', () => {
	const task = {
		payload: { providerName: 'audiobookshelf', providerId: 'abs1', currentTime: 10 }
	} as unknown as SyncTask;

	it("gives up on a book this user can't open (403), or it would hold up every other one", async () => {
		markExpired.mockClear();
		reportProgress.mockRejectedValueOnce(new ServerHttpError(403, 'HTTP 403'));
		await expect(runServerTask(task)).resolves.toBeUndefined();
		expect(markExpired).not.toHaveBeenCalled();
	});

	it('tries again later when the server is away with an expired token, or restarting', async () => {
		serverAuth.mockRejectedValueOnce(new UnreachableError('https://abs/'));
		await expect(runServerTask(task)).rejects.toBeInstanceOf(UnreachableError);
		reportProgress.mockRejectedValueOnce(new ServerHttpError(502, 'HTTP 502'));
		await expect(runServerTask(task)).rejects.toMatchObject({ status: 502 });
	});

	it('marks the server when it was signed out', async () => {
		reportProgress.mockRejectedValueOnce(new SessionExpiredError());
		await expect(runServerTask(task)).resolves.toBeUndefined();
		expect(markExpired).toHaveBeenCalledWith('s1');
	});
});

describe('downloads an interrupted session left behind', () => {
	it('are cleared, but never while a download is running', async () => {
		await clearStaleDownloads();
		expect(calls).toEqual(['clear:downloads']);

		// A download in progress (here or in another tab) holds the lock.
		calls.length = 0;
		let finish!: (r: Response) => void;
		appFetch.mockImplementation(() => new Promise<Response>((r) => (finish = r)));
		const running = downloadBooks(server, [book('j1', 'Dune')]);
		await vi.waitFor(() => expect(appFetch).toHaveBeenCalled());
		await clearStaleDownloads();
		expect(calls).not.toContain('clear:downloads');
		finish(audio());
		await running;
	});
});
