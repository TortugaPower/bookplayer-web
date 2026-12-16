import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

/**
 * Media servers saved on the BookPlayer account, signed in on another device:
 * the "Needs password" rows in Media Servers, and signing in from the player.
 * The BookPlayer API, RevenueCat and Jellyfin are all faked.
 */

const JF = 'https://jf.example.test';
const HOST_ID = 'server-1';
const SERVER_UUID = 'c0ffee00-0000-4000-8000-000000000001';

async function expectPlaying(bar: Locator, timeout = 10_000) {
	await expect(bar.getByRole('status')).toHaveText('', { timeout });
	await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout });
}

/** A 2-second 8 kHz mono 16-bit PCM WAV. */
function makeWav(seconds = 2, rate = 8000): Buffer {
	const samples = seconds * rate;
	const data = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i++)
		data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
	const header = Buffer.alloc(44);
	header.write('RIFF', 0);
	header.writeUInt32LE(36 + data.length, 4);
	header.write('WAVE', 8);
	header.write('fmt ', 12);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(rate, 24);
	header.writeUInt32LE(rate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write('data', 36);
	header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]);
}

/** CORS for any request, custom headers included. */
function cors(route: Route) {
	return {
		'access-control-allow-origin': '*',
		'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
		'access-control-allow-headers':
			route.request().headers()['access-control-request-headers'] ?? '*'
	};
}

interface Saved {
	headers?: Record<string, string>;
}

/** What the fake API and server saw. */
interface Seen {
	puts: Record<string, unknown>[];
	deletes: Record<string, unknown>[];
	proxyKey: string[];
}

/**
 * The BookPlayer API: the account's saved Jellyfin server, a root library
 * with one book streamed from it, and success for everything else.
 */
async function mockApi(page: Page, seen: Seen, saved: Saved = {}) {
	await page.route(
		(url) => url.pathname.includes('/v1/') && url.origin !== JF,
		async (route) => {
			const req = route.request();
			const url = new URL(req.url());
			const headers = cors(route);
			if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
			const send = (body: unknown) =>
				route.fulfill({
					status: 200,
					headers,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (url.pathname.endsWith('/user/integrations')) {
				if (req.method() === 'PUT') {
					const body = req.postDataJSON() as Record<string, unknown>;
					seen.puts.push(body);
					return send({ integration: body });
				}
				if (req.method() === 'DELETE') {
					seen.deletes.push(req.postDataJSON() as Record<string, unknown>);
					return send({ success: true });
				}
				return send({
					integrations: [
						{
							uuid: SERVER_UUID,
							hostId: HOST_ID,
							providerName: 'jellyfin',
							url: JF,
							port: null,
							username: 'pedro',
							headers: saved.headers ?? {}
						}
					]
				});
			}
			if (url.pathname.endsWith('/library') && req.method() === 'GET')
				return send({
					content: [
						{
							uuid: '6f1c1b1e-0000-4000-8000-000000000001',
							relativePath: 'Dune',
							title: 'Dune',
							details: 'Frank Herbert',
							duration: 2,
							currentTime: 0,
							percentCompleted: 0,
							isFinished: false,
							orderRank: 0,
							type: 2,
							// Streamed only: no copy in the cloud.
							synced: false,
							externalResources: [
								{
									providerName: 'jellyfin',
									providerId: 'b1',
									syncStatus: 'stream',
									lastSyncedAt: null,
									processedFile: false,
									hostId: HOST_ID
								}
							]
						}
					]
				});
			return send({});
		}
	);
	// The plan comes from the account row below.
	await page.route(
		(url) => url.hostname.includes('revenuecat'),
		(r) => r.abort()
	);
}

/** A Jellyfin server whose id is the saved one, behind a proxy when `proxyKey` is set. */
async function mockJellyfin(page: Page, seen: Seen, proxyKey: string | null = null) {
	await page.route(`${JF}/**`, async (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const headers = cors(route);
		if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
		if (proxyKey) {
			const key = req.headers()['x-proxy-key'] ?? '';
			seen.proxyKey.push(key);
			if (key !== proxyKey) return route.fulfill({ status: 403, headers, body: 'forbidden' });
		}
		const send = (body: unknown) =>
			route.fulfill({
				status: 200,
				headers,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		switch (url.pathname) {
			case '/System/Info/Public':
			case '/System/Info':
				return send({ ServerName: 'Test Jellyfin', Id: HOST_ID, Version: '10.10.0' });
			case '/QuickConnect/Enabled':
				return send(false);
			case '/Users/AuthenticateByName': {
				const body = req.postDataJSON() as { Username: string; Pw: string };
				if (body.Pw !== 'right') return route.fulfill({ status: 401, headers, body: '' });
				return send({ AccessToken: 'tok-1', User: { Id: 'user-1', Name: body.Username } });
			}
			case '/UserViews':
				return send({ Items: [{ Id: 'lib-1', Name: 'Audiobooks' }] });
			case '/Items':
				return send({
					TotalRecordCount: 0,
					Items: (url.searchParams.get('Ids') ?? '')
						.split(',')
						.filter(Boolean)
						.map((Id) => ({ Id, MediaSources: [{ Container: 'wav' }] }))
				});
			case '/Items/b1/Download':
				return route.fulfill({ status: 200, headers, contentType: 'audio/wav', body: makeWav() });
		}
		if (/^\/UserItems\/.+\/UserData$/.test(url.pathname))
			return route.fulfill({ status: 204, headers });
		return route.fulfill({ status: 404, headers, body: 'not found' });
	});
}

/** Signed in on Lite: the account row the app keeps after sign-in. */
async function signInOnLite(page: Page) {
	await page.goto('/');
	// Once the app has created its database.
	await expect
		.poll(() =>
			page.evaluate(async () =>
				(await indexedDB.databases()).some((d) => d.name === 'bookplayer' && d.version === 2)
			)
		)
		.toBe(true);
	// The account row, and its API token sealed as the app seals it: AES-GCM
	// under a key kept in the database, the result in localStorage.
	await page.evaluate(async () => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const open = indexedDB.open('bookplayer', 2);
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error);
		});
		const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const data = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv },
				key,
				new TextEncoder().encode('e2e-token')
			)
		);
		const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
		localStorage.setItem('bookplayer.session.v1', JSON.stringify({ iv: b64(iv), data: b64(data) }));
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction(['accounts', 'kv'], 'readwrite');
			tx.objectStore('kv').put({ key: 'session-key', value: key });
			tx.objectStore('accounts').put({
				id: 'e2e-account',
				email: 'reader@example.test',
				tier: 'LITE',
				revenuecatId: null
			});
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
		db.close();
	});
}

