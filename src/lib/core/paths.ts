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

/** Natural-order comparator: "Chapter 2" sorts before "Chapter 10". */
export const naturalCompare = new Intl.Collator(undefined, {
	numeric: true,
	sensitivity: 'base'
}).compare;
