/**
 * Playback engine over one HTMLAudioElement. Owns the whole-book timeline,
 * the save cadence, smart rewind, the sleep timer, autoplay, media session and
 * the volume boost gain node. Framework-agnostic: the UI subscribes to
 * `onChange` and renders `state`.
 */
import { getSettings, updateSettings } from '../settings';
import { ItemType, type Bookmark, type Chapter, type LibraryItem } from '../types';
import { extension, isVideoFile } from '../paths';
import { clamp } from '../time';
import * as repo from '../library/repository';
import { getFiles } from '../storage/files';
import { appFetch } from '../net';
import { audioExists, audioOpen, audioUrl } from '../library/audio';
import { ensureVideoArtwork } from '../library/thumbnail';
import { freshRemoteURL, queueUpdate, requestFetch, rollupAndQueue } from '../sync/engine';
import { serverPlayIsNewer } from '../sync/last-played';
import { parseRemote, syntheticChapter } from '../library/metadata';
import { onProgressSaved } from '../integrations/progress';
import { streamSourceFor, type StreamSource } from '../integrations/media-sync';
import {
	buildTimeline,
	chapterIndexAt,
	clampedSkipTarget,
	fileIndexAt,
	isFinishedAt,
	percentFor,
	smartRewindAmount,
	type Timeline
} from './timeline';
import { loadAccount } from '../auth/session';
import { can } from '../auth/tier';
import { Tier } from '../types';

export type SleepMode =
	| { kind: 'off' }
	| { kind: 'countdown'; endsAt: number }
	| { kind: 'chapter'; bookUuid: string; chapterIndex: number };

export type ProblemReason =
	| 'missing'
	| 'unsupported'
	| 'playback'
	| 'refused'
	| 'unreachable'
	/** A server book whose Jellyfin or Audiobookshelf server isn't connected here. */
	| 'server_missing'
	/** A server book whose server is connected here but refused its sign-in. */
	| 'server_expired';

export interface PlaybackProblem {
	/** The book that was being loaded. */
	item: LibraryItem;
	/** The file that failed (differs from `item` inside a bound book). */
	file: LibraryItem;
	reason: ProblemReason;
	/** HTTP status for `refused`, host for `unreachable`, provider for `server_missing` and `server_expired`. */
	detail?: string;
	/** The connection to sign in to again, for `server_expired`. */
	serverId?: string;
	/** True when playback moved on to the next book. */
	skipped: boolean;
}

export interface PlayerState {
	item: LibraryItem | null;
	problem: PlaybackProblem | null;
	/** True when the current file carries video. */
	isVideo: boolean;
	timeline: Timeline | null;
	/** Whole-book seconds. */
	position: number;
	duration: number;
	chapterIndex: number;
	playing: boolean;
	loading: boolean;
	/**
	 * A play was asked for and the book is still loading (the server check, the
	 * chapter read): the controls show Pause, and pausing cancels it, as on iOS.
	 * Only meaningful while `loading`; cleared by a pause and when the load ends.
	 */
	pendingPlay: boolean;
	speed: number;
	volume: number;
	sleep: SleepMode;
	/** Seconds left on a countdown, for the bottom bar. */
	sleepRemaining: number | null;
	error: string | null;
	storageFull: boolean;
	hasNext: boolean;
	hasPrevious: boolean;
}

type Listener = (s: PlayerState) => void;

const SAVE_INTERVAL_MS = 10_000;
/** Seconds played past a re-signed link's failure before another failure gets its own retry. */
const RETRY_AGAIN_AFTER_S = 30;

export class PlayerEngine {
	state: PlayerState = {
		item: null,
		problem: null,
		isVideo: false,
		timeline: null,
		position: 0,
		duration: 0,
		chapterIndex: -1,
		playing: false,
		loading: false,
		pendingPlay: false,
		speed: getSettings().playback_speed,
		volume: getSettings().playback_volume,
		sleep: { kind: 'off' },
		sleepRemaining: null,
		error: null,
		storageFull: false,
		hasNext: false,
		hasPrevious: false
	};

	private audio: HTMLVideoElement | null = null;
	private ctx: AudioContext | null = null;
	private gain: GainNode | null = null;
	private listeners = new Set<Listener>();
	private fileIndex = -1;
	private objectUrl: string | null = null;
	/** Whether a failure in the book being loaded may move on to the next one. */
	private advanceOnFailure = false;
	/** The book to move on to once the user closes the problem that stopped playback. */
	private pendingSkip: { next: LibraryItem; autoplay: boolean } | null = null;
	/** The book `state.timeline` was built for; during a load `state.item` is already the next one. */
	private timelineItem: string | null = null;
	/** Whether the loaded book actually played; one that never started isn't saved as played. */
	private playedThisLoad = false;
	/** The remote URL the element is playing, or null for a local file. */
	private remoteSource: string | null = null;
	/** The remote file already re-signed once after a failure in this load. */
	private resignedFor: string | null = null;
	/** Whole-book seconds where the re-signed link failed: playing well past it allows another retry. */
	private resignedAt: number | null = null;
	private lastSaveAt = 0;
	/**
	 * What a play waits for first (the sync engine's waitForPlay, set by the app):
	 * the server's word on the book pressed, as it stood then, for at most 2 s.
	 * Resolves to the book's stored row, which another device's newer play may have
	 * moved.
	 */
	waitBeforePlay: ((item: LibraryItem) => Promise<LibraryItem | null>) | null = null;
	/** Bumped by each waiting play and by pause: a play still waiting gives way. */
	private playTicket = 0;
	private pausedAt: number | null = null;
	private tickTimer: number | null = null;
	private loadToken = 0;
	/** Bumped each time the player hands over to another book (`handOver`). */
	private handoverId = 0;
	/** The previous book as the last hand-over saved it, for a load that fails. */
	private handoverSnapshot: ReturnType<PlayerEngine['snapshot']> | null = null;
	/** Pause pressed since the last hand-over: a book put back stays paused. */
	private pausedSinceHandover = false;
	private siblings: LibraryItem[] = [];
	/** The list the book of the open problem was loaded with, for playing it again after a fix. */
	private problemSiblings: LibraryItem[] = [];
	private seekingTo: number | null = null;

	constructor() {
		// Edits made elsewhere (title, author, artwork, files) must show up in the
		// player and must not be overwritten by the next progress save.
		if (typeof window !== 'undefined') {
			repo.onLibraryChange(() => void this.refreshItem());
			repo.onArtworkChange((uuid) => {
				if (this.state.item?.uuid === uuid) void this.updateMediaSessionMetadata();
			});
		}
	}

	/**
	 * Playing, or loading a book to play: what the buttons show (Pause), and what a
	 * press decides from. During a hand-over `playing` is false until the book starts.
	 */
	private get wantsPlay(): boolean {
		return this.state.playing || (this.state.loading && this.state.pendingPlay);
	}

