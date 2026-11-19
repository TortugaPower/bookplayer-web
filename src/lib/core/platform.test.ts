import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openUrl = vi.fn(async () => {});
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));

const { isTauri, openExternal } = await import('./platform');

// The bit of window these functions touch.
const win = { open: vi.fn() } as unknown as Window & Record<string, unknown>;

beforeEach(() => vi.stubGlobal('window', win));
afterEach(() => {
	delete win.__TAURI_INTERNALS__;
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('openExternal', () => {
	it('opens a new tab on the web', async () => {
		expect(isTauri()).toBe(false);
		await openExternal('https://pay.rev.cat/manage');
		expect(win.open).toHaveBeenCalledWith('https://pay.rev.cat/manage', '_blank', 'noopener');
		expect(openUrl).not.toHaveBeenCalled();
	});

	it('refuses anything but https', async () => {
		await expect(openExternal('javascript:alert(1)')).rejects.toThrow('non-https');
		await expect(openExternal('http://example.com')).rejects.toThrow('non-https');
		expect(win.open).not.toHaveBeenCalled();
		expect(openUrl).not.toHaveBeenCalled();
	});

	it('uses the system browser on desktop', async () => {
		win.__TAURI_INTERNALS__ = {};
		await openExternal('https://play.google.com/x');
		expect(openUrl).toHaveBeenCalledWith('https://play.google.com/x');
		expect(win.open).not.toHaveBeenCalled();
	});
});
