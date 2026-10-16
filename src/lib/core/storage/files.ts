/**
 * Audio file storage interface. Browsers keep files in the Origin Private
 * File System; the desktop app keeps them under the app data directory and
 * streams them through Tauri's asset protocol, which supports Range requests.
 */
import { isTauri } from '../platform';

export interface FileStore {
	write(relativePath: string, blob: Blob): Promise<void>;
	read(relativePath: string): Promise<Blob | null>;
	exists(relativePath: string): Promise<boolean>;
	delete(relativePath: string): Promise<void>;
	deleteTree(relativePath: string): Promise<void>;
	move(from: string, to: string): Promise<void>;
	/** A URL the audio element can play. Callers release it with `releaseUrl`. */
	playbackUrl(relativePath: string): Promise<string | null>;
	releaseUrl(url: string): void;
	estimate(): Promise<{ usage: number; quota: number } | null>;
	requestPersistence(): Promise<boolean>;
	storageCritical(): Promise<boolean>;
}

let filesPromise: Promise<FileStore> | null = null;

export function getFiles(): Promise<FileStore> {
	if (!filesPromise) {
		filesPromise = isTauri()
			? import('./tauri-files').then((m) => m.createTauriFiles())
			: import('./opfs').then((m) => m.createOpfsFiles());
	}
	return filesPromise;
}

/** Storage headroom below this is "critically full" and playback progress cannot be saved. */
export const CRITICAL_FREE_BYTES = 50 * 1024 * 1024;