	/** Pull the latest metadata for the loaded item, keeping the live playback fields. */
	private async refreshItem(): Promise<void> {
		const current = this.state.item;
		if (!current) return;
		const fresh = await repo.getItem(current.uuid);
		if (!fresh || this.state.item?.uuid !== current.uuid) return;
		const merged: LibraryItem = {
			...fresh,
			currentTime: current.currentTime,
			percentCompleted: current.percentCompleted,
			isFinished: current.isFinished,
			lastPlayDate: current.lastPlayDate
		};
		const changed = (Object.keys(merged) as (keyof LibraryItem)[]).some(
			(k) => merged[k] !== current[k]
		);
		if (!changed) return;
		this.emit({ item: merged });
		void this.updateMediaSessionMetadata();
	}

	onChange(l: Listener): () => void {
		this.listeners.add(l);
		l(this.state);
		return () => this.listeners.delete(l);
	}

	private emit(patch: Partial<PlayerState> = {}) {
		this.state = { ...this.state, ...patch };
		for (const l of this.listeners) l(this.state);
	}

	/**
	 * The one media element. It is a <video> so video books can show their
	 * picture; the UI moves it between a hidden stash, the floating panel and
	 * the book page without interrupting playback.
	 */
	get media(): HTMLVideoElement {
		return this.ensureAudio();
	}

	private ensureAudio(): HTMLVideoElement {
		if (this.audio) return this.audio;
		const a = document.createElement('video');
		a.preload = 'auto';
		a.playsInline = true;
		a.setAttribute('playsinline', '');
		a.preservesPitch = true;
		a.addEventListener('timeupdate', () => this.onTimeUpdate());
		a.addEventListener('ended', () => void this.onEnded());
		// While a pressed book is still loading to play, the muted early start (see
		// loadFileAt) fires these too: they leave `loading` to the load, which ends it
		// when the book is ready. Otherwise the wave dropped out mid-load and came back.
		const settled = () => (this.state.pendingPlay ? {} : { loading: false });
		a.addEventListener('play', () => this.emit({ playing: true, ...settled() }));
		a.addEventListener('pause', () => this.onElementPause());
		a.addEventListener('waiting', () => this.emit({ loading: true }));
		a.addEventListener('playing', () => {
			this.playedThisLoad = true;
			this.emit(settled());
		});
		a.addEventListener('error', () => void this.onMediaError());
		a.addEventListener('durationchange', () => void this.healDuration());
		this.audio = a;
		this.installMediaSession();
		return a;
	}

	// ---------- loading ----------

	/**
	 * Load a book or bound book, paused at its saved position. `silent` loads
	 * (restore, sync re-arm) never surface errors.
	 */
	async load(
		item: LibraryItem,
		opts: {
			autoplay?: boolean;
			silent?: boolean;
			siblings?: LibraryItem[];
			/** The player is moving on by itself (end of a book, past a failed one). */
			continuing?: boolean;
			/**
			 * The player is starting a finished book over (Restart finished books): it
			 * stays at the start unless another device played it since.
			 */
			restarting?: boolean;
			/**
			 * Don't save the outgoing book first: it is paused and already saved, and
			 * saving would stamp it as played now, newer than the play being adopted.
			 */
			adopting?: boolean;
		} = {}
	): Promise<void> {
		if (item.type === ItemType.FOLDER) return;
		// If this load fails before a source is set, the previous book is put back.
		let snapshot = this.snapshot();
		const wasPlaying = this.wantsPlay;
		// Another book: the player is its from the press on, not once it has loaded.
		const handover =
			!opts.adopting && item.uuid !== this.state.item?.uuid
				? await this.handOver(item, !!opts.autoplay, opts.siblings)
				: null;
		// A press since (during this one's save) owns the player now.
		if (handover !== null && handover !== this.handoverId) return;
		// The previous book as just saved, not as it was before its save.
		if (handover !== null && this.handoverSnapshot) snapshot = this.handoverSnapshot;
		const handoverAtStart = handover ?? this.handoverId;
		// A play asks the server first, as on iOS, and then starts from the stored row,
		// which another device's newer play may have moved: one you asked for, and the
		// player moving on by itself to the next book (end of a book, past a failed
		// one), as that's another book (decided 2026-12-01). Not a resume being adopted:
		// that is the server's answer already.
		if (opts.autoplay && !opts.adopting && this.waitBeforePlay) {
			const ticket = ++this.playTicket;
			const stored = await this.waitBeforePlay(item);
			// Another book chosen since (to play or not) owns the player now. A pause alone
			// doesn't stop a book pressed here: it loads, and stays paused unless play is
			// pressed again before it's ready (`pendingPlay`).
			if (this.handoverId !== handoverAtStart) return;
			if (handover === null && ticket !== this.playTicket) return;
			// A finished book the player starts over keeps its start, unless another
			// device played it after this one did: that play wins, as on iOS.
			if (stored) item = opts.restarting && !serverPlayIsNewer(stored, item) ? item : stored;
		}
		// A failure skips ahead only if playback was already going: you were
		// listening, or the player was moving on by itself. Tapping a book while
		// idle or paused shows the problem and stays put.
		this.advanceOnFailure = wasPlaying || !!opts.continuing;
		this.pendingSkip = null;
		const token = ++this.loadToken;
		this.resignedFor = null;
		this.resignedAt = null;
		if (!opts.adopting) await this.saveBeforeLeaving();
		this.clearSleepIfChapterArmed(item);
		this.emit({
			loading: true,
			// Set by the handover when there was one: a pause since then has cleared it.
			...(handover === null ? { pendingPlay: !!opts.autoplay } : {}),
			error: null,
			item,
			position: item.currentTime,
			duration: item.duration
		});
		this.siblings = opts.siblings ?? this.siblings;

		const account = await loadAccount();
		const tier = account?.tier ?? Tier.FREE;

		const files =
			item.type === ItemType.BOUND
				? (await repo.childrenOf(item.relativePath))
						.filter((c) => c.type === ItemType.BOOK)
						.sort((a, b) => a.orderRank - b.orderRank)
				: [item];
		if (token !== this.loadToken) return;
		if (files.length === 0) {
			// Keep the book that was playing: the new one can't start.
			this.restore(snapshot);
			// A bound book that lists files but has none here yet: its contents
			// haven't been fetched from the cloud. Ask for them so a retry works.
			const listed = Number(item.author ?? 0) > 0;
			if (listed && can.cloudSync(tier)) {
				void requestFetch(item.relativePath, { force: true });
				this.emit({ error: opts.silent ? null : 'notHereYet' });
			} else {
				this.emit({ error: opts.silent ? null : 'empty' });
			}
			return;
		}
		// Every file must be on this device, on a connected media server, or have a
		// cloud copy; streaming either needs Lite or Pro, like Android.
		for (const f of files) {
			if (await audioExists(f)) {
				if (!f.hasLocalFile) await repo.putItem({ ...f, hasLocalFile: true });
				continue;
			}
			if (token !== this.loadToken) return;
			const hasCloudCopy = !!f.remoteURL || f.synced;
			if (f.hasLocalFile) await repo.putItem({ ...f, hasLocalFile: false });
			const server = await streamSourceFor(f);
			if (token !== this.loadToken) return;
			if ((server.kind === 'missing' || server.kind === 'expired') && !hasCloudCopy) {
				await this.reportAndSkip(
					server.kind === 'expired' ? 'server_expired' : 'server_missing',
					item,
					f,
					opts.autoplay ?? false,
					snapshot,
					server.provider,
					server.kind === 'expired' ? server.serverId : undefined
				);
				return;
			}
			if (server.kind === 'refused' && !hasCloudCopy) {
				await this.reportAndSkip(
					'refused',
					item,
					f,
					opts.autoplay ?? false,
					snapshot,
					String(server.status)
				);
				return;
			}
			if (server.kind === 'url' || hasCloudCopy) {
				if (can.streamCloud(tier)) continue;
				this.restore(snapshot);
				this.emit({ error: opts.silent ? null : 'tier' });
				return;
			}
			await this.reportAndSkip('missing', item, f, opts.autoplay ?? false, snapshot);
			return;
		}
		const chaptersByFile = await Promise.all(files.map((f) => this.chaptersFor(f)));
		if (token !== this.loadToken) return;
		const timeline = buildTimeline(files, chaptersByFile);
		const duration = timeline.duration || item.duration;
		const position = clamp(item.currentTime, 0, duration);
		updateSettings({ last_item_uuid: item.uuid });
		this.fileIndex = -1;
		this.timelineItem = item.uuid;
		this.playedThisLoad = false;
		this.emit({
			timeline,
			duration,
			position,
			chapterIndex: chapterIndexAt(timeline, position),
			hasNext: this.neighbor(1) !== null,
			hasPrevious: this.neighbor(-1) !== null
		});
		try {
			await this.loadFileAt(position, opts.autoplay ?? false, token);
		} catch (err) {
			if (token !== this.loadToken) return;
			console.warn('load failed', err);
			this.emit({ loading: false, pendingPlay: false, error: opts.silent ? null : 'playback' });
		}
	}

