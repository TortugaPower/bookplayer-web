/**
 * Cross-device resume: whether the server's last-played book should replace
 * what the player holds. As on iOS, only a strictly newer play counts, and
 * the comparison is in whole seconds because that is all the server keeps
 * (`lastPlayDateTimestamp`). Comparing milliseconds made the book we just
 * saved look newer about half the time, and reloading it saved it again.
 */
export function serverPlayIsNewer(
	server: { lastPlayDate: number | null },
	current: { lastPlayDate: number | null } | null
): boolean {
	if (!current) return true;
	const seconds = (ms: number | null) => Math.round((ms ?? 0) / 1000);
	return seconds(server.lastPlayDate) > seconds(current.lastPlayDate);
}

/**
 * What to do with the server's last-played book after a root fetch, as iOS
 * does (SyncService.handleSyncedLastPlayed, ListSyncRefreshService):
 * - `reload`: it's the book in the player and was played more recently
 *   elsewhere. Reload it at that position, even mid-playback (playing on if
 *   it was), so our next save can't overwrite the newer position.
 * - `switch`: it's another book, played more recently than ours. Load it,
 *   paused, but only when nothing is playing. (iOS switches whatever the
 *   dates; here a play of ours that hasn't reached the server yet, such as a
 *   parked update, must not be swapped for an older book.)
 * - null: nothing to do.
 *
 * `current` must be the player engine's own item. Every save updates it, while
 * the stored row of a root book has already taken the server's date from the
 * root merge that fired this check, so comparing with it never reloads.
 */
export function resumeAction(
	server: { uuid: string; lastPlayDate: number | null },
	current: { uuid: string; lastPlayDate: number | null } | null,
	playing: boolean
): 'reload' | 'switch' | null {
	if (current?.uuid === server.uuid) return serverPlayIsNewer(server, current) ? 'reload' : null;
	return playing || !serverPlayIsNewer(server, current) ? null : 'switch';
}
