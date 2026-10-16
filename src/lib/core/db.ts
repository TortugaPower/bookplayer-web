/**
 * Database facade. Browsers use IndexedDB, the desktop app uses SQLite; both
 * sit behind the Store interface in storage/store.ts.
 */
import { getStore } from './storage/store';

export { getStore };

/** Wipe everything. Used on account deletion. */
export async function clearDatabase(): Promise<void> {
	await (await getStore()).clearAll();
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
	const row = await (await getStore()).get<{ key: string; value: T }>('kv', key);
	return row?.value;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
	await (await getStore()).put('kv', { key, value });
}

export async function kvDelete(key: string): Promise<void> {
	await (await getStore()).delete('kv', key);
}