	/** Files read this session: a failed read or a fallback's second look isn't repeated. */
	private reread = new Set<string>();

	/**
	 * Earlier versions stored the one-chapter fallback for every cloud book (the
	 * remote reader sent a HEAD, which a GET-signed link refuses) and for every
	 * MP4 (music-metadata skipped its chapters). Such a file gets one more read
	 * per session: for a file that really has no chapters, a few ranged reads of
	 * its index. A stored MP3 read its ID3 chapters fine, and rereading one walks
	 * the whole file, so it's left alone.
	 */
	private mayBeUnread(file: LibraryItem, chapters: Chapter[]): boolean {
		const mp4 = ['m4b', 'm4a', 'mp4'].includes(extension(file.relativePath));
		return (
			(!file.hasLocalFile || mp4) &&
			!this.reread.has(file.uuid) &&
			chapters.length === 1 &&
			chapters[0].start === 0 &&
			chapters[0].title === file.title
		);
	}

	private async chaptersFor(file: LibraryItem) {
		let chapters = await repo.chaptersOf(file.uuid);
		if (chapters.length > 0 && !this.mayBeUnread(file, chapters)) return chapters;
		// Read already this session and nothing stored: it failed (a server that hides
		// Content-Range, say). Don't hold up every load on it; next session tries again.
		if (chapters.length === 0 && this.reread.has(file.uuid))
			return [syntheticChapter(file.uuid, file.title, file.duration)];
		this.reread.add(file.uuid);
		// Nothing stored, or a fallback worth a second look: parse. Local from the blob,
		// remote over Range.
		let local: Awaited<ReturnType<typeof audioOpen>> = null;
		try {
			local = await audioOpen(file);
			if (local) {
				const { parseOffThread } = await import('../library/metadata-thread');
				const meta = await parseOffThread(local);
				chapters = meta.chapters.length
					? meta.chapters.map((c) => ({ ...c, bookUuid: file.uuid }))
					: [syntheticChapter(file.uuid, file.title, file.duration)];
				if (meta.artwork && !(await repo.getArtwork(file.uuid)))
					await repo.putArtwork(file.uuid, meta.artwork);
			} else {
				const server = await streamSourceFor(file);
				const url = server.kind === 'url' ? server.url : await freshRemoteURL(file);
				const meta = url ? await parseRemote(url, file.duration) : null;
				// Unread (offline, a refused link): play with one chapter for now, but don't
				// store it, so the next load reads the real ones.
				if (!meta) return [syntheticChapter(file.uuid, file.title, file.duration)];
				// The read brought the embedded cover along: keep it when the server has none.
				if (meta.artwork && !file.artworkURL && !(await repo.getArtwork(file.uuid)))
					await repo.putArtwork(file.uuid, meta.artwork);
				chapters =
					meta.chapters.length > 1
						? meta.chapters.map((c) => ({ ...c, bookUuid: file.uuid }))
						: [syntheticChapter(file.uuid, file.title, file.duration)];
			}
		} catch {
			chapters = [syntheticChapter(file.uuid, file.title, file.duration)];
			// A file here that can't be parsed won't parse next time either; a remote one may.
			if (!local) return chapters;
		}
		await repo.putChapters(file.uuid, chapters);
		return chapters;
	}

	/** `stale`: true once something since (another book, another file) owns the player; nothing here is changed for it. */
	private async sourceFor(
		file: LibraryItem,
		forceResign = false,
		stale: () => boolean = () => false
	): Promise<string> {
		const files = await getFiles();
		const local = await audioUrl(file);
		if (stale()) {
			// Nobody keeps it to release later: a blob: URL would live on until the tab closes.
			if (local) files.releaseUrl(local);
			throw new StaleLoadError();
		}
		if (local) {
			if (this.objectUrl) files.releaseUrl(this.objectUrl);
			this.objectUrl = local;
			this.remoteSource = null;
			return local;
		}
		// A connected media server comes first; BookPlayer's cloud copy is the fallback.
		const server = await streamSourceFor(file);
		const hasCloudCopy = !!file.remoteURL || file.synced;
		// A sign-in the server refused. Not `missing`: that's also a server that's
		// only unreachable now, and the book stays loaded to try again.
		if (!hasCloudCopy && (server.kind === 'expired' || server.kind === 'refused')) {
			if (stale()) throw new StaleLoadError();
			throw new ServerSourceError(server, file);
		}
		const url = server.kind === 'url' ? server.url : await freshRemoteURL(file, forceResign);
		if (stale()) throw new StaleLoadError();
		if (!url) throw new Error('No playable URL');
		this.remoteSource = url;
		return url;
	}

