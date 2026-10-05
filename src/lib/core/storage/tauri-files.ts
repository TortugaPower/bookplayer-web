/**
 * Desktop implementation of FileStore over the app data directory
 * (`<AppData>/processed/<relativePath>`), served to the audio element through
 * Tauri's asset protocol.
 */
import { convertFileSrc } from '@tauri-apps/api/core';
import { appDataDir, join } from '@tauri-apps/api/path';
import * as fs from '@tauri-apps/plugin-fs';
import type { FileStore } from './files';

const BASE = { baseDir: fs.BaseDirectory.AppData };
const rel = (p: string) => `processed/${p}`;

async function absolute(p: string): Promise<string> {
	return join(await appDataDir(), rel(p));
}

async function ensureParent(p: string): Promise<void> {
	const dir = rel(p).split('/').slice(0, -1).join('/');
	await fs.mkdir(dir, { ...BASE, recursive: true });
}

export function createTauriFiles(): FileStore {
	return {
		write: async (p, blob) => {
			await ensureParent(p);
			await fs.writeFile(rel(p), new Uint8Array(await blob.arrayBuffer()), BASE);
		},
		read: async (p) => {
			try {
				const bytes = await fs.readFile(rel(p), BASE);
				return new Blob([bytes as BlobPart]);
			} catch {
				return null;
			}
		},
		exists: (p) => fs.exists(rel(p), BASE).catch(() => false),
		delete: async (p) => {
			try {
				await fs.remove(rel(p), BASE);
			} catch {
				/* already gone */
			}
		},
		deleteTree: async (p) => {
			try {
				await fs.remove(rel(p), { ...BASE, recursive: true });
			} catch {
				/* already gone */
			}
		},
		move: async (from, to) => {
			await ensureParent(to);
			await fs.rename(rel(from), rel(to), {
				oldPathBaseDir: fs.BaseDirectory.AppData,
				newPathBaseDir: fs.BaseDirectory.AppData
			});
		},
		playbackUrl: async (p) => {
			if (!(await fs.exists(rel(p), BASE).catch(() => false))) return null;
			return convertFileSrc(await absolute(p));
		},
		releaseUrl: () => undefined,
		estimate: async () => null,
		requestPersistence: async () => true,
		storageCritical: async () => false
	};
}
