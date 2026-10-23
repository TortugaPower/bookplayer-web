import { expect, test, type Page, type Route } from '@playwright/test';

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

const JF = 'https://jf.example.test';
const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': 'Authorization, Content-Type, Accept',
	'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS'
};

/** A fake Jellyfin server with one library of two audiobooks. */
async function mockJellyfin(page: Page, seen: { auth: string[]; progress: unknown[] }) {
	await page.route(`${JF}/**`, async (route: Route) => {
		const req = route.request();
		const url = new URL(req.url());
		if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
		const auth = req.headers()['authorization'];
		if (auth) seen.auth.push(auth);
		const send = (body: unknown) =>
			route.fulfill({
				status: 200,
				headers: CORS,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		switch (url.pathname) {
			case '/System/Info/Public':
				return send({ ServerName: 'Test Jellyfin', Id: 'server-1', Version: '10.10.0' });
			case '/QuickConnect/Enabled':
				return send(true);
			case '/QuickConnect/Initiate':
				return send({ Secret: 's3cret', Code: '482917' });
			case '/Users/AuthenticateByName': {
				const body = req.postDataJSON() as { Username: string; Pw: string };
				if (body.Pw !== 'right') return route.fulfill({ status: 401, headers: CORS, body: '' });
				return send({ AccessToken: 'tok-1', User: { Id: 'user-1', Name: body.Username } });
			}
			case '/System/Info':
				return send({ ServerName: 'Test Jellyfin', Id: 'server-1' });
			case '/UserViews':
				return send({ Items: [{ Id: 'lib-1', Name: 'Audiobooks' }] });
			case '/Items':
				if (url.searchParams.get('Ids'))
					return send({
						Items: url.searchParams
							.get('Ids')!
							.split(',')
							.map((Id) => ({ Id, MediaSources: [{ Container: 'wav' }] }))
					});
				return send({
					TotalRecordCount: 2,
					Items: [
						{
							Id: 'b1',
							Name: 'Dune',
							ArtistItems: [{ Name: 'Frank Herbert' }],
							RunTimeTicks: 20_000_000,
							Path: '/media/Dune.wav',
							Genres: ['Sci-Fi']
						},
						{
							Id: 'b2',
							Name: 'Piranesi',
							ArtistItems: [{ Name: 'Susanna Clarke' }],
							RunTimeTicks: 20_000_000
						}
					]
				});
			case '/Items/b1/Download':
				return route.fulfill({
					status: 200,
					headers: CORS,
					contentType: 'audio/wav',
					body: makeWav()
				});
		}
		if (/^\/UserItems\/.+\/UserData$/.test(url.pathname)) {
			seen.progress.push(req.postDataJSON());
			return route.fulfill({ status: 204, headers: CORS });
		}
		return route.fulfill({ status: 404, headers: CORS, body: 'not found' });
	});
}

async function addServer(page: Page, password = 'right') {
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Jellyfin server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('jf.example.test');
	await sheet.getByRole('button', { name: 'Connect' }).click();
	await expect(sheet.getByText('Test Jellyfin', { exact: true })).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Use Quick Connect' })).toBeVisible();
	await sheet.getByLabel('Username').fill('pedro');
	await sheet.getByLabel('Password').fill(password);
	await sheet.getByRole('button', { name: 'Sign In' }).click();
	return sheet;
}

test('add a Jellyfin server, browse it, download a book and play it', async ({ page }) => {
	const seen = { auth: [] as string[], progress: [] as unknown[] };
	await mockJellyfin(page, seen);

	// A wrong password says so and stays on the sign-in step.
	const sheet = await addServer(page, 'wrong');
	await expect(sheet.getByRole('alert')).toHaveText('Wrong username or password.');
	await sheet.getByLabel('Password').fill('right');
	await sheet.getByRole('button', { name: 'Sign In' }).click();

	// Signing in opens the server's library.
	await expect(page).toHaveURL(/\/servers\//);
	// Same cards as the library: title, author and duration in the label.
	await expect(page.getByRole('button', { name: /^Dune, Frank Herbert,/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Piranesi, Susanna Clarke,/ })).toBeVisible();
	expect(seen.auth.some((a) => a.startsWith('MediaBrowser ') && a.includes('Token="tok-1"'))).toBe(
		true
	);

	// Search filters loaded books; Authors lists them.
	await page.getByRole('button', { name: 'Search this library' }).click();
	await page.getByLabel('Search this library').fill('pira');
	await expect(page.getByRole('button', { name: /^Dune,/ })).toHaveCount(0);
	await page.getByLabel('Search this library').fill('');
	await page.getByLabel('Show books or authors').selectOption('authors');
	await expect(page.getByRole('button', { name: /^FH Frank Herbert/ })).toBeVisible();
	await page.getByLabel('Show books or authors').selectOption('books');

	// Detail, then download.
	await page.getByRole('button', { name: /^Dune,/ }).click();
	const detail = page.getByRole('dialog', { name: 'Dune' });
	await expect(detail.getByText('/media/Dune.wav')).toBeVisible();
	await detail.getByRole('button', { name: 'Download' }).click();
	await expect(page.getByText('Downloaded “Dune”.')).toBeVisible();
	await expect(page.getByRole('link', { name: 'See in library' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Dune, .*In library/ })).toBeVisible();

	// Filters: what isn't in the library yet, and what is.
	await page.getByRole('button', { name: 'Not in library' }).click();
	await expect(page.getByRole('button', { name: /^Dune,/ })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Piranesi,/ })).toBeVisible();
	await page.getByRole('button', { name: 'In library', exact: true }).click();
	await expect(page.getByRole('button', { name: /^Dune,/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Piranesi,/ })).toHaveCount(0);
	await page.getByRole('button', { name: 'All', exact: true }).click();

	// Streaming needs Lite or Pro; signed out it opens the plans and says why.
	await page.getByRole('button', { name: 'Select', exact: true }).click();
	await page.getByRole('button', { name: /^Piranesi,/ }).click();
	await page.getByRole('button', { name: 'Stream' }).click();
	const plans = page.getByRole('dialog', { name: 'Stream from your server' });
	await expect(plans.getByText('Streaming from a server needs Lite or Pro.')).toBeVisible();
	await plans.getByRole('button', { name: 'Close' }).click();
	await expect(plans).toBeHidden();

	// The downloaded book is in the library and plays.
	await page.goto('/library');
	await page.getByRole('button', { name: /^Dune,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout: 10_000 });

	// Progress made here goes back to the server it came from.
	await bar.getByRole('button', { name: 'Pause' }).click();
	await expect.poll(() => seen.progress.length, { timeout: 15_000 }).toBeGreaterThan(0);
	const last = seen.progress.at(-1) as { PlaybackPositionTicks: number; Played: boolean };
	expect(typeof last.PlaybackPositionTicks).toBe('number');

	// The server appears in Settings and in the library's Add menu.
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page.getByRole('menuitem', { name: 'From Test Jellyfin' })).toBeVisible();
});

