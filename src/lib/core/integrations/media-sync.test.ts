import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ItemType, Tier, type ExternalResource, type LibraryItem } from '../types';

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
const streamFiles = vi.fn(async () => FILES);
vi.mock('./media-servers', () => ({
	SessionExpiredError: class extends Error {
		constructor(readonly status = 401) {
			super('SESSION_EXPIRED');
		}
	},
	ServerHttpError: class extends Error {},
	UnreachableError: class extends Error {},
	clientFor: () => ({
		importInfo: async (_: unknown, ids: string[]) =>
			Object.fromEntries(ids.map((id) => [id, { ext: 'mp3', files: id === 'abs1' ? FILES : [] }])),
		streamFiles,
		fileUrl: (_: unknown, path: string) => `https://abs/${path}?token=t`,
		fileRequest: (_: unknown, path: string) => ({ url: `https://abs/${path}`, headers: {} }),
		downloadRequest: (_: unknown, id: string) => ({
			url: `https://abs/${id}/download`,
			headers: {}
		}),
		mediaUrl: (_: unknown, id: string) => `https://abs/${id}/download?token=t`
	})
}));
const markExpired = vi.fn();
const serverForResource = vi.fn(async () => ({ id: 's1', kind: 'audiobookshelf' }) as unknown);
vi.mock('./servers', () => ({
	hostIdFor: () => 'host',
	isServerKind: () => true,
	markExpired,
	serverAuth: async () => ({ url: 'https://abs/', token: 't', headers: {} }),
	serverForResource
}));

const { clearStaleDownloads, downloadBooks, streamBooks, streamSourceFor, streamingLink } =
	await import('./media-sync');
const { SessionExpiredError } = await import('./media-servers');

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
			provider: 'audiobookshelf',
			serverId: 's1'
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
			provider: 'audiobookshelf',
			serverId: 's1'
		});
		expect(markExpired).toHaveBeenCalledWith('s1');
	});

	it('a 403 is this account not being allowed to open it: refused, and the sign-in stands', async () => {
		const single = (await streamBooks(server, [book('j9', 'Dune')])).added[0];
		markExpired.mockClear();
		streamFiles.mockRejectedValueOnce(Object.assign(new SessionExpiredError(), { status: 403 }));
		expect(await streamSourceFor(single)).toEqual({
			kind: 'refused',
			provider: 'audiobookshelf',
			status: 403
		});
		expect(markExpired).not.toHaveBeenCalled();
	});

	it('a server not saved here is still missing', async () => {
		const single = (await streamBooks(server, [book('j8', 'Dune')])).added[0];
		serverForResource.mockResolvedValueOnce(null);
		expect(await streamSourceFor(single)).toEqual({ kind: 'missing', provider: 'audiobookshelf' });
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
		await expect(downloadBooks(server, [book('j1', 'Dune')])).rejects.toMatchObject({
			status: 401
		});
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

	it('fails a book the server refuses, writing nothing', async () => {
		downloadInto = native([], 500);
		const r = await downloadBooks(server, [book('j1', 'Dune')]);
		expect(r.failed).toEqual(['Dune']);
		expect(stored.size).toBe(0);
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
