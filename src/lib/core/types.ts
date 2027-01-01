/**
 * Shared entity types. Field names match the Android app's Room entities and
 * the backend's wire payloads so the web client is a first-class sync peer.
 */

export enum ItemType {
	/** Browsable only, never playable. */
	FOLDER = 0,
	/** A folder played as one book. */
	BOUND = 1,
	/** One audio file. */
	BOOK = 2
}

export enum Tier {
	FREE = 'FREE',
	PLUS = 'PLUS',
	LITE = 'LITE',
	PRO = 'PRO'
}

export interface LibraryItem {
	uuid: string;
	title: string;
	/**
	 * Books: author. Containers: bare child count as a string, or what a phone wrote
	 * there (a bound book's typed author, a count in its own language).
	 */
	author: string | null;
	/** Seconds. Containers hold the sum of their children. */
	duration: number;
	/** Whole-book seconds, a bound book's own. Folders hold the sum of their children. */
	currentTime: number;
	/** 0..1 locally. The wire uses 0..100. */
	percentCompleted: number;
	/** Path under the library root. Nesting is derived from it. */
	relativePath: string;
	/** Presigned cloud URL. Short-lived; refreshed on demand. */
	remoteURL: string | null;
	/** Remote artwork URL. Local artwork lives in the artwork store keyed by uuid. */
	artworkURL: string | null;
	originalFileName: string | null;
	orderRank: number;
	isFinished: boolean;
	/** Epoch milliseconds locally, epoch seconds on the wire. */
	lastPlayDate: number | null;
	parentFolderUuid: string | null;
	type: ItemType;
	/** True once the file bytes exist on the server. */
	synced: boolean;
	/** True when the audio bytes are stored in the Origin Private File System. */
	hasLocalFile: boolean;
}

export interface Chapter {
	id: string;
	bookUuid: string;
	title: string;
	/** Seconds, file-local. */
	start: number;
	duration: number;
	index: number;
}

export enum BookmarkType {
	USER = 'USER',
	PLAY = 'PLAY',
	SKIP = 'SKIP',
	SLEEP = 'SLEEP'
}

export interface Bookmark {
	id: string;
	bookUuid: string;
	/** Whole-book seconds. */
	time: number;
	note: string | null;
	type: BookmarkType;
	/** False after a delete, until the server has acknowledged it. */
	active: boolean;
}

export interface Account {
	id: string;
	email: string;
	tier: Tier;
	revenuecatId: string | null;
}

export interface BookCompletion {
	id: string;
	bookUuid: string;
	completedAt: number;
}

export type TaskStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export type JobType =
	| 'sync_identifiers'
	| 'fetch_contents'
	| 'upload_metadata'
	| 'update'
	| 'move'
	| 'delete'
	| 'delete_shallow'
	| 'rename_folder'
	| 'set_bookmark'
	| 'delete_bookmark'
	| 'match_uuids'
	| 'upload_file'
	| 'upload_artwork'
	| 'download_file'
	| 'upload_preference'
	| 'fetch_preferences'
	| 'upload_external_resource'
	| 'delete_external_resource'
	| 'hardcover_auto_match'
	| 'hardcover_update_status'
	| 'external_update';

/** `hardcover` and `servers` run without a BookPlayer account, like on Android. */
export type QueueKey = 'sync' | 'file' | 'preferences' | 'hardcover' | 'servers';

export interface SyncTask {
	id: string;
	/** Dedup key. Update tasks use `update:<uuid>` so later edits merge into them. */
	taskID: string;
	queueKey: QueueKey;
	jobType: JobType;
	position: number;
	payload: Record<string, unknown>;
	status: TaskStatus;
	createdAt: number;
	errorMessage: string | null;
	attempts: number;
	/**
	 * What a FAILED task holds back until Retry or the next launch: itself only,
	 * every later task in its queue, or every queue of the account.
	 */
	pause?: TaskPause;
}

export type TaskPause = 'task' | 'queue' | 'account';

/** Wire shape of a library item as the backend sends and receives it. */
export interface SyncableItem {
	uuid?: string;
	relativePath: string;
	title?: string;
	details?: string;
	originalFileName?: string;
	duration?: number;
	currentTime?: number;
	/** 0..100 */
	percentCompleted?: number;
	isFinished?: boolean;
	orderRank?: number;
	type?: number;
	url?: string | null;
	thumbnail?: string | null;
	speed?: number;
	/** Epoch seconds. */
	lastPlayDateTimestamp?: number | null;
	synced?: boolean;
	/** Active links to other services. Absent on older payloads. */
	externalResources?: ExternalResourceWire[];
}

/** A library item's link to another service: a Hardcover book or a media-server item. */
export interface ExternalResource {
	/** `<libraryItemUuid>:<providerName>`; one link per provider per item, as on Android. */
	id: string;
	libraryItemUuid: string;
	/** `hardcover`, `jellyfin` or `audiobookshelf`. */
	providerName: string;
	providerId: string;
	/** `stream`, `synced`, `downloaded`; Hardcover also uses `library`, `reading` and `read`. */
	syncStatus: string;
	/** Epoch milliseconds locally, ISO string on the wire. */
	lastSyncedAt: number | null;
	processedFile: boolean;
	/** Media-server identity shared across devices. Null for Hardcover. */
	hostId: string | null;
}

export interface ExternalResourceWire {
	providerName: string;
	providerId: string;
	syncStatus: string;
	lastSyncedAt: string | null;
	processedFile: boolean;
	hostId: string | null;
}

export interface ContentsResponse {
	content: SyncableItem[];
	lastItemPlayed?: SyncableItem | null;
}

export type SortMode = 'metadataTitle' | 'fileName' | 'mostRecent' | 'custom';

export interface SortPreference {
	sort: SortMode;
	reversed: boolean;
}