	/**
	 * A failed remote stream is usually a stale or refused link, which the
	 * browser reports as a format error: a cloud link past its signature, or a
	 * media server's token past its hour (a seek or a rebuffer asks again).
	 * Build it again once (with a current token) and resume at the same
	 * position; if that fails too, find out why before reporting.
	 */
	private async onMediaError(): Promise<void> {
		const code = this.audio?.error?.code;
		const current = this.currentFile();
		const file = current?.item ?? this.state.item;
		const position = this.state.position;
		const wasPlaying = this.state.playing;
		// Another book, or another file of this one (a seek), chosen while this one
		// is looked into owns the player then.
		const loadToken = this.loadToken;
		const fileIndex = this.fileIndex;
		const stale = () => loadToken !== this.loadToken || fileIndex !== this.fileIndex;
		this.stopTicks();
		const resume = async (url: string) => {
			if (stale()) return;
			const a = this.ensureAudio();
			// Where it is now: a seek in this file meanwhile counts. Held as a seek
			// until it lands, so the 0 load() resets to isn't taken as the position
			// (saved, or ending a chapter for the sleep timer).
			const target = this.state.position;
			this.seekingTo = target;
			try {
				a.src = url;
				a.load();
				// load() puts the rate back to 1.
				a.playbackRate = this.state.speed;
				await this.seekElement(Math.max(0, target - (current?.start ?? 0)));
			} finally {
				if (this.seekingTo === target) this.seekingTo = null;
			}
			if (stale()) return;
			// Paused meanwhile: it stays paused. Playing: the ticks (sleep countdown) go on.
			if (wasPlaying && this.state.playing) {
				await a.play();
				this.startTicks();
			}
		};
		if (this.remoteSource && file && this.resignedFor !== file.uuid) {
			this.resignedFor = file.uuid;
			this.resignedAt = position;
			try {
				await resume(await this.sourceFor(file, true, stale));
				return;
			} catch {
				if (stale()) return;
				/* fall through to diagnosis */
			}
		}
		let reason: ProblemReason = code === 4 ? 'unsupported' : 'playback';
		let detail: string | undefined;
		let serverId: string | undefined;
		if (this.remoteSource) {
			const diag = await diagnoseRemote(this.remoteSource);
			if (stale()) return;
			reason = diag.reason;
			detail = diag.detail;
			// A 404 from the cloud: a book streamed from a media server on another
			// device was never uploaded. Point at the server to connect. A 401: the
			// server refused the sign-in, even after a refresh. Point at signing in.
			if (reason === 'refused' && (detail === '404' || detail === '401') && file) {
				try {
					const server = await streamSourceFor(file);
					if (stale()) return;
					// A new link since the refused one (its token was refreshed): play that.
					if (detail === '401' && server.kind === 'url' && server.url !== this.remoteSource) {
						this.remoteSource = server.url;
						this.resignedAt = position;
						await resume(server.url);
						return;
					}
					const refusedHere = detail === '401' && server.kind === 'url';
					if (server.kind === 'expired' || refusedHere) {
						reason = 'server_expired';
						detail = server.provider;
						serverId = server.serverId;
					} else if (server.kind === 'missing' && detail === '404') {
						reason = 'server_missing';
						detail = server.provider;
					}
				} catch (err) {
					if (stale()) return;
					// Only a better message: the refusal is still reported.
					console.warn('Could not check the server a book streams from', err);
				}
			}
		}
		if (this.state.playing) this.advanceOnFailure = true;
		await this.reportAndSkip(reason, this.state.item, file, undefined, undefined, detail, serverId);
	}

	/**
	 * A bound book moving to a file whose server refused the sign-in (a seek,
	 * the previous file ending): shown like a failed load. False for any other error.
	 */
	private async reportServerSource(err: unknown): Promise<boolean> {
		if (!(err instanceof ServerSourceError)) return false;
		const s = err.source;
		const [reason, detail, serverId]: [ProblemReason, string, string | undefined] =
			s.kind === 'expired'
				? ['server_expired', s.provider, s.serverId]
				: ['refused', String(s.status), undefined];
		if (this.state.playing) this.advanceOnFailure = true;
		await this.reportAndSkip(
			reason,
			this.state.item,
			err.file,
			undefined,
			undefined,
			detail,
			serverId
		);
		return true;
	}

	private async loadFileAt(
		position: number,
		autoplay: boolean,
		token: number,
		keepLoading = false
	): Promise<void> {
		const t = this.state.timeline!;
		const idx = fileIndexAt(t, position);
		const file = t.files[idx];
		const a = this.ensureAudio();
		let early: Promise<void> | null = null;
		if (idx !== this.fileIndex) {
			let src: string;
			try {
				src = await this.sourceFor(file.item, false, () => token !== this.loadToken);
			} catch (err) {
				if (err instanceof StaleLoadError) return;
				throw err;
			}
			this.fileIndex = idx;
			a.src = src;
			a.load();
			// Start playing now, while the click that asked for it still counts:
			// browsers (WebKit most strictly) refuse play() once that moment has
			// passed, and loading and seeking a fresh file can take seconds. Muted
			// until the seek below lands on the saved position.
			if (autoplay && this.state.pendingPlay) {
				a.muted = true;
				early = a.play().catch(() => undefined);
			}
		}
		a.playbackRate = this.state.speed;
		this.applyVolume();
		const video = isVideoFile(file.item.originalFileName ?? file.item.relativePath);
		this.emit({ isVideo: video });
		if (video) void ensureVideoArtwork(file.item);
		const local = clamp(position - file.start, 0, Math.max(0, file.duration));
		try {
			await this.seekElement(local);
			await early;
		} finally {
			a.muted = false;
		}
		if (token !== this.loadToken) return;
		// Paused while it loaded: it stays loaded, and paused, and the early start
		// (muted until now) stops. `playing` first, so the pause isn't taken as the
		// browser's and saved as a play. Played pressed again meanwhile: it starts.
		const go = this.state.pendingPlay;
		if (!go && early) {
			this.emit({ playing: false });
			a.pause();
		}
		// Starting now: still loading until it plays (startLoaded ends it), so the wave
		// doesn't drop out between the load and the start.
		const startsNow = go && autoplay;
		this.emit({
			...(startsNow || keepLoading ? {} : { loading: false }),
			pendingPlay: false,
			position,
			chapterIndex: chapterIndexAt(t, position)
		});
		this.updateMediaSessionMetadata();
		// A load that plays has asked the server already (`load`): start without
		// asking again. Play pressed during a load that didn't (the restore at launch,
		// a book's page opening) goes through play(), which asks first.
		if (go) await (startsNow ? this.startLoaded() : this.play());
	}

	private seekElement(local: number): Promise<void> {
		const a = this.audio!;
		return new Promise((resolve) => {
			const done = () => {
				a.removeEventListener('seeked', done);
				a.removeEventListener('loadedmetadata', onMeta);
				resolve();
			};
			const clampToFile = (t: number) =>
				Number.isFinite(a.duration) && t >= a.duration - 0.5 ? Math.max(0, a.duration - 1) : t;
			const onMeta = () => {
				a.currentTime = clampToFile(local);
			};
			if (a.readyState >= 1) {
				a.currentTime = clampToFile(local);
				if (Math.abs(a.currentTime - clampToFile(local)) < 0.25) return resolve();
				a.addEventListener('seeked', done, { once: true });
			} else {
				a.addEventListener('loadedmetadata', onMeta, { once: true });
				a.addEventListener('seeked', done, { once: true });
				setTimeout(resolve, 3000);
			}
		});
	}

