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
