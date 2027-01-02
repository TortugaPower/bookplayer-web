import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

/**
 * Playing for real: the bar has stopped announcing "Loading the book", shows Pause,
 * and its loading wave is gone. Pause alone isn't enough: it also shows while a pressed
 * book loads, and until there is sound.
 */
async function expectPlaying(bar: Locator, timeout = 10_000) {
	await expect(bar.getByRole('status')).toHaveText('', { timeout });
	await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible({ timeout });
	await expect(bar.locator('.wave')).toHaveCount(0, { timeout });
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

const JF = 'https://jf.example.test';
const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': 'Authorization, Content-Type, Accept',
	'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS'
};

/** A fake Jellyfin server with one library of two audiobooks. */
async function mockJellyfin(
	page: Page,
	seen: { auth: string[]; progress: unknown[] },
	name = 'Test Jellyfin'
) {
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
				return send({ ServerName: name, Id: 'server-1', Version: '10.10.0' });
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
				return send({ ServerName: name, Id: 'server-1' });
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

async function addServer(page: Page, password = 'right', name = 'Test Jellyfin') {
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Jellyfin server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('jf.example.test');
	await sheet.getByRole('button', { name: 'Connect' }).click();
	await expect(sheet.getByText(name, { exact: true })).toBeVisible();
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
	// Then where it goes, as the phone apps ask: it can stay in Library.
	const placement = page.getByRole('dialog', { name: 'Added to Library' });
	await expect(placement.getByText('“Dune” is in Library. Where should it go?')).toBeVisible();
	await placement.getByRole('button', { name: 'Done' }).click();
	await expect(placement).toBeHidden();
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
	await expectPlaying(bar);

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
	// The address is already https: no point suggesting it.
	await expect(err.getByText('Use an https address')).toBeHidden();
	await err.getByRole('button', { name: 'Change address' }).click();
	await expect(page.getByRole('dialog', { name: 'Add a server' })).toBeVisible();
});

