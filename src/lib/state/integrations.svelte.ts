/**
 * What the Settings page should do on arrival: scroll to Integrations, and
 * maybe open the add-server flow for a type ("Server not connected" → Connect).
 */
import type { ServerKind } from '$lib/core/integrations/media-servers';

export const integrationsIntent = $state<{ focus: boolean; add: ServerKind | null }>({
	focus: false,
	add: null
});

export function showIntegrations(add: ServerKind | null = null): void {
	integrationsIntent.focus = true;
	integrationsIntent.add = add;
}
