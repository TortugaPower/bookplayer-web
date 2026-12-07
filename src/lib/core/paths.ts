/**
 * relativePath helpers. Root items have no slash. Children of `A` match `A/x`
 * but not `A/x/y`.
 */

export function parentPath(relativePath: string): string {
	const i = relativePath.lastIndexOf('/');
	return i === -1 ? '' : relativePath.slice(0, i);
}

export function baseName(relativePath: string): string {
	const i = relativePath.lastIndexOf('/');
	return i === -1 ? relativePath : relativePath.slice(i + 1);
}

export function isDirectChild(parent: string, candidate: string): boolean {
	if (parent === '') return !candidate.includes('/');
	if (!candidate.startsWith(parent + '/')) return false;
	return !candidate.slice(parent.length + 1).includes('/');
}

export function isDescendant(parent: string, candidate: string): boolean {
	if (parent === '') return true;
	return candidate.startsWith(parent + '/');
}

export function joinPath(parent: string, name: string): string {
	return parent === '' ? name : `${parent}/${name}`;
}

/** Every ancestor path from the nearest parent up to (but excluding) the root. */
export function ancestors(relativePath: string): string[] {
	const out: string[] = [];
	let p = parentPath(relativePath);
	while (p !== '') {
		out.push(p);
		p = parentPath(p);
	}
	return out;
}

export function stripExtension(name: string): string {
	const i = name.lastIndexOf('.');
	return i <= 0 ? name : name.slice(0, i);
}

export function extension(name: string): string {
	const i = name.lastIndexOf('.');
	return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

/** Accepted import extensions, as on Android. */
export const AUDIO_EXTENSIONS = new Set([
	'mp3',
	'm4a',
	'm4b',
	'aac',
	'ogg',
	'oga',
	'opus',
	'flac',
	'wav',
	'mp4',
	'3gp',
	'amr',
	'mka',
	'webm',
	'mid',
	'mkv',
	'm4v',
	'mov'
]);

export function isAudioFile(name: string): boolean {
	return AUDIO_EXTENSIONS.has(extension(name));
}

/** Files the player renders with a video surface as well as sound. */
export const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', '3gp']);

export function isVideoFile(name: string): boolean {
	return VIDEO_EXTENSIONS.has(extension(name));
}

/**
 * The media type to play a file as, from its name. Stored copies are named by
 * id, so the browser gives them no type, and Safari won't play an MP4 (M4B,
 * M4A) without one. Null where browsers agree on no type: left to sniffing.
 */
export function mediaType(name: string): string | null {
	switch (extension(name)) {
		case 'mp3':
			return 'audio/mpeg';
		case 'm4a':
		case 'm4b':
			return 'audio/mp4';
		case 'aac':
			return 'audio/aac';
		case 'mp4':
		case 'm4v':
			return 'video/mp4';
		case 'mov':
			return 'video/quicktime';
		case 'ogg':
		case 'oga':
		case 'opus':
			return 'audio/ogg';
		case 'flac':
			return 'audio/flac';
		case 'wav':
			return 'audio/wav';
		case 'webm':
			return 'video/webm';
		case '3gp':
			return 'video/3gpp';
		default:
			return null;
	}
}

/** The blob, typed from `name` when it has no type of its own. A slice: nothing is copied. */
export function withMediaType(blob: Blob, name: string): Blob {
	const type = mediaType(name);
	return type && !blob.type ? blob.slice(0, blob.size, type) : blob;
}

/** Natural-order comparator: "Chapter 2" sorts before "Chapter 10". */
export const naturalCompare = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: 'base'
}).compare;
