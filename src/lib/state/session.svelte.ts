import { auth, onAccountChange } from '$lib/core/auth/service';
import { Tier, type Account } from '$lib/core/types';
import { can } from '$lib/core/auth/tier';

/** Whether locked themes were usable last time, kept next to `app_theme`. */
const THEMES_KEY = 'bookplayer.themesUnlocked';

function lastThemesUnlocked(): boolean {
	try {
		return localStorage.getItem(THEMES_KEY) === '1';
	} catch {
		return false;
	}
}

/** At most one re-check per this long, however often the tab is switched. */
const RECHECK_GAP_MS = 10_000;

class SessionState {
	account = $state<Account | null>(null);
	ready = $state(false);
	/**
	 * Bumped after each re-check on returning to the tab, so views showing
	 * billing details (renewal date, cancelled) read them again even when the
	 * tier stayed the same, such as monthly to yearly.
	 */
	billingChecks = $state(0);
	#lastCheck = 0;

	tier = $derived(this.account?.tier ?? Tier.FREE);
	signedIn = $derived(this.account !== null);
	canSync = $derived(can.cloudSync(this.tier));
	canUpload = $derived(can.upload(this.tier));
	/**
	 * Whether locked themes can be used. The tier reads FREE until the account
	 * is read from IndexedDB, so the last known answer stands in until then;
	 * otherwise a paying user's theme would flash to Default on every load.
	 */
	themesUnlocked = $derived(this.ready ? can.themes(this.tier) : lastThemesUnlocked());

	#rememberThemes() {
		try {
			localStorage.setItem(THEMES_KEY, can.themes(this.tier) ? '1' : '0');
		} catch {
			// Private mode: the flash comes back, nothing worse.
		}
	}

	async init() {
		this.account = await auth.current();
		this.ready = true;
		this.#rememberThemes();
		onAccountChange((a) => {
			this.account = a;
			this.#rememberThemes();
		});
		if (this.account) void auth.refreshTier();
		// RevenueCat can't push changes to the browser, and plan changes, cancels
		// and store purchases happen in another tab or app: re-read on return.
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') void this.recheck();
		});
	}

	async recheck() {
		if (!this.account || Date.now() - this.#lastCheck < RECHECK_GAP_MS) return;
		this.#lastCheck = Date.now();
		await auth.refreshTier();
		this.billingChecks++;
	}
}

export const session = new SessionState();
