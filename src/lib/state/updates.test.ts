import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadEvent } from '@tauri-apps/plugin-updater';

const check = vi.fn();
const relaunch = vi.fn(async () => {});
const pause = vi.fn(async () => {});
vi.mock('@tauri-apps/plugin-updater', () => ({ check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.2' }));
vi.mock('$lib/core/player/engine', () => ({ player: { pause } }));

const { updates } = await import('./updates.svelte');

/** An update whose download reports 100 bytes in two chunks. */
function fakeUpdate(version = '0.2.0') {
	return {
		version,
		download: vi.fn(async (on: (e: DownloadEvent) => void) => {
			on({ event: 'Started', data: { contentLength: 100 } });
			on({ event: 'Progress', data: { chunkLength: 40 } });
			on({ event: 'Progress', data: { chunkLength: 60 } });
			on({ event: 'Finished' });
		}),
		install: vi.fn(async () => {})
	};
}

beforeEach(() => {
	vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	updates.phase = 'idle';
	updates.version = null;
	updates.progress = null;
	updates.error = null;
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

	it('does not check again while a version is waiting', async () => {
		check.mockResolvedValue(fakeUpdate());
		await updates.check();
		await updates.check();
		expect(check).toHaveBeenCalledTimes(1);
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
		await updates.install();
		expect(pause).toHaveBeenCalledOnce();
		expect(pause.mock.invocationCallOrder[0]).toBeLessThan(u.install.mock.invocationCallOrder[0]);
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

	it('does nothing on the web', async () => {
		vi.stubGlobal('window', {});
		await updates.check();
		expect(check).not.toHaveBeenCalled();
		expect(updates.phase).toBe('idle');
	});
});
