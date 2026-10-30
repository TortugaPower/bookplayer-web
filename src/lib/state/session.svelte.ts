import { auth, onAccountChange } from '$lib/core/auth/service';
import { Tier, type Account } from '$lib/core/types';
import { can } from '$lib/core/auth/tier';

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

	async init() {
		this.account = await auth.current();
		this.ready = true;
		onAccountChange((a) => (this.account = a));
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
