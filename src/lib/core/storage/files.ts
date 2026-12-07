/**
 * Audio file storage interface. Browsers keep files in the Origin Private
 * File System; the desktop app keeps them under the app data directory and
 * streams them through the app's own `media://` protocol (src-tauri/src/media.rs),
 * which supports Range requests.
 */
import { isTauri } from '../platform';

/**
 * A stored file read a range at a time. A book can be several gigabytes, more
 * than a tab or the desktop's IPC can hold at once, so nothing reads it whole.
 */
export interface StoredFile {
	readonly size: number;
	/** Bytes [start, end), read when asked. Keep ranges small. */
	slice(start: number, end: number): Promise<Blob>;
	/** The whole file as a lazily read Blob, where the platform has one (browsers). */
	readonly blob: Blob | null;
	/**
	 * Desktop: PUT bytes [start, end) to a URL natively, without the bytes
	 * entering the page. The HTTP status, or null when nothing came back.
	 */
	putRange?(url: string, start: number, end: number, signal?: AbortSignal): Promise<number | null>;
}

export interface FileStore {
	write(relativePath: string, blob: Blob): Promise<void>;
	/** Write a stream as it arrives; resolves with the number of bytes written. */
	writeStream(relativePath: string, stream: ReadableStream<Uint8Array>): Promise<number>;
	read(relativePath: string): Promise<Blob | null>;
	open(relativePath: string): Promise<StoredFile | null>;
	exists(relativePath: string): Promise<boolean>;
	delete(relativePath: string): Promise<void>;
	deleteTree(relativePath: string): Promise<void>;
	move(from: string, to: string): Promise<void>;
	/**
	 * A URL the audio element can play. Callers release it with `releaseUrl`.
	 * `name`: the file's own name, for its media type where the store has none.
	 */
	playbackUrl(relativePath: string, name?: string): Promise<string | null>;
	releaseUrl(url: string): void;
	estimate(): Promise<{ usage: number; quota: number } | null>;
	requestPersistence(): Promise<boolean>;
	storageCritical(): Promise<boolean>;
	/**
	 * Desktop: GET a URL straight into `relativePath` natively, the bytes never
	 * entering the page. Nothing is written for a refusal (non-2xx) or a zip by its
	 * type. Throws when no answer came or the transfer broke (nothing left behind).
	 */
	downloadInto?(
		relativePath: string,
		url: string,
		headers: Record<string, string>
	): Promise<NativeDownload>;
}

export interface NativeDownload {
	status: number;
	contentType: string | null;
	/** The first bytes written. */
	head: Uint8Array;
	written: number;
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
