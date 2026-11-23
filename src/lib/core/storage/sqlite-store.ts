/**
 * SQLite implementation of the Store interface, for the Tauri desktop app.
 * Each table holds the row as JSON plus one column per indexed field. Artwork
 * blobs are written to `artworks/<id>` in the app data directory.
 */
import Database from '@tauri-apps/plugin-sql';
import { TABLES, type Store, type Table } from './store';

const ALL = Object.keys(TABLES) as Table[];

function q(name: string): string {
	return `"${name.replace(/"/g, '""')}"`;
}

function indexValue(v: unknown): string | number | null {
	if (v === undefined || v === null) return null;
	if (typeof v === 'number') return v;
	if (typeof v === 'boolean') return v ? 1 : 0;
	return String(v);
}

export async function createSqliteStore(): Promise<Store> {
	const db = await Database.load('sqlite:bookplayer.db');
	const fs = await import('@tauri-apps/plugin-fs');

	for (const t of ALL) {
		const def = TABLES[t];
		const cols = def.indexes.map((ix) => `${q(ix.field)} TEXT`).join(', ');
		await db.execute(
			`CREATE TABLE IF NOT EXISTS ${q(t)} (key TEXT PRIMARY KEY, data TEXT NOT NULL${cols ? ', ' + cols : ''})`
		);
		for (const ix of def.indexes) {
			await db.execute(
				`CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${q(`${t}_${ix.field}`)} ON ${q(t)} (${q(ix.field)})`
			);
		}
	}

	const parse = <T>(rows: { data: string }[]): T[] => rows.map((r) => JSON.parse(r.data) as T);

	async function upsert(t: Table, row: Record<string, unknown>) {
		const def = TABLES[t];
		const key = String(row[def.key]);
		const fields = ['key', 'data', ...def.indexes.map((ix) => ix.field)];
		const values = [
			key,
			JSON.stringify(row),
			...def.indexes.map((ix) => indexValue(row[ix.field]))
		];
		const placeholders = fields.map((_, i) => `$${i + 1}`).join(', ');
		await db.execute(
			`INSERT OR REPLACE INTO ${q(t)} (${fields.map(q).join(', ')}) VALUES (${placeholders})`,
			values
		);
	}

	const artworkPath = (id: string) => `artworks/${id}`;

	return {
		secureKv: true,
		get: async (t, key) =>
			parse<never>(await db.select(`SELECT data FROM ${q(t)} WHERE key = $1`, [key]))[0],
		// By key, like IndexedDB: INSERT OR REPLACE gives a rewritten row a new rowid,
		// so without an order every save would move it to the end.
		getAll: async (t) => parse(await db.select(`SELECT data FROM ${q(t)} ORDER BY key`)),
		getByIndex: async (t, ix, v) =>
			parse(await db.select(`SELECT data FROM ${q(t)} WHERE ${q(ix)} = $1`, [indexValue(v)])),
		getOneByIndex: async (t, ix, v) =>
			parse<never>(
				await db.select(`SELECT data FROM ${q(t)} WHERE ${q(ix)} = $1 LIMIT 1`, [indexValue(v)])
			)[0],
		countByIndex: async (t, ix, v) => {
			const rows = await db.select<{ n: number }[]>(
				`SELECT COUNT(*) AS n FROM ${q(t)} WHERE ${q(ix)} = $1`,
				[indexValue(v)]
			);
			return rows[0]?.n ?? 0;
		},
		put: (t, row) => upsert(t, row as Record<string, unknown>),
		putMany: async (t, rows) => {
			for (const r of rows) await upsert(t, r as Record<string, unknown>);
		},
		delete: async (t, key) => {
			await db.execute(`DELETE FROM ${q(t)} WHERE key = $1`, [key]);
		},
		deleteByIndex: async (t, ix, v) => {
			await db.execute(`DELETE FROM ${q(t)} WHERE ${q(ix)} = $1`, [indexValue(v)]);
		},
		clear: async (t) => {
			await db.execute(`DELETE FROM ${q(t)}`);
		},
		clearAll: async () => {
			for (const t of ALL) await db.execute(`DELETE FROM ${q(t)}`);
			try {
				await fs.remove('artworks', { baseDir: fs.BaseDirectory.AppData, recursive: true });
			} catch {
				/* nothing stored yet */
			}
		},
		getBlob: async (id) => {
			try {
				const bytes = await fs.readFile(artworkPath(id), { baseDir: fs.BaseDirectory.AppData });
				return new Blob([bytes as BlobPart], { type: 'image/jpeg' });
			} catch {
				return null;
			}
		},
		putBlob: async (id, blob) => {
			await fs.mkdir('artworks', { baseDir: fs.BaseDirectory.AppData, recursive: true });
			await fs.writeFile(artworkPath(id), new Uint8Array(await blob.arrayBuffer()), {
				baseDir: fs.BaseDirectory.AppData
			});
		},
		deleteBlob: async (id) => {
			try {
				await fs.remove(artworkPath(id), { baseDir: fs.BaseDirectory.AppData });
			} catch {
				/* already gone */
			}
		}
	};
}
