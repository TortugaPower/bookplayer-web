/**
 * What the Integrations page should do on arrival: open the add-server flow
 * for a type ("Server not connected" → Connect).
 */
import type { ServerKind } from '$lib/core/integrations/media-servers';

export const integrationsIntent = $state<{ add: ServerKind | null }>({ add: null });

export function showIntegrations(add: ServerKind | null = null): void {
	integrationsIntent.add = add;
}