test('a server saved on the account needs only the password here', async ({ page }) => {
	const seen: Seen = { puts: [], deletes: [], proxyKey: [] };
	await mockApi(page, seen);
	await mockJellyfin(page, seen);
	await signInOnLite(page);

	await page.goto('/integrations');
	const row = page.getByRole('button', { name: /^jf\.example\.test/ });
	await expect(row).toContainText('Needs password');
	await expect(row).toContainText('pedro · Jellyfin');
	await row.click();

	const sheet = page.getByRole('dialog', { name: 'Sign in again' });
	await expect(sheet.getByText('Test Jellyfin', { exact: true })).toBeVisible();
	await expect(sheet.getByText(/Filled in from your BookPlayer account/)).toBeVisible();
	await expect(sheet.getByLabel('Username')).toHaveValue('pedro');
	await expect(sheet.getByLabel('Password')).toBeFocused();
	await sheet.getByLabel('Password').fill('right');
	await sheet.getByRole('button', { name: 'Sign In' }).click();
	await expect(page).toHaveURL(/\/servers\//);

	// Saved under the account's uuid and hostId, so the account keeps one copy.
	await expect.poll(() => seen.puts.length, { timeout: 15_000 }).toBeGreaterThan(0);
	expect(seen.puts.at(-1)).toMatchObject({
		uuid: SERVER_UUID,
		hostId: HOST_ID,
		providerName: 'jellyfin',
		url: JF
	});
	await page.goto('/integrations');
	await expect(page.getByRole('link', { name: /Test Jellyfin/ })).toBeVisible();
	await expect(page.getByText('Needs password')).toHaveCount(0);
});

test('a streamed book asks for the password of its saved server, then plays', async ({ page }) => {
	const seen: Seen = { puts: [], deletes: [], proxyKey: [] };
	await mockApi(page, seen);
	await mockJellyfin(page, seen);
	await signInOnLite(page);

	await page.goto('/library');
	await page.getByRole('button', { name: /^Dune,/ }).click();
	const problem = page.getByText(
		'This book streams from your Jellyfin server at jf.example.test. Sign in with your password to play it.'
	);
	await expect(problem).toBeVisible({ timeout: 15_000 });
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();

	// Only the sign-in sheet, over the library: no trip to Media Servers.
	const sheet = page.getByRole('dialog', { name: 'Sign in again' });
	await sheet.getByLabel('Password').fill('right');
	await sheet.getByRole('button', { name: 'Sign In' }).click();
	await expect(sheet).toBeHidden();
	await expect(page).toHaveURL(/\/library/);
	await expectPlaying(page.getByRole('region', { name: 'BookPlayer' }));
});

test('a saved server behind a proxy asks for its header values first', async ({ page }) => {
	const seen: Seen = { puts: [], deletes: [], proxyKey: [] };
	await mockApi(page, seen, { headers: { 'X-Proxy-Key': '' } });
	await mockJellyfin(page, seen, 'opensesame');
	await signInOnLite(page);

	await page.goto('/integrations');
	await page.getByRole('button', { name: /^jf\.example\.test/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Sign in again' });
	await expect(sheet.getByText(/These header values aren't saved/)).toBeVisible();
	const value = sheet.getByLabel('X-Proxy-Key');
	await expect(value).toBeFocused();
	const signIn = sheet.getByRole('button', { name: 'Sign In' });
	await expect(signIn).toBeDisabled();

	await value.fill('opensesame');
	await sheet.getByLabel('Password').fill('right');
	await signIn.click();
	await expect(page).toHaveURL(/\/servers\//);
	expect(seen.proxyKey).toContain('opensesame');

	// The account gets the header's name, never its value.
	await expect.poll(() => seen.puts.length, { timeout: 15_000 }).toBeGreaterThan(0);
	expect(seen.puts.at(-1)).toMatchObject({ headers: { 'X-Proxy-Key': '' } });
	expect(JSON.stringify(seen.puts)).not.toContain('opensesame');
});

test('a saved server can be removed from the account, as iOS’s swipe does', async ({ page }) => {
	const seen: Seen = { puts: [], deletes: [], proxyKey: [] };
	await mockApi(page, seen);
	await mockJellyfin(page, seen);
	await signInOnLite(page);

	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Remove jf.example.test from your account' }).click();
	await expect(page.getByText(/It's removed from your other devices too/)).toBeVisible();
	await page.getByRole('button', { name: 'Remove server' }).click();
	await expect(page.getByText('Needs password')).toHaveCount(0);
	await expect.poll(() => seen.deletes, { timeout: 15_000 }).toEqual([{ hostId: HOST_ID }]);
});
