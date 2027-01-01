import { expect, test, type Locator } from '@playwright/test';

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

/** A 2-second 8 kHz mono 16-bit PCM WAV with a 440 Hz tone. */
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

test('import a local file, see it in the library, and play it', async ({ page }) => {
	await page.goto('/library');
	await expect(page.getByRole('heading', { name: 'Your library is empty' })).toBeVisible();

	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Chapter 2.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Chapter 10.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	const importDialog = page.getByRole('dialog', { name: 'Import' });
	await expect(importDialog).toBeVisible();
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();

	// Natural order: "Chapter 2" before "Chapter 10".
	const rows = page.getByRole('list').getByRole('listitem');
	await expect(rows).toHaveCount(2);
	await expect(rows.nth(0)).toContainText('Chapter 2');
	await expect(rows.nth(1)).toContainText('Chapter 10');
	await expect(rows.nth(0)).toContainText('00:02');

	// Survives a reload: rows and files are persisted locally.
	await page.reload();
	await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(2);

	// Play from the row and see the player bar.
	await page.getByRole('button', { name: /^Chapter 2,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expect(bar).toBeVisible();
	await expectPlaying(bar);
	await expect(bar.getByRole('slider', { name: 'Seek' })).toHaveAttribute('max', '2');
});

test('folders nest by path and the back arrow returns to the root', async ({ page }) => {
	await page.goto('/library');
	await page.getByRole('button', { name: 'New folder' }).click();
	const dialog = page.getByRole('dialog', { name: 'New folder' });
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Series');
	await dialog.getByRole('button', { name: 'OK' }).click();
	await page.getByRole('button', { name: /^Series,/ }).click();
	await expect(page).toHaveURL(/\/library\/Series$/);
	await expect(page.getByRole('heading', { name: 'Series' })).toBeVisible();
	await page.getByRole('link', { name: 'Back' }).click();
	await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();
});

test('select mode moves items into a folder', async ({ page }) => {
	await page.goto('/library');
	await page.getByRole('button', { name: 'New folder' }).click();
	const nf = page.getByRole('dialog', { name: 'New folder' });
	await nf.getByRole('textbox', { name: 'Name' }).fill('Fantasy');
	await nf.getByRole('button', { name: 'OK' }).click();
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav() }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(2);

	await page.getByRole('button', { name: 'Select' }).click();
	await page.getByRole('button', { name: /^Dune,/ }).click();
	await expect(page.getByText('1 Selected', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Move' }).click();
	await page
		.getByRole('dialog', { name: 'Select a Folder' })
		.getByRole('button', { name: 'Fantasy' })
		.click();

	// Only the folder remains at the root; the book is inside it.
	await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(1);
	await page.getByRole('button', { name: /^Fantasy,/ }).click();
	await expect(page.getByRole('button', { name: /^Dune,/ })).toBeVisible();
});

/** A 1x1 PNG. */
const PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

test('edit changes the title and artwork, and both survive a reload', async ({ page }) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Draft.wav', mimeType: 'audio/wav', buffer: makeWav() }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();

	await page.getByRole('button', { name: 'Select' }).click();
	await page.getByRole('button', { name: /^Draft,/ }).click();
	await page.getByRole('button', { name: 'Edit' }).click();
	const dialog = page.getByRole('dialog', { name: 'Edit' });
	await dialog.getByRole('textbox', { name: 'Title' }).fill('The Art of War');
	await dialog.getByRole('textbox', { name: 'Author' }).fill('Sun Tzu');
	await dialog
		.locator('input[type=file]')
		.setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG });
	await expect(dialog.locator('img.preview')).toBeVisible();
	await dialog.getByRole('button', { name: 'Save' }).click();
	await page.getByRole('button', { name: 'Done' }).click();

	const card = page.getByRole('button', { name: /^The Art of War, Sun Tzu,/ });
	await expect(card).toBeVisible();
	await expect(card.locator('img')).toHaveCount(1);

	await page.reload();
	const again = page.getByRole('button', { name: /^The Art of War, Sun Tzu,/ });
	await expect(again).toBeVisible();
	await expect(again.locator('img')).toHaveCount(1);
});

