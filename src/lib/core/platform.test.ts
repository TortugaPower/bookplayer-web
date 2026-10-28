import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ PUBLIC_WEB_APP_URL: 'https://host.ts.net/' }));
vi.mock('$env/static/public', () => env);
const openUrl = vi.fn(async () => {});
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }));

const { isTauri, openExternal, webReturnBase } = await import('./platform');

// The bits of window and location these functions touch.
const win = { open: vi.fn() } as unknown as Window & Record<string, unknown>;
const loc = { origin: 'https://app.bookplayer.app', assign: vi.fn() };

beforeEach(() => {
	vi.stubGlobal('window', win);
	vi.stubGlobal('location', loc);
	env.PUBLIC_WEB_APP_URL = 'https://host.ts.net/';
});
afterEach(() => {
	delete win.__TAURI_INTERNALS__;
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});
const desktop = () => (win.__TAURI_INTERNALS__ = {});

describe('webReturnBase', () => {
	it('is this origin on the web', () => {
		expect(isTauri()).toBe(false);
		expect(webReturnBase()).toBe('https://app.bookplayer.app');
	});

	it('is the hosted web app on desktop, without the trailing slash', () => {
		desktop();
		expect(webReturnBase()).toBe('https://host.ts.net');
	});

	it('throws on desktop when the hosted web app is not configured', () => {
		desktop();
		env.PUBLIC_WEB_APP_URL = '';
		expect(() => webReturnBase()).toThrow('PUBLIC_WEB_APP_URL is not set');
	});
});

describe('openExternal', () => {
	it('navigates this page on the web', async () => {
		await openExternal('https://checkout.stripe.com/x');
		expect(loc.assign).toHaveBeenCalledWith('https://checkout.stripe.com/x');
		expect(win.open).not.toHaveBeenCalled();
	});

	it('opens a new tab on the web when asked', async () => {
		await openExternal('https://play.google.com/x', { newTab: true });
		expect(win.open).toHaveBeenCalledWith('https://play.google.com/x', '_blank', 'noopener');
		expect(loc.assign).not.toHaveBeenCalled();
	});

	it('uses the system browser on desktop', async () => {
		desktop();
		await openExternal('https://play.google.com/x', { newTab: true });
		expect(openUrl).toHaveBeenCalledWith('https://play.google.com/x');
		expect(win.open).not.toHaveBeenCalled();
	});
});