	/**
	 * play(), retried once when it was only interrupted (AbortError: a load or
	 * a move of the element cut in) as soon as the element can play.
	 */
	private async startElement(a: HTMLMediaElement): Promise<void> {
		try {
			await a.play();
		} catch (err) {
			if (!(err instanceof DOMException && err.name === 'AbortError')) throw err;
			if (a.readyState < 3)
				await new Promise<void>((resolve) => {
					a.addEventListener('canplay', () => resolve(), { once: true });
					setTimeout(resolve, 5000);
				});
			await a.play();
		}
	}

	// ---------- transport ----------

	async play(): Promise<void> {
		if (!this.state.item) return;
		// Nothing loaded yet, or the last load failed: an empty element's play()
		// never settles, so load again; that load asks the server as below, then
		// plays, or reports why it can't.
		if (!this.audio || this.fileIndex < 0) {
			// A load under way starts the book once it's ready (a pause meanwhile had
			// called that off).
			if (this.state.loading) {
				if (!this.state.pendingPlay) this.emit({ pendingPlay: true });
				return;
			}
			await this.load(this.state.item, { autoplay: true });
			return;
		}
		// iOS's prepareForPlayback: the server first. Played on another device after
		// this copy was, the book moves there before it starts.
		if (this.waitBeforePlay) {
			const ticket = ++this.playTicket;
			const stored = await this.waitBeforePlay(this.state.item);
			if (ticket !== this.playTicket || !this.state.item) return;
			if (stored?.uuid === this.state.item.uuid && serverPlayIsNewer(stored, this.state.item))
				await this.load(stored, { silent: true, adopting: true });
			if (ticket !== this.playTicket || !this.audio || this.fileIndex < 0) return;
		}
		await this.startLoaded();
	}

	/** Start the loaded file. */
	private async startLoaded(): Promise<void> {
		if (!this.state.item || !this.audio) return;
		if (await (await getFiles()).storageCritical()) {
			this.emit({ storageFull: true, playing: false, loading: false });
			return;
		}
		// Loading until it plays, through the seeks below too (they keep it on), so
		// the wave doesn't drop out and come back.
		this.emit({ loading: true, storageFull: false });
		try {
			if (this.state.item.isFinished && isFinishedAt(this.state.position, this.state.duration)) {
				// Shown as a problem instead: nothing starts.
				if (!(await this.seek(0, true))) return;
			}
			if (this.pausedAt !== null && getSettings().smart_rewind) {
				const pause = (Date.now() - this.pausedAt) / 1000;
				const back = smartRewindAmount(pause, getSettings().smart_rewind_limit);
				if (back > 0 && !(await this.seek(Math.max(0, this.state.position - back), true))) return;
			}
		} catch (err) {
			// A seek into a file with no source now (a bound book offline): the start
			// ends here, and the wave with it.
			console.warn('Seek before playing failed', err);
			this.emit({ playing: false, loading: false, error: 'playback' });
			return;
		}
		this.pausedAt = null;
		try {
			if (this.ctx?.state === 'suspended') await this.ctx.resume();
			await this.startElement(this.audio);
			this.emit({ playing: true, loading: false, error: null });
			this.startTicks();
			await this.saveProgress();
		} catch (err) {
			console.warn('play() rejected', err);
			// The browser wants a fresh click: stay paused, no error. Pressing play works.
			if (err instanceof DOMException && err.name === 'NotAllowedError') {
				this.emit({ playing: false, loading: false });
				return;
			}
			this.emit({ playing: false, loading: false, error: 'playback' });
		}
	}

	async pause(): Promise<void> {
		// A play still waiting on the server's answer, or on the book loading, doesn't
		// start after a pause.
		this.playTicket++;
		this.pausedSinceHandover = true;
		if (this.state.pendingPlay) this.emit({ pendingPlay: false });
		if (!this.audio) return;
		const wasPlaying = this.state.playing;
		this.audio.pause();
		this.pausedAt = Date.now();
		this.emit({ playing: false });
		this.stopTicks();
		// Saved only if it played: pausing a book that sat here (the desktop app
		// does before installing an update) mustn't stamp it as played now.
		if (wasPlaying) await this.saveProgress(true);
	}

	async toggle(): Promise<void> {
		// A book loading to play shows Pause (as on iOS): pressing it cancels the play.
		if (this.wantsPlay) await this.pause();
		else await this.play();
	}

	/**
	 * Seek to a whole-book time. Crosses files inside a bound book. False when
	 * it didn't land: the file's server won't serve it, shown as a problem.
	 * `keepLoading`: part of a start (`startLoaded`), which ends the loading itself.
	 */
	async seek(position: number, keepLoading = false): Promise<boolean> {
		const t = this.state.timeline;
		if (!t || !this.audio) return true;
		position = clamp(position, 0, this.state.duration);
		const wasPlaying = this.state.playing;
		this.seekingTo = position;
		this.emit({ position, chapterIndex: chapterIndexAt(t, position) });
		const token = this.loadToken;
		try {
			await this.loadFileAt(position, false, token, keepLoading);
		} catch (err) {
			if (await this.reportServerSource(err)) return false;
			throw err;
		} finally {
			if (this.seekingTo === position) this.seekingTo = null;
		}
		if (wasPlaying) {
			await this.audio.play().catch(() => undefined);
			this.emit({ playing: true });
		}
		this.checkChapterSleep();
		// Saved and queued at once, as Android does, so closing the tab right after
		// a seek doesn't lose it. A run of skips still costs few requests: queued
		// updates for the same book merge into one.
		await this.saveProgress(true);
		return true;
	}

	async rewind(): Promise<void> {
		await this.skipBy(-getSettings().rewind_interval);
	}

	async forward(): Promise<void> {
		await this.skipBy(getSettings().forward_interval);
	}

	async skipBy(delta: number): Promise<void> {
		const t = this.state.timeline;
		if (!t || !this.state.item) return;
		const target = clampedSkipTarget(t, this.state.position, delta);
		await this.seek(target);
	}

	async seekToChapter(index: number): Promise<void> {
		const t = this.state.timeline;
		if (!t) return;
		const ch = t.chapters[clamp(index, 0, t.chapters.length - 1)];
		if (ch) await this.seek(ch.start);
	}

	async nextChapter(): Promise<void> {
		const t = this.state.timeline;
		if (!t) return;
		if (this.state.chapterIndex >= t.chapters.length - 1) return this.nextBook();
		await this.seekToChapter(this.state.chapterIndex + 1);
	}

	async previousChapter(): Promise<void> {
		if (this.state.chapterIndex <= 0) return this.previousBook();
		await this.seekToChapter(this.state.chapterIndex - 1);
	}

