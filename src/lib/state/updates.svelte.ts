/**
 * Desktop app updates. The app checks a signed manifest (plugins.updater in
 * tauri.conf.json), downloads a newer version in the background, then waits:
 * it installs only when the user says so, never in the middle of a book.
 * On the web there is nothing to update, so none of this runs, and a
 * Microsoft Store install is updated by the Store.
 */
import type { Update } from '@tauri-apps/plugin-updater';
import { isTauri } from '$lib/core/platform';
import { player } from '$lib/core/player/engine';

export type UpdatePhase =
	'idle' | 'checking' | 'current' | 'downloading' | 'ready' | 'installing' | 'error';

/** The first check waits for startup to settle; then one every few hours. */
export const FIRST_CHECK_MS = 15_000;
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

class UpdatesState {
	phase = $state<UpdatePhase>('idle');
	/** The running app's version. */
	current = $state<string | null>(null);
	/** The newer version, once one is found. */
	version = $state<string | null>(null);
	/** Download progress from 0 to 1, when the server sends a size. */
	progress = $state<number | null>(null);
	error = $state<string | null>(null);
	/** "Later" hides the prompt until a newer version is downloaded. */
	dismissed = $state(false);
	/** Installed from the Microsoft Store, which updates the app itself. */
	store = $state(false);

	#update: Update | null = null;
	#started = false;
	/** A check running behind a waiting update, which keeps `phase` at 'ready'. */
	#checkingBehind = false;

	/** Desktop only: read the version, then check now and then. Safe to call twice. */
	start({ auto = true }: { auto?: boolean } = {}) {
		if (!isTauri() || this.#started) return;
		this.#started = true;
		void import('@tauri-apps/api/app')
			.then(async ({ getVersion }) => {
				this.current = await getVersion();
			})
			.catch((err) => console.warn('Reading the app version failed', err));
		void this.#detectStore().then((store) => {
			if (store || !auto) return;
			setTimeout(() => void this.check(), FIRST_CHECK_MS);
			setInterval(() => void this.check(), CHECK_EVERY_MS);
		});
	}

	/** The shell knows whether it runs from a Store package; an older shell can't say, so no. */
	async #detectStore(): Promise<boolean> {
		try {
			const { invoke } = await import('@tauri-apps/api/core');
			this.store = await invoke<boolean>('installed_from_store');
		} catch (err) {
			console.warn('Reading how the app was installed failed', err);
		}
		return this.store;
	}

	/**
	 * Look for a newer version and download it. While one waits for a restart,
	 * keep looking: a later release replaces it without hiding the prompt.
	 */
	async check() {
		if (!isTauri() || this.store) return;
		if (this.phase === 'ready') return this.#checkBehind();
		if (['checking', 'downloading', 'installing'].includes(this.phase)) return;
		this.phase = 'checking';
		this.error = null;
		try {
			const { check } = await import('@tauri-apps/plugin-updater');
			const update = await check();
			if (!update) {
				this.phase = 'current';
				return;
			}
			this.version = update.version;
			this.progress = null;
			this.phase = 'downloading';
			let total = 0;
			let received = 0;
			await update.download((e) => {
				if (e.event === 'Started') total = e.data.contentLength ?? 0;
				else if (e.event === 'Progress' && total) {
					received += e.data.chunkLength;
					this.progress = Math.min(received / total, 1);
				}
			});
			this.#update = update;
			this.dismissed = false;
			this.phase = 'ready';
		} catch (err) {
			this.#fail(err);
		}
	}

	/**
	 * A version is downloaded and waiting. Fetch a newer one quietly and swap it
	 * in, unless the user has started installing meanwhile. A failure here keeps
	 * the waiting version: it is still good to install.
	 */
	async #checkBehind() {
		if (this.#checkingBehind) return;
		this.#checkingBehind = true;
		let update: Update | null = null;
		try {
			const { check } = await import('@tauri-apps/plugin-updater');
			update = await check();
			if (!update || update.version === this.version) return;
			await update.download();
			if (this.phase !== 'ready') return;
			const old = this.#update;
			this.#update = update;
			update = null;
			this.version = this.#update.version;
			this.progress = 1;
			this.dismissed = false;
			void old?.close().catch(() => {});
		} catch (err) {
			console.warn('Checking for a newer update failed', err);
		} finally {
			// Not swapped in (same version, failed, or installing): let it go.
			void update?.close().catch(() => {});
			this.#checkingBehind = false;
		}
	}

	/**
	 * Install the downloaded version and start it. On Windows the installer
	 * closes the app and opens the new one itself; elsewhere we relaunch.
	 * Neither fires beforeunload, so stop the book and save where it is first.
	 */
	async install() {
		if (!this.#update || this.phase !== 'ready') return;
		this.phase = 'installing';
		try {
			await player.pause();
			await this.#update.install();
			const { relaunch } = await import('@tauri-apps/plugin-process');
			await relaunch();
		} catch (err) {
			this.#fail(err);
		}
	}

	dismiss() {
		this.dismissed = true;
	}

	#fail(err: unknown) {
		console.warn('App update failed', err);
		this.#update = null;
		this.error = err instanceof Error ? err.message : String(err);
		this.phase = 'error';
	}
}

export const updates = new UpdatesState();
