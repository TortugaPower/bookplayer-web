/** IndexedDB implementation of the Store interface, for browsers. */
import { openDB, type IDBPDatabase } from 'idb';
import { TABLES, type Store, type Table } from './store';

const DB_NAME = 'bookplayer';
const DB_VERSION = 2;
const BLOBS = 'artworks';
const ALL: Table[] = [
	'library_items',
	'chapters',
	'bookmarks',
	'book_completions',
	'accounts',
	'sync_tasks',
	'kv',
	'external_resources',
	'connections'
];

export async function createIdbStore(): Promise<Store> {
	const db: IDBPDatabase = await openDB(DB_NAME, DB_VERSION, {
		upgrade(db) {
			for (const t of ALL) {
				if (db.objectStoreNames.contains(t)) continue;
				const def = TABLES[t];
				const os = db.createObjectStore(t, { keyPath: def.key });
				for (const ix of def.indexes) os.createIndex(ix.field, ix.field, { unique: !!ix.unique });
			}
			if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS, { keyPath: 'uuid' });
		}
	});

	return {
		secureKv: false,
		get: (t, key) => db.get(t, key),
		getAll: (t) => db.getAll(t),
		getByIndex: (t, ix, v) => db.getAllFromIndex(t, ix, v),
		getOneByIndex: (t, ix, v) => db.getFromIndex(t, ix, v),
		countByIndex: (t, ix, v) => db.countFromIndex(t, ix, v),
		put: async (t, row) => {
			await db.put(t, row);
		},
		putMany: async (t, rows) => {
			const tx = db.transaction(t, 'readwrite');
			for (const r of rows) tx.store.put(r);
			await tx.done;
		},
		delete: (t, key) => db.delete(t, key),
		deleteByIndex: async (t, ix, v) => {
			const tx = db.transaction(t, 'readwrite');
			for (const k of await tx.store.index(ix).getAllKeys(v)) tx.store.delete(k);
			await tx.done;
		},
		clear: (t) => db.clear(t),
		clearAll: async () => {
			const tx = db.transaction([...ALL, BLOBS], 'readwrite');
			await Promise.all([...ALL, BLOBS].map((t) => tx.objectStore(t).clear()));
			await tx.done;
		},
		getBlob: async (id) => (await db.get(BLOBS, id))?.blob ?? null,
		putBlob: async (id, blob) => {
			await db.put(BLOBS, { uuid: id, blob });
		},
		deleteBlob: (id) => db.delete(BLOBS, id)
	};
}
