/**
 * What the Integrations page should do on arrival: open the add-server flow
 * for a type ("Server not connected" → Connect), filled in from the account's
 * saved server when the book's `hostId` is known.
 */
import type { ServerKind } from '$lib/core/integrations/media-servers';

export const integrationsIntent = $state<{ add: ServerKind | null; hostId: string | null }>({
	add: null,
	hostId: null
});

export function showIntegrations(
	add: ServerKind | null = null,
	hostId: string | null = null
): void {
	integrationsIntent.add = add;
	integrationsIntent.hostId = hostId;
}