	/**
	 * Switch the player to another book at once: save and stop the one playing,
	 * then show the new one, loading, with its own saved position and no chapters
	 * yet. Until now the old book kept playing, with its chapters around the
	 * progress bar, through the server check and the chapter read, which for a
	 * cloud book take seconds. Returns this handover's id.
	 */
	private async handOver(
		item: LibraryItem,
		autoplay: boolean,
		siblings?: LibraryItem[]
	): Promise<number> {
		const id = ++this.handoverId;
		this.pausedSinceHandover = false;
		await this.saveBeforeLeaving();
		// Another press while that saved takes over from here.
		if (id !== this.handoverId) return id;
		// What a failed load puts back: the book as saved (its date, position,
		// finished), still playing, before it stops below.
		this.handoverSnapshot = this.snapshot();
		// The last pause was the old book's: smart rewind mustn't rewind this one for
		// it. Kept in the snapshot, so a book put back still has it.
		this.pausedAt = null;
		this.stopTicks();
		// `playing` first, so the element's pause event isn't taken as the browser's.
		this.emit({ playing: false });
		this.audio?.pause();
		// The old file's time updates stop counting, and play waits for this load.
		this.fileIndex = -1;
		// A load still running for a book pressed before this one stops where it is,
		// instead of playing its book under this one's title.
		this.loadToken++;
		this.timelineItem = null;
		// Its own folder from the press, so Next and Previous work during the load.
		this.siblings = siblings ?? this.siblings;
		this.emit({
			item,
			loading: true,
			pendingPlay: autoplay,
			error: null,
			isVideo: false,
			timeline: null,
			position: item.currentTime,
			duration: item.duration,
			chapterIndex: -1
		});
		this.emit({ hasNext: this.neighbor(1) !== null, hasPrevious: this.neighbor(-1) !== null });
		return id;
	}

	private snapshot() {
		const { item, timeline, position, duration, chapterIndex, playing, isVideo } = this.state;
		const { hasNext, hasPrevious } = this.state;
		return {
			item,
			timeline,
			position,
			duration,
			chapterIndex,
			playing,
			isVideo,
			hasNext,
			hasPrevious,
			siblings: this.siblings,
			pausedAt: this.pausedAt,
			fileIndex: this.fileIndex,
			timelineItem: this.timelineItem
		};
	}

	/** Put the previously loaded book back after a load that failed before touching the audio element. */
	private restore(snap: ReturnType<PlayerEngine['snapshot']>) {
		this.fileIndex = snap.fileIndex;
		this.timelineItem = snap.timelineItem;
		this.siblings = snap.siblings;
		this.pausedAt = snap.pausedAt;
		this.emit({
			item: snap.item,
			isVideo: snap.isVideo,
			hasNext: snap.hasNext,
			hasPrevious: snap.hasPrevious,
			timeline: snap.timeline,
			position: snap.position,
			duration: snap.duration,
			chapterIndex: snap.chapterIndex,
			playing: snap.playing && !!this.audio && !this.audio.paused,
			loading: false,
			pendingPlay: false
		});
		// Paused by the handover: a book that was playing goes on, as it did before
		// the press, since the one pressed never started. Not after a pause pressed
		// meanwhile: that stops it.
		if (snap.playing && !this.pausedSinceHandover && snap.fileIndex >= 0 && this.audio?.paused)
			void this.resume();
	}

	private async resume(): Promise<void> {
		const token = this.loadToken;
		try {
			await this.audio!.play();
		} catch {
			if (token === this.loadToken) this.emit({ playing: false });
			return;
		}
		// Another book pressed meanwhile owns the player.
		if (token !== this.loadToken) return;
		this.emit({ playing: true });
		this.startTicks();
	}

	/**
	 * A file imported without a known length (no duration in its tags) is
	 * stored as 0. Once the element knows the real length, save it, stretch the
	 * chapter that ends at the file's end, and rebuild the timeline.
	 */
	private async healDuration(): Promise<void> {
		const a = this.audio;
		const current = this.currentFile();
		const t = this.state.timeline;
		if (!a || !current || !t || current.item.duration > 0) return;
		const d = a.duration;
		if (!Number.isFinite(d) || d <= 0) return;
		const stored = await repo.getItem(current.item.uuid);
		if (!stored) return;
		const updated: LibraryItem = { ...stored, duration: d };
		await repo.putItem(updated);
		const chapters = await repo.chaptersOf(updated.uuid);
		const fixed = chapters.length
			? chapters.map((c, i) =>
					i === chapters.length - 1 && c.duration <= 0
						? { ...c, duration: Math.max(0, d - c.start) }
						: c
				)
			: [syntheticChapter(updated.uuid, updated.title, d)];
		await repo.putChapters(updated.uuid, fixed);
		if (this.currentFile() !== current) return;
		const files = t.files.map((f) => (f.item.uuid === updated.uuid ? updated : f.item));
		const timeline = buildTimeline(
			files,
			await Promise.all(files.map((f) => repo.chaptersOf(f.uuid)))
		);
		const item = this.state.item;
		this.emit({
			timeline,
			duration: timeline.duration,
			chapterIndex: chapterIndexAt(timeline, this.state.position),
			item: item && item.uuid === updated.uuid ? { ...item, duration: d } : item
		});
		await queueUpdate(updated);
		if (item && item.uuid !== updated.uuid) await rollupAndQueue(updated);
	}

	private currentFile() {
		const t = this.state.timeline;
		return t && this.fileIndex >= 0 ? t.files[this.fileIndex] : null;
	}

	/**
	 * Surface a playback problem. When there is a next book, playback moves on
	 * to it once the user closes the problem (`dismissProblem`), so a run of
	 * missing books shows one problem at a time instead of racing past them.
	 */
	private async reportAndSkip(
		reason: ProblemReason,
		item: LibraryItem | null,
		file: LibraryItem | null,
		autoplay = this.state.playing,
		snapshot?: ReturnType<PlayerEngine['snapshot']>,
		detail?: string,
		serverId?: string
	): Promise<void> {
		if (!item) return;
		// Before a restore below puts back the previous book's list.
		this.problemSiblings = this.siblings;
		const playable = this.siblings.filter((s) => s.type !== ItemType.FOLDER);
		const i = playable.findIndex((s) => s.uuid === item.uuid);
		const next = i === -1 || !this.advanceOnFailure ? null : (playable[i + 1] ?? null);
		this.emit({
			problem: { item, file: file ?? item, reason, detail, serverId, skipped: !!next },
			loading: false,
			pendingPlay: false,
			error: null
		});
		if (next) {
			if (snapshot && snapshot.item && snapshot.item.uuid !== item.uuid) {
				// Keep what was loaded until then; the failed book never started.
				this.restore(snapshot);
			} else if (this.timelineItem === item.uuid) {
				// It failed once loaded, e.g. a stream the server can't serve. Stop
				// there, and unless it played, don't save it as played (that would
				// stamp it as most recent and push its position).
				this.audio?.pause();
				if (!this.playedThisLoad) this.timelineItem = null;
				this.emit({ playing: false });
			}
			// The next book may be the one that is still loaded and playing.
			if (next.uuid !== this.state.item?.uuid) this.pendingSkip = { next, autoplay };
			return;
		}
		if (snapshot && snapshot.item && snapshot.item.uuid !== item.uuid) {
			// Nothing to move on to: keep whatever was playing before.
			this.restore(snapshot);
			return;
		}
		// The failed book was the one loaded: unload it so the next tap retries.
		this.loadToken++;
		this.audio?.pause();
		this.audio?.removeAttribute('src');
		this.stopTicks();
		this.fileIndex = -1;
		this.emit({
			item: null,
			timeline: null,
			position: 0,
			duration: 0,
			chapterIndex: -1,
			playing: false
		});
	}

