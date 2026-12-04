import { beforeEach, describe, expect, it, vi } from 'vitest';

const copyIntoStore = vi.fn();
const del = vi.fn();
const importStored = vi.fn();

vi.mock('../storage/tauri-files', () => ({ copyIntoStore }));
vi.mock('../storage/files', () => ({ getFiles: async () => ({ delete: del }) }));
vi.mock('./import', () => ({ importStored }));

const { importDiskFiles } = await import('./desktop-import');

const disk = (name: string) => ({ name, size: 1, path: `/books/${name}` });

describe('importDiskFiles', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		importStored.mockResolvedValue({ imported: [], duplicates: [], skipped: [] });
	});

	it('imports in natural order and deletes every copy afterwards', async () => {
		copyIntoStore.mockResolvedValue(undefined);
		await importDiskFiles([disk('Chapter 10.mp3'), disk('Chapter 2.mp3')], null, {
			kind: 'current'
		} as never);
		const names = importStored.mock.calls[0][0].map((s: { name: string }) => s.name);
		expect(names).toEqual(['Chapter 2.mp3', 'Chapter 10.mp3']);
		expect(del).toHaveBeenCalledTimes(2);
	});

	it('skips a file that fails to copy and still deletes its partial copy', async () => {
		copyIntoStore.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disk full'));
		const result = await importDiskFiles([disk('a.mp3'), disk('b.mp3')], null, {
			kind: 'current'
		} as never);
		expect(importStored.mock.calls[0][0].map((s: { name: string }) => s.name)).toEqual(['a.mp3']);
		expect(result.skipped).toEqual(['b.mp3']);
		expect(del).toHaveBeenCalledTimes(2);
	});
});