test('an unreachable http server is told to use https', async ({ page }) => {
	await page.route('http://down.example.test/**', (r) => r.abort());
	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Audiobookshelf server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('http://down.example.test');
	await sheet.getByRole('button', { name: 'Connect' }).click();
	const err = page.getByRole('dialog', { name: "This browser can't reach the server" });
	await expect(err.getByText('Use an https address')).toBeVisible();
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

test('a server whose sign-in ended asks for the password as soon as it opens', async ({ page }) => {
	await mockJellyfin(page, { auth: [], progress: [] });
	await addServer(page);
	await expect(page).toHaveURL(/\/servers\//);

	// The server stops accepting the token (an update, a session ended).
	await page.route(`${JF}/UserViews**`, (r) =>
		r.request().method() === 'OPTIONS'
			? r.fulfill({ status: 204, headers: CORS })
			: r.fulfill({ status: 401, headers: CORS, body: '' })
	);
	await page.goto('/integrations');
	await page.getByRole('link', { name: /Test Jellyfin/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Sign in again' });
	await expect(sheet).toBeVisible();
	await expect(sheet.getByLabel('Password')).toBeVisible();

	// Not now: the page still offers it.
	await page.keyboard.press('Escape');
	await expect(sheet).toBeHidden();
	await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible();
});

test('an Audiobookshelf book of several files downloads file by file into one bound book', async ({
	page
}) => {
	const ABS = 'https://abs.example.test';
	const requested: string[] = [];
	await page.route(`${ABS}/**`, async (route: Route) => {
		const req = route.request();
		const path = new URL(req.url()).pathname;
		if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
		requested.push(path);
		const send = (body: unknown) =>
			route.fulfill({
				status: 200,
				headers: CORS,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		// One book stored as two files, one per disc.
		const audioFiles = [1, 2].map((index) => ({
			index,
			metadata: { filename: '01.wav', ext: '.wav' }
		}));
		const tracks = [1, 2].map((index) => ({
			index,
			ino: `ino-${index}`,
			duration: 2,
			metadata: { relPath: `Disc ${index}/01.wav`, filename: '01.wav' }
		}));
		const media = { duration: 4, metadata: { title: 'Dune', authorName: 'Frank Herbert' } };
		switch (path) {
			case '/ping':
				return send({ success: true });
			case '/status':
				return send({ app: 'audiobookshelf', authMethods: ['local'] });
			case '/login':
				return send({
					user: { token: 'abs-tok', id: 'u1', username: 'pedro' },
					serverSettings: { serverName: 'Test ABS', id: 'abs-1' }
				});
			case '/api/libraries':
				return send({ libraries: [{ id: 'lib1', name: 'Books', mediaType: 'book' }] });
			case '/api/libraries/lib1/items':
				return send({ total: 1, results: [{ id: 'abs1', media: { ...media, audioFiles } }] });
			case '/api/items/batch/get':
				return send({ libraryItems: [{ id: 'abs1', media: { ...media, audioFiles, tracks } }] });
			case '/api/items/abs1/file/ino-1':
			case '/api/items/abs1/file/ino-2':
				return route.fulfill({
					status: 200,
					headers: CORS,
					contentType: 'audio/wav',
					body: makeWav()
				});
		}
		// The item download is a zip on a real server: it must not be asked for.
		return route.fulfill({ status: 404, headers: CORS, body: 'not found' });
	});

	await page.goto('/integrations');
	await page.getByRole('button', { name: 'Add connection' }).click();
	await page.getByRole('menuitem', { name: /Audiobookshelf server/ }).click();
	const sheet = page.getByRole('dialog', { name: 'Add a server' });
	await sheet.getByLabel('Server address').fill('abs.example.test');
	await sheet.getByRole('button', { name: 'Connect', exact: true }).click();
	await sheet.getByLabel('Username').fill('pedro');
	await sheet.getByLabel('Password').fill('right');
	await sheet.getByRole('button', { name: 'Sign In' }).click();
	await expect(page).toHaveURL(/\/servers\//);

	await page.getByRole('button', { name: /^Dune,/ }).click();
	await page
		.getByRole('dialog', { name: 'Dune' })
		.getByRole('button', { name: 'Download' })
		.click();
	await expect(page.getByText('Downloaded “Dune”.')).toBeVisible({ timeout: 15_000 });
	expect(requested).toContain('/api/items/abs1/file/ino-1');
	expect(requested).toContain('/api/items/abs1/file/ino-2');
	expect(requested).not.toContain('/api/items/abs1/download');

	// Placed like the phone apps' prompt: into a new folder.
	const placement = page.getByRole('dialog', { name: 'Added to Library' });
	await placement.getByText('Into a new folder').click();
	await placement.getByLabel('Folder name').fill('Sci-Fi');
	await placement.getByRole('button', { name: 'Move' }).click();
	await expect(placement).toBeHidden();

	// One bound book in that folder, one book per disc, and it plays.
	await page.goto('/library/Sci-Fi/Dune');
	await expect(page.getByRole('button', { name: /^Disc 1 - 01,/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Disc 2 - 01,/ })).toBeVisible();
	await page.getByRole('button', { name: /^Disc 2 - 01,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);
});

test('on a phone the server breadcrumb and toolbar fit the screen', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 800 });
	// A long name, which used to push the page sideways.
	const name = 'My Home Audiobookshelf Server';
	await mockJellyfin(page, { auth: [], progress: [] }, name);
	await addServer(page, 'right', name);
	await expect(page).toHaveURL(/\/servers\//);
	await expect(page.getByLabel('Show books or authors')).toBeVisible();
	// Library is a back arrow there, and nothing pushes the page sideways.
	await expect(
		page.getByRole('navigation', { name: 'Library' }).getByRole('link', { name: 'Library' })
	).toBeVisible();
	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth - document.documentElement.clientWidth
	);
	expect(overflow).toBe(0);
	const crumbs = (await page.getByRole('navigation', { name: 'Library' }).boundingBox())!;
	expect(crumbs.x + crumbs.width).toBeLessThanOrEqual(390);
	if (process.env.OUT) await page.screenshot({ path: `${process.env.OUT}/crumbs.png` });

	// Searching keeps two rows: the field and Cancel replace search and Select.
	await page.getByRole('button', { name: 'Search this library' }).click();
	await expect(page.getByRole('button', { name: 'Select' })).toBeHidden();
	await page.getByLabel('Search this library').fill('dune');
	if (process.env.OUT) await page.screenshot({ path: `${process.env.OUT}/search.png` });
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(page.getByRole('button', { name: 'Select' })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Piranesi,/ })).toBeVisible();
	// Focus goes back to the search button, not to the top of the page; Escape too.
	const search = page.getByRole('button', { name: 'Search this library' });
	await expect(search).toBeFocused();
	await search.click();
	await page.getByLabel('Search this library').fill('dune');
	await page.keyboard.press('Escape');
	await expect(search).toBeFocused();
	// With nothing typed, Cancel still gets its press.
	await search.click();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(search).toBeFocused();
});