test('a missing file is reported; it moves on only while playing; adding the file plays it', async ({
	page
}) => {
	await page.goto('/library');
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Alpha.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Beta.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(2);

	// Remove Alpha's bytes from the browser's private file system behind the app's back.
	// Files are keyed by the row's uuid, so look it up in the database first.
	await page.evaluate(async () => {
		const uuid = await new Promise<string>((resolve, reject) => {
			const req = indexedDB.open('bookplayer');
			req.onerror = () => reject(req.error);
			req.onsuccess = () => {
				const tx = req.result.transaction('library_items');
				const get = tx.objectStore('library_items').index('relativePath').get('Alpha.wav');
				get.onsuccess = () => resolve((get.result as { uuid: string }).uuid);
				get.onerror = () => reject(get.error);
			};
		});
		const root = await navigator.storage.getDirectory();
		const processed = await root.getDirectoryHandle('processed');
		await processed.removeEntry(uuid);
	});

	// Nothing playing: the problem is shown and nothing else starts.
	await page.getByRole('button', { name: /^Alpha,/ }).click();
	const dialog = page.getByRole('dialog', { name: /play “Alpha”/ });
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText('missing');
	await expect(dialog).not.toContainText('continues with the next book');
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expect(bar).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Dismiss' }).click();

	// While Beta plays, tapping Alpha moves on to the next book (Beta).
	await page.getByRole('button', { name: /^Beta,/ }).click();
	await expectPlaying(bar);
	await page.getByRole('button', { name: /^Alpha,/ }).click();
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText('continues with the next book');
	await expect(bar).toContainText('Beta');

	// Add the right file: Alpha plays.
	await dialog
		.locator('input[type=file]')
		.setInputFiles({ name: 'Alpha.wav', mimeType: 'audio/wav', buffer: makeWav() });
	await expect(dialog).toBeHidden();
	await expect(bar).toContainText('Alpha');
	await expectPlaying(bar);
});

test('editing the playing book updates the player and survives the next progress save', async ({
	page
}) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Draft.wav', mimeType: 'audio/wav', buffer: makeWav(120) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await page.getByRole('button', { name: /^Draft,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);
	await expect(bar).toContainText('Draft');

	await page.getByRole('button', { name: 'Options for Draft' }).click();
	await page
		.getByRole('menu', { name: 'Options for Draft' })
		.getByRole('menuitem', { name: 'Edit' })
		.click();
	const dialog = page.getByRole('dialog', { name: 'Edit' });
	await dialog.getByRole('textbox', { name: 'Title' }).fill('Final');
	await dialog.getByRole('textbox', { name: 'Author' }).fill('Someone');
	await dialog.getByRole('button', { name: 'Save' }).click();

	await expect(bar).toContainText('Final');
	await expect(bar).toContainText('Someone');

	// Interacting with the player saves progress; the edit must survive it.
	await bar.getByRole('button', { name: /^Forward/ }).click();
	await bar.getByRole('button', { name: 'Pause' }).click();
	await page.reload();
	await expect(page.getByRole('button', { name: /^Final, Someone,/ })).toBeVisible();
	await expect(page.getByRole('region', { name: 'BookPlayer' })).toContainText('Final');
});