	/**
	 * Call from a click whose play comes only later (signing in to a server
	 * first). WebKit refuses play() once the click no longer counts, unless the
	 * element was loaded during one: this does that, so the later play starts.
	 */
	allowPlayLater(): void {
		const a = this.ensureAudio();
		if (!a.getAttribute('src')) a.load();
		if (this.ctx?.state === 'suspended') void this.ctx.resume();
	}

	/**
	 * Signed in again from a `server_expired` problem: the book loads again,
	 * from its saved spot, and plays, as a play you asked for.
	 */
	async retryAfterSignIn(item: LibraryItem): Promise<void> {
		const siblings = this.problemSiblings;
		this.clearProblem();
		await this.load(item, { autoplay: true, siblings });
	}

	/** Close the problem without moving on, e.g. to fix it or to go elsewhere. */
	clearProblem(): void {
		this.pendingSkip = null;
		this.emit({ problem: null, error: null });
	}

	/** Close the problem and move on to the next book, if it said it would. */
	async dismissProblem(): Promise<void> {
		const skip = this.pendingSkip;
		this.clearProblem();
		if (skip)
			await this.load(skip.next, { autoplay: skip.autoplay, silent: true, continuing: true });
	}

	private neighbor(dir: 1 | -1): LibraryItem | null {
		const item = this.state.item;
		if (!item) return null;
		const playable = this.siblings.filter((s) => s.type !== ItemType.FOLDER);
		const i = playable.findIndex((s) => s.uuid === item.uuid);
		if (i === -1) return null;
		return playable[i + dir] ?? null;
	}

	async nextBook(): Promise<void> {
		const n = this.neighbor(1);
		if (n) await this.load(n, { autoplay: this.wantsPlay });
	}

	/** Previous book in the folder; with none, restart the current one from the top. */
	async previousBook(): Promise<void> {
		const p = this.neighbor(-1);
		if (p) await this.load(p, { autoplay: this.wantsPlay });
		else await this.seek(0);
	}

	setSpeed(speed: number): void {
		const s = Math.round(clamp(speed, 0.5, 4.0) * 100) / 100;
		updateSettings({ playback_speed: s });
		if (this.audio) this.audio.playbackRate = s;
		this.emit({ speed: s });
	}

	setVolume(volume: number): void {
		const v = clamp(volume, 0, 1);
		updateSettings({ playback_volume: v });
		this.emit({ volume: v });
		this.applyVolume();
	}

	setBoost(on: boolean): void {
		updateSettings({ volume_boost: on });
		this.applyVolume();
	}

	private applyVolume(): void {
		if (!this.audio) return;
		const boost = getSettings().volume_boost;
		this.audio.volume = this.state.volume;
		if (boost) {
			try {
				if (!this.ctx) {
					this.ctx = new AudioContext();
					const src = this.ctx.createMediaElementSource(this.audio);
					this.gain = this.ctx.createGain();
					src.connect(this.gain).connect(this.ctx.destination);
				}
				// +10 dB
				this.gain!.gain.value = Math.pow(10, 10 / 20);
			} catch (err) {
				// Cross-origin media without CORS cannot be boosted; silent no-op.
				console.warn('Volume boost unavailable', err);
			}
		} else if (this.gain) {
			this.gain.gain.value = 1;
		}
	}

	// ---------- ticks, saves, end ----------

	private onTimeUpdate(): void {
		if (!this.audio || !this.state.timeline || this.seekingTo !== null || this.fileIndex < 0)
			return;
		const file = this.state.timeline.files[this.fileIndex];
		const position = file.start + this.audio.currentTime;
		const chapterIndex = chapterIndexAt(this.state.timeline, position);
		// Played well past the spot whose link was re-signed: a later failure gets
		// its own retry (a media server's token, good for an hour, lapses again in a
		// long book). Failing again at the same spot is shown, not retried forever.
		if (this.resignedAt !== null && position > this.resignedAt + RETRY_AGAIN_AFTER_S) {
			this.resignedFor = null;
			this.resignedAt = null;
		}
		this.emit({ position, chapterIndex });
		this.checkChapterSleep();
		if (this.state.playing && Date.now() - this.lastSaveAt > SAVE_INTERVAL_MS)
			void this.saveProgress();
	}

	private async onEnded(): Promise<void> {
		const t = this.state.timeline;
		if (!t) return;
		if (this.fileIndex < t.files.length - 1) {
			// Bound book: next file.
			const next = t.files[this.fileIndex + 1];
			const wasPlaying = this.state.playing;
			try {
				await this.loadFileAt(next.start, false, this.loadToken);
			} catch (err) {
				if (await this.reportServerSource(err)) return;
				throw err;
			}
			this.checkChapterSleep();
			if (wasPlaying && this.state.sleep.kind !== 'off' && this.state.playing === false) return;
			if (wasPlaying) await this.audio!.play().catch(() => undefined);
			return;
		}
		// Natural end of the book.
		this.emit({ position: this.state.duration, playing: false });
		this.stopTicks();
		await this.saveProgress(true, true);
		updateSettings({ ask_review: true });
		if (this.state.sleep.kind === 'chapter') {
			this.emit({ sleep: { kind: 'off' }, sleepRemaining: null });
			return;
		}
		if (getSettings().autoplay_library) await this.autoplayNext();
	}

	private async autoplayNext(): Promise<void> {
		const restart = getSettings().autoplay_restart_finished;
		let n = this.neighbor(1);
		while (n && !restart && n.isFinished) {
			const idx = this.siblings.findIndex((s) => s.uuid === n!.uuid);
			n = this.siblings.slice(idx + 1).find((s) => s.type !== ItemType.FOLDER) ?? null;
		}
		if (!n) return;
		const start = n.isFinished
			? { ...n, currentTime: 0, isFinished: false, percentCompleted: 0 }
			: n;
		await this.load(start, { autoplay: true, continuing: true, restarting: n.isFinished });
	}

	private startTicks(): void {
		this.stopTicks();
		this.tickTimer = window.setInterval(() => this.tick(), 1000);
	}

	private stopTicks(): void {
		if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
		this.tickTimer = null;
	}

	private tick(): void {
		const s = this.state.sleep;
		if (s.kind === 'countdown') {
			const remaining = Math.max(0, Math.ceil((s.endsAt - Date.now()) / 1000));
			this.emit({ sleepRemaining: remaining });
			if (remaining <= 0) void this.fireSleep();
		}
	}

