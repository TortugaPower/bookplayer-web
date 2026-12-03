/**
 * Names for books imported from a media server, as the phone apps make them
 * (iOS MediaServerFileNames, Android VirtualImportManager and FilenameUtils),
 * so the same server item gets the same relativePath everywhere and sync sees
 * one book, not two.
 */

/** Reserved characters become `_`, runs of `_` collapse, leading or trailing `_` and `.` go. */
export function sanitize(name: string): string {
	const s = name
		.replace(/[<>:"/\\|?*]/g, '_')
		.replace(/__+/g, '_')
		.replace(/^[_.]+|[_.]+$/g, '');
	return s || 'untitled_file';
}

/** `name` split at its last dot, as Kotlin's substringBeforeLast('.') / substringAfterLast('.', ""). */
export function splitExtension(name: string): { stem: string; ext: string } {
	const dot = name.lastIndexOf('.');
	return dot < 0 ? { stem: name, ext: '' } : { stem: name.slice(0, dot), ext: name.slice(dot + 1) };
}

/** `name`, or `<stem>-2.<ext>`, `-3`, … when an earlier one took it. */
function uniqueName(name: string, used: Set<string>): string {
	const { stem, ext } = splitExtension(name);
	let candidate = name;
	for (let n = 2; used.has(candidate); n++)
		candidate = !ext || stem === name ? `${name}-${n}` : `${stem}-${n}.${ext}`;
	used.add(candidate);
	return candidate;
}

/**
 * The names a volume's books are stored under, one per file in the server's
 * order: each file's path inside the item's folder, flattened (`Disc 1/01.mp3`
 * → `Disc 1 - 01.mp3`), since a volume holds books, not folders. Also how a
 * volume's book finds the file it plays.
 */
export function volumeChildFileNames(relativePaths: string[]): string[] {
	const used = new Set<string>();
	return relativePaths.map((p) =>
		uniqueName(
			sanitize(
				p
					.split(/[/\\]/)
					.filter((part) => part.trim())
					.join(' - ')
			),
			used
		)
	);
}
