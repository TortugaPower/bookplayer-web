import { beforeEach, describe, expect, it, vi } from 'vitest';

// A fake app data folder: what reaches Rust is each writeFile call and each read.
const disk = new Map<string, Uint8Array>();
const writes: { path: string; bytes: number; append: boolean }[] = [];

vi.mock('@tauri-apps/api/core', () => ({
	convertFileSrc: (p: string, protocol = 'asset') =>
		`${protocol}://localhost/${encodeURIComponent(p)}`
}));
vi.mock('@tauri-apps/api/path', () => ({
	appDataDir: async () => '/data',
	join: async (...p: string[]) => p.join('/')
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
	BaseDirectory: { AppData: 1 },
	SeekMode: { Start: 0 },
	mkdir: async () => {},
	exists: async (p: string) => disk.has(p),
	remove: async (p: string) => void disk.delete(p),
	stat: async (p: string) => {
		const f = disk.get(p);
		if (!f) throw new Error('missing');
		return { size: f.length };
	},
	writeFile: async (p: string, data: Uint8Array, opts: { append?: boolean }) => {
		writes.push({ path: p, bytes: data.length, append: !!opts.append });
		const before = opts.append ? (disk.get(p) ?? new Uint8Array()) : new Uint8Array();
		const next = new Uint8Array(before.length + data.length);
		next.set(before);
		next.set(data, before.length);
		disk.set(p, next);
	},
	open: async (p: string) => {
		const f = disk.get(p)!;
		let pos = 0;
		return {
			seek: async (n: number) => (pos = n),
			// Like the plugin: at most what's asked, null at the end.
			read: async (buf: Uint8Array) => {
				const n = Math.min(buf.length, f.length - pos, 1000);
				if (n <= 0) return null;
				buf.set(f.subarray(pos, pos + n));
				pos += n;
				return n;
			},
			close: async () => {}
		};
	}
}));

const { createTauriFiles } = await import('./tauri-files');
const MiB = 1024 * 1024;

function streamOf(total: number, chunk: number): ReadableStream<Uint8Array> {
	let sent = 0;
	return new ReadableStream({
		pull(c) {
			if (sent >= total) return c.close();
			const n = Math.min(chunk, total - sent);
			c.enqueue(Uint8Array.from({ length: n }, (_, i) => (sent + i) % 256));
			sent += n;
		}
	});
}

beforeEach(() => {
	disk.clear();
	writes.length = 0;
});

describe('desktop file store', () => {
	it('writes a stream in 8 MB appends, never the whole file at once', async () => {
		const files = createTauriFiles();
		const n = await files.writeStream('book', streamOf(20 * MiB, 64 * 1024));
		expect(n).toBe(20 * MiB);
		expect(writes.map((w) => [w.bytes, w.append])).toEqual([
			[8 * MiB, false],
			[8 * MiB, true],
			[4 * MiB, true]
		]);
		expect(disk.get('processed/book')!.length).toBe(20 * MiB);
	});

	it('writes an empty stream as an empty file', async () => {
		await createTauriFiles().writeStream('empty', streamOf(0, 1));
		expect(disk.get('processed/empty')!.length).toBe(0);
	});

	it('reads a range without reading the rest', async () => {
		const files = createTauriFiles();
		await files.writeStream('book', streamOf(3 * MiB, MiB));
		const stored = (await files.open('book'))!;
		expect(stored.size).toBe(3 * MiB);
		const part = new Uint8Array(await (await stored.slice(MiB - 2, MiB + 2500)).arrayBuffer());
		expect(part).toEqual(disk.get('processed/book')!.slice(MiB - 2, MiB + 2500));
		expect(await files.open('missing')).toBeNull();
	});
});

describe('playbackUrl', () => {
	it('serves through media:// with the type the name gives', async () => {
		const files = createTauriFiles();
		disk.set('processed/book-1', new Uint8Array(4));
		expect(await files.playbackUrl('book-1', 'Book.m4b')).toBe(
			'media://localhost/book-1?type=audio%2Fmp4'
		);
		expect(await files.playbackUrl('book-1', 'notes.xyz')).toBe('media://localhost/book-1');
		expect(await files.playbackUrl('missing', 'Book.m4b')).toBeNull();
	});
});
