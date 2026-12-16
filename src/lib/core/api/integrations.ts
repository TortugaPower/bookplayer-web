import { http } from './client';

/**
 * A media server saved on the account (/v1/user/integrations), so another
 * device can connect to it with only the password. Never holds the password
 * or token: those stay on the device.
 */
export interface SavedServer {
	/** The account's uuid for this server. An older API may not send one. */
	uuid: string | null;
	/** The `hostId` the server's external resources carry. */
	hostId: string;
	providerName: string;
	url: string;
	port: number | null;
	username: string | null;
	headers: Record<string, string>;
	updatedAt: string | null;
}

/** What PUT takes. The API drops any other field; a password is never sent. */
export type SavedServerInput = Omit<SavedServer, 'updatedAt'>;

interface SavedServerWire {
	uuid?: string | null;
	hostId?: string;
	providerName?: string;
	url?: string;
	port?: number | null;
	username?: string | null;
	headers?: Record<string, string> | null;
	updatedAt?: string | null;
}

/**
 * Any entry with a hostId: the account keys servers by it, so one with no url
 * or provider is still there (never taken for removed). Only complete ones
 * are offered for sign-in.
 */
function decode(w: SavedServerWire): SavedServer | null {
	if (!w.hostId) return null;
	return {
		uuid: w.uuid ? w.uuid.toLowerCase() : null,
		hostId: w.hostId,
		providerName: w.providerName ?? '',
		url: w.url ?? '',
		port: typeof w.port === 'number' ? w.port : null,
		username: w.username ?? null,
		headers: w.headers ?? {},
		updatedAt: w.updatedAt ?? null
	};
}

export const integrationsApi = {
	list: (signal?: AbortSignal) =>
		http
			.get<{ integrations?: SavedServerWire[] } | string | null>('/user/integrations', { signal })
			.then((r) => {
				// Anything but a list (a captive portal's page, a changed API) is a
				// failed read, never "no servers saved".
				if (!r || typeof r !== 'object' || !Array.isArray(r.integrations))
					throw new Error('Unexpected answer from /user/integrations');
				return r.integrations.map(decode).filter((s): s is SavedServer => s !== null);
			}),

	/** Creates or replaces the server with this `hostId`. Safe to send again. */
	put: (body: SavedServerInput) =>
		http
			.put<{ integration?: SavedServerWire }>('/user/integrations', body)
			.then((r) => (r.integration ? decode(r.integration) : null)),

	/** Succeeds also when the server was never saved or is already removed. */
	remove: (hostId: string) => http.delete<unknown>('/user/integrations', { hostId })
};
