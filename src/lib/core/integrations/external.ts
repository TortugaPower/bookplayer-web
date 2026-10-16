/**
 * Links between library items and other services (external resources). One
 * link per provider per item, as on Android. Changes are mirrored to the
 * BookPlayer API for subscribed accounts so iOS and Android see them; the
 * server is authoritative per provider when a fetch brings them back.
 */
import { getStore } from '../db';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { enqueue } from '../sync/outbox';
import { Tier, type ExternalResource, type ExternalResourceWire } from '../types';

type Listener = (itemUuid: string) => void;
const listeners = new Set<Listener>();
export function onResourcesChange(l: Listener): () => void {
	listeners.add(l);
	return () => listeners.delete(l);
}
function notify(itemUuid: string) {
	for (const l of listeners) l(itemUuid);
}

const rowId = (itemUuid: string, provider: string) => `${itemUuid}:${provider}`;

async function canMirror(): Promise<boolean> {
	return can.cloudSync((await loadAccount())?.tier ?? Tier.FREE);
}

export async function resourcesOf(itemUuid: string): Promise<ExternalResource[]> {
	return (await getStore()).getByIndex<ExternalResource>(
		'external_resources',
		'libraryItemUuid',
		itemUuid
	);
}

export async function getResource(
	itemUuid: string,
	provider: string
): Promise<ExternalResource | undefined> {
	return (await getStore()).get<ExternalResource>('external_resources', rowId(itemUuid, provider));
}

export function toResourceWire(r: ExternalResource): ExternalResourceWire & { uuid: string } {
	return {
		uuid: r.libraryItemUuid,
		providerName: r.providerName,
		providerId: r.providerId,
		syncStatus: r.syncStatus,
		lastSyncedAt: r.lastSyncedAt ? new Date(r.lastSyncedAt).toISOString() : null,
		processedFile: r.processedFile,
		hostId: r.hostId
	};
}

export async function queueResourceUpload(r: ExternalResource): Promise<void> {
	if (!(await canMirror())) return;
	await enqueue(
		'upload_external_resource',
		toResourceWire(r) as unknown as Record<string, unknown>,
		`external:${r.libraryItemUuid}:${r.providerName}`
	);
}

async function queueResourceDelete(r: ExternalResource): Promise<void> {
	if (!(await canMirror())) return;
	await enqueue(
		'delete_external_resource',
		{ uuid: r.libraryItemUuid, providerName: r.providerName, providerId: r.providerId },
		`external_delete:${r.libraryItemUuid}:${r.providerName}`
	);
}

/**
 * Link an item. The same provider id again is a no-op; a different id
 * replaces the old link (deleted on the server too).
 */
export async function saveResource(
	input: Omit<ExternalResource, 'id' | 'lastSyncedAt' | 'processedFile' | 'hostId'> &
		Partial<Pick<ExternalResource, 'lastSyncedAt' | 'processedFile' | 'hostId'>>,
	opts: { mirror?: boolean } = {}
): Promise<ExternalResource> {
	const store = await getStore();
	const existing = await getResource(input.libraryItemUuid, input.providerName);
	if (existing && existing.providerId === input.providerId) return existing;
	if (existing && opts.mirror !== false) await queueResourceDelete(existing);
	const row: ExternalResource = {
		id: rowId(input.libraryItemUuid, input.providerName),
		lastSyncedAt: null,
		processedFile: false,
		hostId: null,
		...input
	};
	await store.put('external_resources', row);
	if (opts.mirror !== false) await queueResourceUpload(row);
	notify(row.libraryItemUuid);
	return row;
}

/** Change a link's local status marker without telling the server. */
export async function setResourceStatus(r: ExternalResource, syncStatus: string): Promise<void> {
	await (await getStore()).put('external_resources', { ...r, syncStatus });
}

export async function deleteResource(itemUuid: string, provider: string): Promise<void> {
	const existing = await getResource(itemUuid, provider);
	if (!existing) return;
	await (await getStore()).delete('external_resources', existing.id);
	await queueResourceDelete(existing);
	notify(itemUuid);
}

/**
 * Apply the server's links for one item: providers the server no longer has
 * are dropped, the rest take the server's values. A null or numeric (legacy
 * row id) hostId and a null lastSyncedAt keep the local value.
 */
export async function mergeResourcesFromWire(
	itemUuid: string,
	remote: ExternalResourceWire[]
): Promise<void> {
	const store = await getStore();
	const locals = await resourcesOf(itemUuid);
	const names = new Set(remote.map((r) => r.providerName));
	let changed = false;
	for (const l of locals)
		if (!names.has(l.providerName)) {
			await store.delete('external_resources', l.id);
			changed = true;
		}
	for (const r of remote) {
		const local = locals.find((l) => l.providerName === r.providerName);
		const parsed = r.lastSyncedAt ? Date.parse(r.lastSyncedAt) : NaN;
		const row: ExternalResource = {
			id: rowId(itemUuid, r.providerName),
			libraryItemUuid: itemUuid,
			providerName: r.providerName,
			providerId: String(r.providerId),
			syncStatus: r.syncStatus,
			processedFile: !!r.processedFile,
			lastSyncedAt: Number.isFinite(parsed) ? parsed : (local?.lastSyncedAt ?? null),
			hostId: r.hostId && !/^\d+$/.test(r.hostId) ? r.hostId : (local?.hostId ?? null)
		};
		if (JSON.stringify(row) !== JSON.stringify(local)) {
			await store.put('external_resources', row);
			changed = true;
		}
	}
	if (changed) notify(itemUuid);
}

/** Every local link, for the account-wide identifier sync. */
export async function allResources(): Promise<ExternalResource[]> {
	return (await getStore()).getAll<ExternalResource>('external_resources');
}