test('Quick Connect shows the code from the server', async ({ page }) => {
	await mockJellyfin(page, { auth: [], progress: [] });
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Jellyfin server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('https://jf.example.test');
	await sheet.getByRole('button', { name: 'Connect' }).click();
	await sheet.getByRole('button', { name: 'Use Quick Connect' }).click();
	const qc = page.getByRole('dialog', { name: 'Quick Connect' });
	await expect(qc.getByLabel('4 8 2 9 1 7')).toBeVisible();
	await expect(qc.getByText('Open https://jf.example.test/ in your browser.')).toBeVisible();
});

test('an unreachable server explains why and how to fix it', async ({ page }) => {
	await page.route('https://down.example.test/**', (r) => r.abort());
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Audiobookshelf server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('down.example.test');
	await sheet.getByRole('button', { name: 'Connect' }).click();
	const err = page.getByRole('dialog', { name: "This browser can't reach the server" });
	await expect(err.getByText('Use the desktop app')).toBeVisible();
	await err.getByRole('button', { name: 'Change address' }).click();
	await expect(page.getByRole('dialog', { name: 'Add a server' })).toBeVisible();
});

test('picking the wrong server type switches to the right one', async ({ page }) => {
	const CORS_HEADERS = {
		'access-control-allow-origin': '*',
		'access-control-allow-headers': 'Authorization, Content-Type, Accept',
		'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS'
	};
	await page.route('https://abs.example.test/**', (route) => {
		const path = new URL(route.request().url()).pathname;
		if (route.request().method() === 'OPTIONS')
			return route.fulfill({ status: 204, headers: CORS_HEADERS });
		if (path === '/ping')
			return route.fulfill({
				status: 200,
				headers: CORS_HEADERS,
				contentType: 'application/json',
				body: '{"success":true}'
			});
		if (path === '/status')
			return route.fulfill({
				status: 200,
				headers: CORS_HEADERS,
				contentType: 'application/json',
				body: JSON.stringify({ app: 'audiobookshelf', authMethods: ['local'] })
			});
		return route.fulfill({ status: 404, headers: CORS_HEADERS, body: '<pre>Cannot GET</pre>' });
	});
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Jellyfin server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('abs.example.test');
	await sheet.getByRole('button', { name: 'Connect', exact: true }).click();
	await expect(sheet.getByText('abs.example.test', { exact: true })).toBeVisible();
	await expect(sheet.getByLabel('Username')).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Use Quick Connect' })).toHaveCount(0);
});

test('integrations shows each server live; the row browses, the gear opens details', async ({
	page
}) => {
	await mockJellyfin(page, { auth: [], progress: [] });
	await addServer(page);
	await expect(page).toHaveURL(/\/servers\//);

	await page.goto('/integrations');
	const row = page.getByRole('link', { name: /Test Jellyfin/ });
	await expect(row).toContainText('Online');

	await page.getByRole('button', { name: 'Connection details for Test Jellyfin' }).click();
	await expect(page.getByRole('dialog', { name: 'Connection Details' })).toBeVisible();
	await page.keyboard.press('Escape');

	await row.click();
	await expect(page).toHaveURL(/\/servers\//);

	// The server goes away: the next visit says so.
	await page.unroute(`${JF}/**`);
	await page.route(`${JF}/**`, (r) => r.abort());
	await page.goto('/integrations');
	await expect(page.getByRole('link', { name: /Test Jellyfin/ })).toContainText("Can't reach");
});
