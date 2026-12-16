/**
 * Media-server addresses, as Android builds them (ServerAddress.kt,
 * ExternalServiceUtils.canonicalServerKey): http or https only, no userinfo,
 * query or fragment, an empty port means none, the path normalized without a
 * trailing slash. Pasting a full URL into the host field splits it.
 */

export type Scheme = 'https' | 'http';

export interface AddressFields {
	scheme: Scheme;
	/** Host, optionally with a path: `media.example.com/jellyfin`. */
	host: string;
	/** Digits only; empty means the scheme's default. */
	port: string;
}

/** Split a pasted full URL into fields; anything else is kept as the host. */
export function splitPasted(fields: AddressFields): AddressFields {
	const raw = fields.host.trim();
	if (!/^https?:\/\//i.test(raw)) return { ...fields, host: raw };
	try {
		const u = new URL(raw);
		const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
		return {
			scheme: u.protocol === 'http:' ? 'http' : 'https',
			host: u.hostname + path,
			port: u.port
		};
	} catch {
		return { ...fields, host: raw };
	}
}

/** The server's base URL with a trailing slash, or null when the fields are not a valid address. */
export function buildServerUrl(fields: AddressFields): string | null {
	const f = splitPasted(fields);
	const host = f.host.trim();
	if (!host || /[\s@?#]/.test(host)) return null;
	if (f.port && (!/^\d+$/.test(f.port) || Number(f.port) < 1 || Number(f.port) > 65535))
		return null;
	const slash = host.indexOf('/');
	let hostname = slash >= 0 ? host.slice(0, slash) : host;
	const path = slash >= 0 ? host.slice(slash).replace(/\/+$/, '') : '';
	// A bare IPv6 address gains brackets.
	if (hostname.includes(':') && !hostname.startsWith('[')) hostname = `[${hostname}]`;
	try {
		const u = new URL(`${f.scheme}://${hostname}${f.port ? `:${f.port}` : ''}${path}`);
		return `${u.origin}${u.pathname.replace(/\/+$/, '')}/`;
	} catch {
		return null;
	}
}

/** Fields back from a saved URL, for editing. */
export function fieldsFromUrl(url: string): AddressFields {
	try {
		const u = new URL(url);
		const path = u.pathname.replace(/\/+$/, '');
		return {
			scheme: u.protocol === 'http:' ? 'http' : 'https',
			host: u.hostname + path,
			port: u.port
		};
	} catch {
		return { scheme: 'https', host: url, port: '' };
	}
}

/** `scheme://host[:port]path`, lower-cased, default ports and trailing slash dropped. */
export function canonicalServerKey(url: string): string {
	try {
		const u = new URL(url.trim());
		const scheme = u.protocol.replace(':', '').toLowerCase();
		const host = u.hostname.toLowerCase();
		const port =
			u.port &&
			!((scheme === 'https' && u.port === '443') || (scheme === 'http' && u.port === '80'))
				? `:${u.port}`
				: '';
		const path = u.pathname.replace(/\/+$/, '');
		return `${scheme}://${host}${port}${path}`;
	} catch {
		return url.trim().replace(/\/+$/, '').toLowerCase();
	}
}

/**
 * The address sent to the account: the connection's URL without user,
 * password, query or fragment, and no trailing slash. Its case is kept.
 */
export function savedServerUrl(url: string): string {
	try {
		const u = new URL(url.trim());
		return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
	} catch {
		return url.trim().replace(/\/+$/, '');
	}
}

/**
 * True when this page is https and the server plain http. Safari blocks those
 * requests outright, localhost included, before anything is sent ("Load
 * failed", nothing in the network log); Chrome only exempts loopback.
 */
export function blockedAsMixedContent(url: string): boolean {
	if (typeof location === 'undefined' || location.protocol !== 'https:') return false;
	try {
		return new URL(url).protocol === 'http:';
	} catch {
		return false;
	}
}
