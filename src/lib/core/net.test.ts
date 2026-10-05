import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/static/public', () => ({ PUBLIC_WEB_APP_URL: 'https://host.ts.net/' }));
const platform = { tauri: false };
vi.mock('./platform', () => ({ isTauri: () => platform.tauri }));

const { resolveApiBase } = await import('./net');

afterEach(() => {
	platform.tauri = false;
});

describe('resolveApiBase', () => {
	it('keeps absolute bases and trims the trailing slash', () => {
		expect(resolveApiBase('https://api.example.com/v1/')).toBe('https://api.example.com/v1');
		platform.tauri = true;
		expect(resolveApiBase('https://api.example.com/v1')).toBe('https://api.example.com/v1');
	});

	it('leaves a relative base alone in the browser (the dev server proxies it)', () => {
		expect(resolveApiBase('/api/v1')).toBe('/api/v1');
	});

	it('resolves a relative base against the web app in the desktop app', () => {
		platform.tauri = true;
		expect(resolveApiBase('/api/v1')).toBe('https://host.ts.net/api/v1');
	});
});
