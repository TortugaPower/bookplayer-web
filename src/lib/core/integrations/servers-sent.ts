/**
 * What the account check (server-sync.ts) remembers across launches. Kept
 * apart, with no other imports, so sign-out can clear it without loading the
 * sync code (a tab open across a deploy may fail to load that chunk).
 */

/** The account whose servers were all sent since sign-in (or since its plan came back). */
const SENT_KEY = 'bookplayer.serversSent';

export function sentFor(): string | null {
	try {
		return localStorage.getItem(SENT_KEY);
	} catch {
		return null;
	}
}

export function markSent(accountId: string | null): void {
	try {
		if (accountId) localStorage.setItem(SENT_KEY, accountId);
		else localStorage.removeItem(SENT_KEY);
	} catch {
		// Without storage the servers are sent again next time: harmless.
	}
}

/**
 * The lowercased `hostId`s of this device's servers the account was seen to
 * list. Only these can be taken for removed elsewhere. Kept across a lapse
 * (one removed on another device meanwhile mustn't be sent back), cleared on
 * sign-out. Kept with its account: another account's list counts as empty
 * (one deleted, or dropped because its token couldn't be read).
 */
const CONFIRMED_KEY = 'bookplayer.serversConfirmed';

export function confirmedHosts(accountId: string): Set<string> {
	try {
		const stored = JSON.parse(localStorage.getItem(CONFIRMED_KEY) ?? 'null') as {
			accountId?: string;
			hosts?: string[];
		} | null;
		return new Set(stored?.accountId === accountId ? (stored.hosts ?? []) : []);
	} catch {
		return new Set();
	}
}

export function setConfirmed(accountId: string, ids: Iterable<string>): void {
	try {
		localStorage.setItem(CONFIRMED_KEY, JSON.stringify({ accountId, hosts: [...new Set(ids)] }));
	} catch {
		// Without storage nothing is confirmed: nothing is removed.
	}
}

/** On sign-out or a lapse: this device's servers are sent again at the next refresh. */
export function forgetServersSent(): void {
	markSent(null);
}

/** On sign-out only: the next account starts with nothing confirmed. */
export function forgetConfirmedServers(): void {
	try {
		localStorage.removeItem(CONFIRMED_KEY);
	} catch {
		// Nothing stored to clear.
	}
}
