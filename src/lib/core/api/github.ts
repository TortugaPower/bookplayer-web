/** Public GitHub data for the Tip Jar's contributors, as on Android. */
import { appFetch } from '../net';

export interface Contributor {
	login: string;
	avatarUrl: string;
	url: string;
}

const REPO = 'TortugaPower/BookPlayer';

/** The repository's contributors; empty when GitHub can't be reached. */
export async function contributors(): Promise<Contributor[]> {
	try {
		const res = await appFetch(`https://api.github.com/repos/${REPO}/contributors`, {
			headers: { Accept: 'application/vnd.github+json' }
		});
		if (!res.ok) return [];
		const rows: unknown = await res.json();
		if (!Array.isArray(rows)) return [];
		return (rows as Record<string, unknown>[]).flatMap((r) =>
			typeof r.login === 'string' &&
			typeof r.avatar_url === 'string' &&
			typeof r.html_url === 'string' &&
			r.type !== 'Bot'
				? [{ login: r.login, avatarUrl: r.avatar_url, url: r.html_url }]
				: []
		);
	} catch {
		return [];
	}
}
