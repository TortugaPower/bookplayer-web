import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadEvent } from '@tauri-apps/plugin-updater';

const check = vi.fn();
const relaunch = vi.fn(async () => {});
const pause = vi.fn(async () => {});
vi.mock('@tauri-apps/plugin-updater', () => ({ check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.2' }));
const invoke = vi.fn<(cmd: string) => Promise<unknown>>(async () => false);
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/core/player/engine', () => ({ player: { pause } }));

const { updates, FIRST_CHECK_MS, CHECK_EVERY_MS } = await import('./updates.svelte');

/** An update whose download reports 100 bytes in two chunks. */
function fakeUpdate(version = '0.2.0') {
	return {
		version,
		download: vi.fn(async (on?: (e: DownloadEvent) => void) => {
			on?.({ event: 'Started', data: { contentLength: 100 } });
			on?.({ event: 'Progress', data: { chunkLength: 40 } });
			on?.({ event: 'Progress', data: { chunkLength: 60 } });
			on?.({ event: 'Finished' });
		}),
		install: vi.fn(async () => {}),
		close: vi.fn(async () => {})
	};
}

beforeEach(() => {
	vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	updates.phase = 'idle';
	updates.version = null;
	updates.progress = null;
	updates.error = null;
	updates.dismissed = false;
	updates.store = false;
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	check.mockReset();
	relaunch.mockClear();
	pause.mockClear();
});

describe('updates', () => {
	it('says so when the app is current', async () => {
		check.mockResolvedValue(null);
		await updates.check();
		expect(updates.phase).toBe('current');
	});

	it('downloads a newer version and waits for the user', async () => {
		const u = fakeUpdate();
		check.mockResolvedValue(u);
		await updates.check();
		expect(updates.phase).toBe('ready');
		expect(updates.version).toBe('0.2.0');
		expect(updates.progress).toBe(1);
		expect(u.install).not.toHaveBeenCalled();
	});

	it('keeps the waiting version when nothing newer is out', async () => {
		const first = fakeUpdate('0.2.0');
		check.mockResolvedValue(first);
		await updates.check();
		const same = fakeUpdate('0.2.0');
		check.mockResolvedValue(same);
		await updates.check();
		expect(same.download).not.toHaveBeenCalled();
		expect(same.close).toHaveBeenCalledOnce();
		await updates.install();
		expect(first.install).toHaveBeenCalledOnce();
	});

	it('swaps in a newer version while one waits, and shows the prompt again', async () => {
		const first = fakeUpdate('0.2.0');
		check.mockResolvedValue(first);
		await updates.check();
		updates.dismiss();
		const newer = fakeUpdate('0.2.1');
		check.mockResolvedValue(newer);
		await updates.check();
		expect(updates.phase).toBe('ready');
		expect(updates.version).toBe('0.2.1');
		expect(updates.dismissed).toBe(false);
		expect(first.close).toHaveBeenCalledOnce();
		await updates.install();
		expect(newer.install).toHaveBeenCalledOnce();
		expect(first.install).not.toHaveBeenCalled();
	});

	it('keeps the waiting version when looking for a newer one fails', async () => {
		const first = fakeUpdate('0.2.0');
		check.mockResolvedValue(first);
		await updates.check();
		check.mockRejectedValueOnce(new Error('offline'));
		await updates.check();
		expect(updates.phase).toBe('ready');
		expect(updates.version).toBe('0.2.0');
		await updates.install();
		expect(first.install).toHaveBeenCalledOnce();
	});

	it('does not swap once installing has started', async () => {
		const first = fakeUpdate('0.2.0');
		check.mockResolvedValue(first);
		await updates.check();
		const newer = fakeUpdate('0.2.1');
		let finish!: () => void;
		newer.download = vi.fn(() => new Promise<void>((r) => (finish = r)));
		check.mockResolvedValue(newer);
		const behind = updates.check();
		await vi.waitFor(() => expect(newer.download).toHaveBeenCalled());
		const installing = updates.install();
		finish();
		await Promise.all([behind, installing]);
		expect(first.install).toHaveBeenCalledOnce();
		expect(newer.close).toHaveBeenCalledOnce();
		expect(updates.version).toBe('0.2.0');
	});

	it('installs and relaunches on request', async () => {
		const u = fakeUpdate();
		check.mockResolvedValue(u);
		await updates.check();
		await updates.install();
		expect(u.install).toHaveBeenCalledOnce();
		expect(relaunch).toHaveBeenCalledOnce();
	});

	it('pauses the book and saves its place before installing', async () => {
		const u = fakeUpdate();
		check.mockResolvedValue(u);
		await updates.check();
		// Held open: install() must wait for the save, not just call pause first.
		let saved!: () => void;
		pause.mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)));
		const installing = updates.install();
		await Promise.resolve();
		expect(pause).toHaveBeenCalledOnce();
		expect(u.install).not.toHaveBeenCalled();
		saved();
		await installing;
		expect(u.install).toHaveBeenCalledOnce();
	});

	it('reports a failed check, and can check again', async () => {
		check.mockRejectedValueOnce(new Error('offline'));
		await updates.check();
		expect(updates.phase).toBe('error');
		expect(updates.error).toBe('offline');
		check.mockResolvedValue(null);
		await updates.check();
		expect(updates.phase).toBe('current');
	});

	it('leaves a Microsoft Store install to the Store', async () => {
		vi.useFakeTimers();
		try {
			invoke.mockResolvedValueOnce(true);
			updates.start();
			await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS + CHECK_EVERY_MS);
			expect(invoke).toHaveBeenCalledWith('installed_from_store');
			expect(updates.store).toBe(true);
			await updates.check();
			expect(check).not.toHaveBeenCalled();
			expect(updates.phase).toBe('idle');
		} finally {
			vi.useRealTimers();
		}
	});

	it('does nothing on the web', async () => {
		vi.stubGlobal('window', {});
		await updates.check();
		expect(check).not.toHaveBeenCalled();
		expect(updates.phase).toBe('idle');
	});
});