	/**
	 * The element paused while the player still thinks it plays: the browser did
	 * it (headphones gone, the system took the audio, another tab). Saved now, as
	 * a pause is: a later close or pause sees nothing playing and won't. Pauses
	 * the player makes itself set `playing` first, so they aren't saved twice.
	 */
	private onElementPause(): void {
		if (!this.state.playing) return;
		this.emit({ playing: false });
		void this.saveProgress(true);
	}

	/**
	 * Before the book goes away (another book loads, the tab closes): saved only
	 * while it plays. A pause, a seek or a skip saved already. Saving a book that
	 * just sat here would stamp it as played now and send this tab's older spot
	 * as the newest, over another device's play.
	 */
	async saveBeforeLeaving(): Promise<void> {
		if (this.state.playing) await this.saveProgress(true);
	}

	/** Save currentTime, isFinished, percentCompleted, lastPlayDate; queue the cloud update and folder rollup. */
	async saveProgress(force = false, forceFinished = false): Promise<void> {
		const item = this.state.item;
		// Mid-load, the item is the incoming book but the position and timeline
		// are still the outgoing one's: saving would stamp them on the wrong book.
		if (!item || !this.state.timeline || this.timelineItem !== item.uuid) return;
		if (!force && Date.now() - this.lastSaveAt < SAVE_INTERVAL_MS) return;
		this.lastSaveAt = Date.now();
		const duration = this.state.duration;
		const finished = forceFinished || isFinishedAt(this.state.position, duration);
		// Start from the stored row so edits made since the load are kept.
		const base = (await repo.getItem(item.uuid)) ?? item;
		const updated: LibraryItem = {
			...base,
			currentTime: this.state.position,
			duration: duration || item.duration,
			isFinished: finished,
			percentCompleted: percentFor(this.state.position, duration, finished),
			lastPlayDate: Date.now()
		};
		this.state.item = updated;
		await repo.putItem(updated);
		if (finished && !item.isFinished) {
			const store = await (await import('../db')).getStore();
			await store.put('book_completions', {
				id: crypto.randomUUID(),
				bookUuid: item.uuid,
				completedAt: Date.now()
			});
		}
		await this.pushProgress(updated);
	}

	/** Send a saved position on: the cloud update, its folders, Hardcover and media servers. */
	private async pushProgress(item: LibraryItem): Promise<void> {
		await queueUpdate(item);
		await rollupAndQueue(item);
		await onProgressSaved(item);
	}

	// ---------- sleep timer ----------

	setSleep(mode: 'off' | 'chapter' | number): void {
		if (mode === 'off') {
			this.emit({ sleep: { kind: 'off' }, sleepRemaining: null });
		} else if (mode === 'chapter') {
			if (!this.state.item) return;
			this.emit({
				sleep: {
					kind: 'chapter',
					bookUuid: this.state.item.uuid,
					chapterIndex: this.state.chapterIndex
				},
				sleepRemaining: null
			});
		} else {
			const endsAt = Date.now() + mode * 1000;
			this.emit({ sleep: { kind: 'countdown', endsAt }, sleepRemaining: mode });
			if (this.state.playing) this.startTicks();
		}
	}

	private clearSleepIfChapterArmed(next: LibraryItem): void {
		const s = this.state.sleep;
		// Switching books re-arms to the new chapter instead of firing.
		if (s.kind === 'chapter' && s.bookUuid !== next.uuid)
			this.emit({ sleep: { kind: 'chapter', bookUuid: next.uuid, chapterIndex: 0 } });
	}

	private checkChapterSleep(): void {
		const s = this.state.sleep;
		if (s.kind !== 'chapter' || !this.state.item) return;
		if (
			s.bookUuid === this.state.item.uuid &&
			this.state.chapterIndex !== s.chapterIndex &&
			this.state.playing
		)
			void this.fireSleep();
	}

	private async fireSleep(): Promise<void> {
		this.emit({ sleep: { kind: 'off' }, sleepRemaining: null });
		await this.pause();
	}

	// ---------- media session ----------

	private installMediaSession(): void {
		if (!('mediaSession' in navigator)) return;
		const ms = navigator.mediaSession;
		ms.setActionHandler('play', () => void this.play());
		ms.setActionHandler('pause', () => void this.pause());
		ms.setActionHandler('seekbackward', () => void this.rewind());
		ms.setActionHandler('seekforward', () => void this.forward());
		ms.setActionHandler('seekto', (d) => {
			if (d.seekTime !== undefined && this.state.timeline && this.fileIndex >= 0)
				void this.seek(this.state.timeline.files[this.fileIndex].start + d.seekTime);
		});
		// Standard next/previous are withheld so the OS keeps the custom rewind/forward buttons.
		try {
			ms.setActionHandler('previoustrack', null);
			ms.setActionHandler('nexttrack', null);
		} catch {
			/* ignore */
		}
	}

	private async updateMediaSessionMetadata(): Promise<void> {
		if (!('mediaSession' in navigator) || !this.state.item) return;
		const item = this.state.item;
		const art = await repo.getArtwork(item.uuid);
		const artwork = art
			? [{ src: URL.createObjectURL(art), type: art.type }]
			: item.artworkURL
				? [{ src: item.artworkURL }]
				: [];
		navigator.mediaSession.metadata = new MediaMetadata({
			title: item.title,
			artist: item.author ?? '',
			album: item.title,
			artwork
		});
	}

	async bookmarksForCurrent(): Promise<Bookmark[]> {
		return this.state.item ? repo.bookmarksOf(this.state.item.uuid) : [];
	}

	async unload(): Promise<void> {
		await this.saveProgress(true);
		this.loadToken++;
		this.audio?.pause();
		if (this.audio) this.audio.removeAttribute('src');
		this.stopTicks();
		this.emit({
			item: null,
			timeline: null,
			position: 0,
			duration: 0,
			chapterIndex: -1,
			playing: false,
			loading: false,
			error: null
		});
	}
}

/** A file's media server refused the sign-in, and it has no cloud copy. */
class ServerSourceError extends Error {
	constructor(
		readonly source: Extract<StreamSource, { kind: 'expired' | 'refused' }>,
		readonly file: LibraryItem
	) {
		super(`SERVER_${source.kind.toUpperCase()}`);
	}
}

/** A load asked for something, and another load has taken the player since. */
class StaleLoadError extends Error {
	constructor() {
		super('STALE_LOAD');
	}
}

export const player = new PlayerEngine();

if (typeof window !== 'undefined') {
	window.addEventListener('beforeunload', () => {
		void player.saveBeforeLeaving();
	});
}

/** Why a remote file failed: the server refused it, it was unreachable, or it loaded but cannot be decoded. */
async function diagnoseRemote(url: string): Promise<{ reason: ProblemReason; detail?: string }> {
	let host = url;
	try {
		host = new URL(url).host;
	} catch {
		/* keep the raw value */
	}
	try {
		const res = await appFetch(url, { headers: { Range: 'bytes=0-1' } });
		if (res.status >= 400) return { reason: 'refused', detail: String(res.status) };
		return { reason: 'unsupported' };
	} catch {
		return { reason: 'unreachable', detail: host };
	}
}
