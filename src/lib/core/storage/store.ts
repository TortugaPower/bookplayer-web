/**
 * Persistence interface. The browser implements it over IndexedDB, the
 * desktop app over SQLite. Every table is a bag of JSON rows with a primary
 * key and a few indexed fields; that is all the repository, outbox and
 * session need.
 */
import { isTauri } from '../platform';

export type Table =
	| 'library_items'
	| 'chapters'
	| 'bookmarks'
	| 'book_completions'
	| 'accounts'
	| 'sync_tasks'
	| 'kv'
	| 'external_resources'
	| 'connections';

export interface TableDef {
	key: string;
	indexes: { field: string; unique?: boolean }[];
}

export const TABLES: Record<Table, TableDef> = {
	library_items: {
		key: 'uuid',
		indexes: [{ field: 'relativePath', unique: true }, { field: 'lastPlayDate' }]
	},
	chapters: { key: 'id', indexes: [{ field: 'bookUuid' }] },
	bookmarks: { key: 'id', indexes: [{ field: 'bookUuid' }] },
	book_completions: { key: 'id', indexes: [{ field: 'bookUuid' }] },
	accounts: { key: 'id', indexes: [] },
	sync_tasks: {
		key: 'id',
		indexes: [{ field: 'taskID', unique: true }, { field: 'queueKey' }, { field: 'status' }]
	},
	kv: { key: 'key', indexes: [] },
	external_resources: { key: 'id', indexes: [{ field: 'libraryItemUuid' }] },
	/** Hardcover accounts and media servers. Kept on sign-out, like Android. */
	connections: { key: 'id', indexes: [{ field: 'kind' }] }
};

export interface Store {
	get<T>(table: Table, key: string): Promise<T | undefined>;
	getAll<T>(table: Table): Promise<T[]>;
	getByIndex<T>(table: Table, index: string, value: string | number): Promise<T[]>;
	getOneByIndex<T>(table: Table, index: string, value: string | number): Promise<T | undefined>;
	countByIndex(table: Table, index: string, value: string | number): Promise<number>;
	put<T extends object>(table: Table, row: T): Promise<void>;
	putMany<T extends object>(table: Table, rows: T[]): Promise<void>;
	delete(table: Table, key: string): Promise<void>;
	deleteByIndex(table: Table, index: string, value: string | number): Promise<void>;
	clear(table: Table): Promise<void>;
	clearAll(): Promise<void>;
	/** Artwork blobs live outside the row tables. */
	getBlob(id: string): Promise<Blob | null>;
	putBlob(id: string, blob: Blob): Promise<void>;
	deleteBlob(id: string): Promise<void>;
	/** True when secrets stored in `kv` are already protected by the platform. */
	readonly secureKv: boolean;
}

let storePromise: Promise<Store> | null = null;

export function getStore(): Promise<Store> {
	if (!storePromise) {
		storePromise = isTauri()
			? import('./sqlite-store').then((m) => m.createSqliteStore())
			: import('./idb-store').then((m) => m.createIdbStore());
	}
	return storePromise;
}
