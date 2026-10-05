import { auth, onAccountChange } from '$lib/core/auth/service';
import { Tier, type Account } from '$lib/core/types';
import { can } from '$lib/core/auth/tier';

class SessionState {
	account = $state<Account | null>(null);
	ready = $state(false);

	tier = $derived(this.account?.tier ?? Tier.FREE);
	signedIn = $derived(this.account !== null);
	canSync = $derived(can.cloudSync(this.tier));
	canUpload = $derived(can.upload(this.tier));

	async init() {
		this.account = await auth.current();
		this.ready = true;
		onAccountChange((a) => (this.account = a));
		if (this.account) void auth.refreshTier();
	}
}

export const session = new SessionState();