test('the play button on a folder starts its first book without opening it', async ({ page }) => {
	await page.goto('/library');
	await page.getByRole('button', { name: 'New folder' }).click();
	const nf = page.getByRole('dialog', { name: 'New folder' });
	await nf.getByRole('textbox', { name: 'Name' }).fill('Series');
	await nf.getByRole('button', { name: 'OK' }).click();
	await page.getByRole('button', { name: /^Series,/ }).click();
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Part 2.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Part 1.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await page.getByRole('link', { name: 'Back' }).click();

	const folderCard = page.locator('li.card-item', { hasText: 'Series' });
	await folderCard.hover();
	await folderCard.getByRole('button', { name: 'Play' }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expect(bar).toContainText('Part 1');
	await expectPlaying(bar);
	// Still at the root: the folder was not opened.
	await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible();

	// The folder holds the playing book, so it shows as playing: its button
	// pauses and resumes what's playing instead of restarting the folder.
	await page.mouse.move(0, 0);
	await expect(folderCard.getByRole('button', { name: 'Pause' })).toBeVisible();
	await folderCard.getByRole('button', { name: 'Pause' }).click();
	await expect(bar.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	await expect(bar).toContainText('Part 1');
});

test('a book moved into a folder still plays from inside the folder', async ({ page }) => {
	await page.goto('/library');
	await page.getByRole('button', { name: 'New folder' }).click();
	const nf = page.getByRole('dialog', { name: 'New folder' });
	await nf.getByRole('textbox', { name: 'Name' }).fill('Shelf');
	await nf.getByRole('button', { name: 'OK' }).click();
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Moved.wav', mimeType: 'audio/wav', buffer: makeWav() }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();

	await page.getByRole('button', { name: 'Select' }).click();
	await page.getByRole('button', { name: /^Moved,/ }).click();
	await page.getByRole('button', { name: 'Move', exact: true }).click();
	await page
		.getByRole('dialog', { name: 'Select a Folder' })
		.getByRole('button', { name: 'Shelf' })
		.click();
	await page.getByRole('button', { name: /^Shelf,/ }).click();

	await page.getByRole('button', { name: /^Moved,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);
	await expect(page.getByRole('dialog', { name: /play/ })).toHaveCount(0);
	// No cloud badge either: the book is local, not synced.
	await expect(page.getByRole('button', { name: /^Moved,.*In the cloud/ })).toHaveCount(0);
});

test('a video book shows the floating panel; closing it keeps playing; the book page docks it', async ({
	page
}) => {
	await page.goto('/library');
	// A WAV payload with a video extension: the player treats the file as video and the browser still decodes it.
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Lecture.webm', mimeType: 'audio/wav', buffer: makeWav(30) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await expect(page.getByRole('button', { name: /^Lecture,.*Video/ })).toBeVisible();

	await page.getByRole('button', { name: /^Lecture,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);

	const panel = page.getByRole('region', { name: 'Video' });
	await expect(panel).toBeVisible();
	await expect(panel.locator('video')).toHaveCount(1);

	await panel.hover();
	await panel.getByRole('button', { name: /Hide video/ }).click();
	await expect(panel).toBeHidden();
	await expectPlaying(bar);

	await bar.getByRole('button', { name: 'Show video' }).click();
	await expect(panel).toBeVisible();

	// The book page takes the element over; the floating panel steps aside.
	await page.getByRole('link', { name: 'Open book', exact: true }).click();
	const nowPlaying = page.locator('.now-playing');
	await expect(nowPlaying.locator('.fs')).toBeVisible();
	await expect(panel).toBeHidden();
	await expect(nowPlaying.locator('video')).toHaveCount(1);
	await expect(nowPlaying.getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('expand opens the video across the now playing panel and Escape returns to the floating panel', async ({
	page
}) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Talk.webm', mimeType: 'audio/wav', buffer: makeWav(30) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await page.getByRole('button', { name: /^Talk,/ }).click();
	const panel = page.getByRole('region', { name: 'Video' });
	await expect(panel).toBeVisible();
	await panel.hover();
	await panel.getByRole('button', { name: 'Expand video' }).click();

	const fs = page.locator('.now-playing .fs');
	await expect(fs).toBeVisible();
	await expect(fs.locator('video')).toHaveCount(1);
	await expect(panel).toBeHidden();

	await page.keyboard.press('Escape');
	await expect(page.locator('.now-playing')).toHaveCount(0);
	await expect(panel).toBeVisible();
	await expect(panel.locator('video')).toHaveCount(1);
});

test('a video fills the now playing panel; its controls hide while the mouse rests; fullscreen and Escape', async ({
	page
}) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Clip.webm', mimeType: 'audio/wav', buffer: makeWav(30) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();
	await page.getByRole('button', { name: /^Clip,/ }).click();
	await page.getByRole('link', { name: 'Open book', exact: true }).click();

	// No card: the picture takes the whole panel, the controls float over it.
	const nowPlaying = page.locator('.now-playing');
	const fs = nowPlaying.locator('.fs');
	await expect(fs).toBeVisible();
	await expect(fs.locator('video')).toHaveCount(1);
	await expect(nowPlaying.locator('.card')).toHaveCount(0);
	// Once the panel has finished sliding up.
	await expect.poll(async () => (await fs.boundingBox())?.y).toBe(0);
	const box = await fs.boundingBox();
	const viewport = page.viewportSize()!;
	expect(box!.width).toBe(viewport.width);
	expect(box!.height).toBe(viewport.height);
	const footer = fs.locator('.fs-footer');
	await expect(footer.getByRole('button', { name: 'Pause' })).toBeVisible();

	// The mouse at rest away from the controls: they fade out.
	await page.mouse.move(viewport.width / 2, viewport.height / 3);
	await expect(fs).toHaveClass(/idle/, { timeout: 5000 });
	// Moving it brings them back.
	await page.mouse.move(viewport.width / 2 + 40, viewport.height / 3);
	await expect(fs).not.toHaveClass(/idle/);
	// Resting on the controls keeps them up.
	await footer.hover();
	await page.waitForTimeout(3500);
	await expect(fs).not.toHaveClass(/idle/);

	// Fullscreen is the same view in the browser's fullscreen.
	await fs.getByRole('button', { name: 'Fullscreen' }).click();
	await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
	await expect(fs.getByRole('button', { name: 'Exit fullscreen' })).toBeVisible();

	// Escape leaves fullscreen first, keeping the panel; the next one closes it.
	await page.keyboard.press('Escape');
	await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
	await expect(fs).toBeVisible();
	await page.waitForTimeout(600);
	await page.keyboard.press('Escape');
	await expect(nowPlaying).toHaveCount(0);
});

test('the login page opened by the desktop app says so and keeps the sign-in methods', async ({
	page
}) => {
	await page.goto('/login?desktop=1&state=abc123');
	await expect(page.getByText('signing in for the BookPlayer desktop app')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Continue with passkey' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Continue without an account' })).toHaveCount(0);

	// A plain visit stays the normal sign-in page.
	await page.goto('/login');
	await expect(page.getByText('signing in for the BookPlayer desktop app')).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Continue without an account' })).toBeVisible();
});

test('select mode marks books finished and unfinished', async ({ page }) => {
	await page.goto('/library');
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'One.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Two.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	const importDialog = page.getByRole('dialog', { name: 'Import' });
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();

	await page.getByRole('button', { name: 'Select', exact: true }).click();
	await page.getByRole('button', { name: /^One,/ }).click();
	await page.getByRole('button', { name: /^Two,/ }).click();
	await page.getByRole('button', { name: 'Mark finished' }).click();

	// Both count as finished now.
	await page.getByRole('button', { name: 'Finished', exact: true }).click();
	await expect(page.getByRole('button', { name: /^One,.*Finished/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Two,.*Finished/ })).toBeVisible();

	// With only finished books picked, the action offers the reverse.
	await page.getByRole('button', { name: 'Select', exact: true }).click();
	await page.getByRole('button', { name: /^One,/ }).click();
	await page.getByRole('button', { name: 'Mark unfinished' }).click();
	await page.getByRole('button', { name: 'Unfinished', exact: true }).click();
	await expect(page.getByRole('button', { name: /^One,/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Two,/ })).toHaveCount(0);
});

test('a folder without its own cover shows the first book cover inside it', async ({ page }) => {
	await page.goto('/library');
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Emma.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	const importDialog = page.getByRole('dialog', { name: 'Import' });
	await importDialog.getByRole('radio', { name: /Into a new folder/ }).check();
	await importDialog.getByRole('textbox', { name: 'Folder name' }).fill('Saga');
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();

	const folder = page.getByRole('button', { name: /^Saga,/ });
	await expect(folder.locator('img')).toHaveCount(0);

	// Give the second book a cover: the first has none, so the folder borrows it.
	await folder.click();
	await page.getByRole('button', { name: 'Select' }).click();
	await page.getByRole('button', { name: /^Emma,/ }).click();
	await page.getByRole('button', { name: 'Edit' }).click();
	const edit = page.getByRole('dialog', { name: 'Edit' });
	await edit
		.locator('input[type=file]')
		.setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: PNG });
	await expect(edit.locator('img.preview')).toBeVisible();
	await edit.getByRole('button', { name: 'Save' }).click();
	await page.getByRole('button', { name: 'Done' }).click();

	await page.goto('/library');
	await expect(page.getByRole('button', { name: /^Saga,/ }).locator('img')).toHaveCount(1);
});

test('the now playing list switches between chapters and bookmarks', async ({ page }) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav(30) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await page.getByRole('button', { name: /^Dune,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);
	await bar.getByRole('link').first().click();

	const panel = page.locator('.now-playing');
	await expect(panel.getByRole('heading', { name: 'Chapters' })).toBeVisible();
	await panel.getByRole('button', { name: 'Add bookmark' }).click();
	const toggle = panel.getByRole('group', { name: 'List shows' });
	await toggle.getByRole('button', { name: 'Bookmarks' }).click();
	await expect(panel.getByRole('heading', { name: 'Bookmarks' })).toBeVisible();
	await expect(panel.locator('.mark')).toHaveCount(1);
	await panel.getByRole('button', { name: 'Delete bookmark' }).click();
	await expect(panel.locator('.empty')).toHaveText('No bookmarks yet');
	await toggle.getByRole('button', { name: 'Chapters' }).click();
	await expect(panel.getByRole('heading', { name: 'Chapters' })).toBeVisible();
});

test('a bound book with no files says so, and leaves the playing book alone', async ({ page }) => {
	await page.goto('/library');
	// A normal book, and a bound book whose files we then remove from this device.
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Playing.wav', mimeType: 'audio/wav', buffer: makeWav(20) }]);
	const importDialog = page.getByRole('dialog', { name: 'Import' });
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Ch 1.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Ch 2.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	await importDialog.getByRole('radio', { name: /As a new bound book/ }).check();
	await importDialog.getByRole('textbox', { name: 'Folder name' }).fill('Empty Bound');
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();
	await page.evaluate(async () => {
		await new Promise<void>((resolve, reject) => {
			const req = indexedDB.open('bookplayer');
			req.onerror = () => reject(req.error);
			req.onsuccess = () => {
				const tx = req.result.transaction('library_items', 'readwrite');
				const store = tx.objectStore('library_items');
				const all = store.getAll();
				all.onsuccess = () => {
					for (const row of all.result as { uuid: string; relativePath: string }[])
						if (row.relativePath.startsWith('Empty Bound/')) store.delete(row.uuid);
				};
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			};
		});
	});
	await page.reload();

	// With nothing in the player yet, so no bar to show it in. It goes with the page.
	await page.getByRole('button', { name: /^Empty Bound,/ }).click();
	await expect(page.getByRole('alert')).toContainText('This bound book has no files.');
	const nav = page.getByRole('navigation', { name: 'BookPlayer' });
	await nav.getByRole('link', { name: 'Settings' }).click();
	await expect(page.getByRole('alert')).toBeHidden();
	await nav.getByRole('link', { name: 'Library' }).click();

	await page.getByRole('button', { name: /^Playing,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);
	await expect(page.getByRole('alert')).toBeHidden();

	await page.getByRole('button', { name: /^Empty Bound,/ }).click();
	await expect(page.getByRole('alert')).toContainText('This bound book has no files.');
	// Still the first book, still playing.
	await expect(bar).toContainText('Playing');
	await expect(bar).not.toContainText('Empty Bound');
	await expectPlaying(bar);
});

test('the player controls settings open from the bar and the now playing panel', async ({
	page
}) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav(30) }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await page.getByRole('button', { name: /^Dune,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	await expectPlaying(bar);

	const sheet = page.getByRole('dialog', { name: 'Player Controls' });
	await bar.getByRole('button', { name: 'Player Controls' }).click();
	await sheet.getByLabel('List shows').selectOption('Bookmarks');
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(bar.getByRole('button', { name: 'Bookmarks' })).toBeVisible();

	await bar.getByRole('link').first().click();
	const panel = page.locator('.now-playing');
	await expect(panel.getByRole('heading', { name: 'Bookmarks' })).toBeVisible();
	await panel.getByRole('button', { name: 'Player Controls' }).click();
	await expect(sheet.getByLabel('List shows')).toHaveValue('Bookmarks');
	await sheet.getByLabel('Forward interval').selectOption('45');
	await sheet.getByRole('button', { name: 'Close' }).click();

	// The panel's list follows "List shows", but another setting leaves the toggle alone.
	const toggle = panel.getByRole('group', { name: 'List shows' });
	await toggle.getByRole('button', { name: 'Chapters' }).click();
	await panel.getByRole('slider', { name: 'Volume' }).fill('0.5');
	await expect(panel.getByRole('heading', { name: 'Chapters' })).toBeVisible();
	await panel.getByRole('button', { name: 'Player Controls' }).click();
	await sheet.getByLabel('List shows').selectOption('Chapters');
	await sheet.getByLabel('List shows').selectOption('Bookmarks');
	await sheet.getByRole('button', { name: 'Close' }).click();
	await expect(panel.getByRole('heading', { name: 'Bookmarks' })).toBeVisible();

	await page.goto('/settings');
	await expect(page.locator('main').getByLabel('Forward interval')).toHaveValue('45');
});

test('right-click and the options button open the same item menu', async ({ page }) => {
	await page.goto('/library');
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Emma.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();

	// Right-click: a menu at the pointer, the browser's own menu suppressed.
	const dune = page.getByRole('button', { name: /^Dune,/ });
	await dune.click({ button: 'right' });
	const menu = page.getByRole('menu', { name: 'Options for Dune' });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(menu.getByRole('menuitem', { name: 'Move' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();

	// The ⋯ button opens the same menu; a second press closes it without reopening.
	const opts = page.getByRole('button', { name: 'Options for Dune' });
	await opts.click();
	await expect(opts).toHaveAttribute('aria-expanded', 'true');
	await menu.getByRole('menuitem', { name: 'Mark finished' }).click();
	await expect(menu).toBeHidden();
	// Focus goes back to the button that opened the menu, not the page.
	await expect(opts).toBeFocused();
	await expect(dune).toHaveAccessibleName(/Finished/);
	await opts.click();
	await expect(menu.getByRole('menuitem', { name: 'Mark unfinished' })).toBeVisible();
	// Forced: the layer under the menu takes the press, as it would for a person.
	await opts.click({ force: true });
	await expect(menu).toBeHidden();

	// While open, the other cards are out of reach: a click on one only closes the menu.
	await dune.click({ button: 'right' });
	const emma = page.getByRole('button', { name: /^Emma,/ });
	const box = (await emma.boundingBox())!;
	await emma.click({ force: true, position: { x: box.width - 10, y: box.height - 10 } });
	await expect(menu).toBeHidden();
	await expect(page.getByRole('region', { name: 'BookPlayer' })).toHaveCount(0);

	// Delete asks first.
	await page.getByRole('button', { name: /^Emma,/ }).click({ button: 'right' });
	await page
		.getByRole('menu', { name: 'Options for Emma' })
		.getByRole('menuitem', { name: 'Delete' })
		.click();
	const confirm = page.getByRole('dialog', { name: 'Delete' });
	await expect(confirm).toContainText('Delete "Emma"?');
	await confirm.getByRole('button', { name: 'Delete' }).click();
	await expect(page.getByRole('button', { name: /^Emma,/ })).toHaveCount(0);
	await expect(dune).toBeVisible();
});

test('in select mode the item menu acts on the whole selection', async ({ page }) => {
	await page.goto('/library');
	await page.locator('input[type=file]').setInputFiles([
		{ name: 'Dune.wav', mimeType: 'audio/wav', buffer: makeWav() },
		{ name: 'Emma.wav', mimeType: 'audio/wav', buffer: makeWav() }
	]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import \d+ files?$/ })
		.click();
	await expect(page.getByRole('dialog', { name: 'Import' })).toBeHidden();

	await page.getByRole('button', { name: 'Select' }).click();
	await page.getByRole('button', { name: /^Dune,/ }).click();
	// Right-clicking another card adds it to the selection.
	await page.getByRole('button', { name: /^Emma,/ }).click({ button: 'right' });
	await expect(page.getByText('2 Selected')).toBeVisible();
	const menu = page.getByRole('menu');
	await expect(menu.getByRole('menuitem', { name: 'Edit' })).toBeDisabled();
	await menu.getByRole('menuitem', { name: 'Mark finished' }).click();
	await expect(page.getByRole('button', { name: /^Dune,.*Finished/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Emma,.*Finished/ })).toBeVisible();
});

test('a search result from another folder can be picked and acted on', async ({ page }) => {
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Emma.wav', mimeType: 'audio/wav', buffer: makeWav() }]);
	const importDialog = page.getByRole('dialog', { name: 'Import' });
	await importDialog.getByRole('radio', { name: /Into a new folder/ }).check();
	await importDialog.getByRole('textbox', { name: 'Folder name' }).fill('Saga');
	await importDialog.getByRole('button', { name: /^Import \d+ files?$/ }).click();
	await expect(importDialog).toBeHidden();

	// From the root, search finds the book inside Saga; select mode marks it.
	await page.getByRole('button', { name: 'Search' }).click();
	await page.getByRole('searchbox', { name: 'Search' }).fill('Emma');
	const emma = page.getByRole('button', { name: /^Emma,/ });
	await expect(emma).toBeVisible();
	await page.getByRole('button', { name: 'Select' }).click();
	await emma.click({ button: 'right' });
	await page.getByRole('menu').getByRole('menuitem', { name: 'Mark finished' }).click();
	await expect(page.getByRole('button', { name: /^Emma,.*Finished/ })).toBeVisible();
});

test('on a phone the taller player bar never covers the end of the page', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 700 });
	await page.goto('/library');
	await page
		.locator('input[type=file]')
		.setInputFiles([{ name: 'Short.wav', mimeType: 'audio/wav', buffer: makeWav() }]);
	await page
		.getByRole('dialog', { name: 'Import' })
		.getByRole('button', { name: /^Import/ })
		.click();
	await page.getByRole('button', { name: /^Short,/ }).click();
	const bar = page.getByRole('region', { name: 'BookPlayer' });
	// The bar shows the book on the press; it is the last book (restored below) once it plays.
	await expectPlaying(bar);

	// Settings is longer than the screen: scrolled to the end, its last line sits above the bar.
	await page.goto('/settings');
	await expect(bar).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
	const barTop = (await bar.boundingBox())!.y;
	const mainBottom = await page.locator('main').evaluate((el) => {
		const last = el.lastElementChild!.getBoundingClientRect();
		return last.bottom;
	});
	expect(mainBottom).toBeLessThanOrEqual(barTop);

	// On a narrow phone the now playing buttons shrink but stay square.
	await page.setViewportSize({ width: 320, height: 700 });
	await bar.getByRole('link', { name: 'Open book', exact: true }).click();
	const squares = page.locator('.now-playing .square');
	await expect(squares.first()).toBeVisible();
	for (const box of await squares.evaluateAll((els) =>
		els.map((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])
	)) {
		expect(box[0]).toBeLessThan(56);
		expect(box[0]).toBe(box[1]);
	}

	// Widened to a desktop, the bar goes back to its own height.
	await page.goto('/settings');
	await expect(bar).toBeVisible();
	await page.setViewportSize({ width: 1280, height: 800 });
	await expect.poll(async () => (await bar.boundingBox())?.height).toBe(112);
});

test('closing search gives focus back to its button', async ({ page }) => {
	await page.goto('/library');
	const search = page.getByRole('button', { name: 'Search', exact: true });
	await search.click();
	await page.getByLabel('Search', { exact: true }).fill('dune');
	await page.keyboard.press('Escape');
	await expect(search).toBeFocused();

	// On a phone, Cancel does the same.
	await page.setViewportSize({ width: 390, height: 700 });
	await search.click();
	await page.getByLabel('Search', { exact: true }).fill('dune');
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(search).toBeFocused();

	// With nothing typed too: the empty field closing on blur must not swallow the press.
	await search.click();
	await expect(page.getByLabel('Search', { exact: true })).toBeFocused();
	await page.getByRole('button', { name: 'Cancel' }).click();
	await expect(search).toBeFocused();
});
