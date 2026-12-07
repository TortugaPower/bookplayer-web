/**
 * Default artwork for video books: a frame grabbed from the file itself.
 * Used at import, when a file is re-attached, and lazily for video items
 * that still have no artwork.
 */
import { isVideoFile, withMediaType } from '../paths';
import type { LibraryItem } from '../types';
import { audioUrl } from './audio';
import { getFiles } from '../storage/files';
import * as repo from './repository';

function once(el: HTMLMediaElement, event: string, ms: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${event} timeout`)), ms);
		const onError = () => {
			clearTimeout(timer);
			reject(new Error('media error'));
		};
		el.addEventListener(
			event,
			() => {
				clearTimeout(timer);
				el.removeEventListener('error', onError);
				resolve();
			},
			{ once: true }
		);
		el.addEventListener('error', onError, { once: true });
	});
}

/** Resolve once the element has actually presented a frame after a seek. */
function presented(v: HTMLVideoElement, ms = 4000): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		const done = () => {
			clearTimeout(timer);
			resolve();
		};
		const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => void })
			.requestVideoFrameCallback;
		if (typeof rvfc === 'function') rvfc.call(v, done);
		else requestAnimationFrame(() => requestAnimationFrame(done));
	});
}

/** Mean luminance 0..255 of a canvas, sampled on a small copy. */
function brightness(source: HTMLCanvasElement | HTMLVideoElement, w: number, h: number): number {
	const c = document.createElement('canvas');
	c.width = 32;
	c.height = 32;
	const ctx = c.getContext('2d', { willReadFrequently: true });
	if (!ctx) return 255;
	ctx.drawImage(source, 0, 0, w, h, 0, 0, 32, 32);
	const d = ctx.getImageData(0, 0, 32, 32).data;
	let sum = 0;
	for (let i = 0; i < d.length; i += 4)
		sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
	return sum / (d.length / 4);
}

const DARK = 12;

/**
 * Grab a frame that is not black. Tries a few points through the file,
 * starting about a tenth of the way in so a black lead-in is skipped.
 * Returns null for audio-only files or when the browser cannot decode the video.
 *
 * Takes the file in hand, or a stored file's playback URL, which the element
 * reads only as far as it needs: on desktop, reading the file instead loaded the
 * whole video into the page for one frame.
 */
export async function captureVideoFrame(
	source: Blob | string,
	maxSize = 720
): Promise<Blob | null> {
	if (typeof document === 'undefined') return null;
	const url = typeof source === 'string' ? source : URL.createObjectURL(source);
	const v = document.createElement('video');
	try {
		// The desktop's media:// is another origin: without CORS (it allows any) the
		// canvas would be tainted and give no image.
		v.crossOrigin = 'anonymous';
		v.muted = true;
		v.playsInline = true;
		v.preload = 'auto';
		v.src = url;
		await once(v, 'loadedmetadata', 10_000);
		if (!v.videoWidth || !v.videoHeight) return null;
		const d = Number.isFinite(v.duration) ? v.duration : 0;
		const scale = Math.min(1, maxSize / Math.max(v.videoWidth, v.videoHeight));
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(v.videoWidth * scale);
		canvas.height = Math.round(v.videoHeight * scale);
		const ctx = canvas.getContext('2d');
		if (!ctx) return null;
		let best: { blob: Blob; lum: number } | null = null;
		for (const fraction of [0.1, 0.25, 0.5, 0.75]) {
			v.currentTime = Math.min(Math.max(1, d * fraction), Math.max(0, d - 0.5));
			await once(v, 'seeked', 10_000);
			await presented(v);
			ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
			const lum = brightness(canvas, canvas.width, canvas.height);
			const out = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob(resolve, 'image/jpeg', 0.86)
			);
			if (!out) continue;
			if (!best || lum > best.lum) best = { blob: out, lum };
			if (lum >= DARK) break;
		}
		return best?.blob ?? null;
	} catch (err) {
		console.warn('Video frame capture failed', err);
		return null;
	} finally {
		v.removeAttribute('src');
		v.load();
		if (typeof source !== 'string') URL.revokeObjectURL(url);
	}
}

/** True when a stored image is essentially black (an earlier failed capture). */
async function isBlackImage(blob: Blob): Promise<boolean> {
	try {
		const bmp = await createImageBitmap(blob);
		const c = document.createElement('canvas');
		c.width = bmp.width;
		c.height = bmp.height;
		c.getContext('2d')?.drawImage(bmp, 0, 0);
		const lum = brightness(c, bmp.width, bmp.height);
		bmp.close();
		return lum < DARK;
	} catch {
		return false;
	}
}

/** Give a video item a frame as artwork if it has none (or only a black one). Safe to call often. */
const inFlight = new Set<string>();
export async function ensureVideoArtwork(item: LibraryItem, file?: Blob): Promise<void> {
	if (!isVideoFile(item.originalFileName ?? item.relativePath)) return;
	if (inFlight.has(item.uuid)) return;
	inFlight.add(item.uuid);
	try {
		const existing = await repo.getArtwork(item.uuid);
		if (existing && !(await isBlackImage(existing))) return;
		const name = item.originalFileName ?? item.relativePath;
		let frame: Blob | null;
		if (file) {
			// A stored copy has no type, and Safari won't decode an untyped MP4 or MOV.
			frame = await captureVideoFrame(withMediaType(file, name));
		} else {
			// The stored file through its playback URL, typed like playback's.
			const url = await audioUrl(item);
			if (!url) return;
			try {
				frame = await captureVideoFrame(url);
			} finally {
				(await getFiles()).releaseUrl(url);
			}
		}
		if (frame) await repo.putArtwork(item.uuid, frame);
	} finally {
		inFlight.delete(item.uuid);
	}
}
