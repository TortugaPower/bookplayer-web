<script lang="ts">
	import Sheet from './Sheet.svelte';
	import Icon from './Icon.svelte';
	import {
		listTasks,
		onOutboxChange,
		queueStates,
		removeTask,
		wakeQueues,
		QUEUES,
		type QueueState
	} from '$lib/core/sync/outbox';
	import { getItem } from '$lib/core/library/repository';
	import type { JobType, QueueKey, SyncTask } from '$lib/core/types';
	import { m } from '$lib/paraglide/messages';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	interface Row {
		task: SyncTask;
		subject: string;
	}

	let rows = $state<Row[]>([]);
	let states = $state<Record<QueueKey, QueueState>>(queueStates());
	let lastSync = $state<number | null>(null);
	/** Tasks whose error is shown in full: tapped open, as touch screens have no tooltip. */
	let expanded = $state<Record<string, boolean>>({});

	const jobLabel: Record<JobType, () => string> = {
		sync_identifiers: m.job_sync_identifiers,
		fetch_contents: m.job_fetch_contents,
		upload_metadata: m.job_upload_metadata,
		update: m.job_update,
		move: m.job_move,
		delete: m.job_delete,
		delete_shallow: m.job_delete_shallow,
		rename_folder: m.job_rename_folder,
		set_bookmark: m.job_set_bookmark,
		delete_bookmark: m.job_delete_bookmark,
		match_uuids: m.job_match_uuids,
		upload_file: m.job_upload_file,
		upload_artwork: m.job_upload_artwork,
		download_file: m.job_download_file,
		upload_preference: m.job_upload_preference,
		fetch_preferences: m.job_fetch_preferences,
		upload_external_resource: m.job_upload_external_resource,
		delete_external_resource: m.job_delete_external_resource,
		hardcover_auto_match: m.job_hardcover_auto_match,
		hardcover_update_status: m.job_hardcover_update_status,
		external_update: m.job_external_update,
		sync_integration: m.job_sync_integration
	};
	const queueLabel: Record<QueueKey, () => string> = {
		sync: m.queue_name_sync,
		file: m.queue_name_file,
		preferences: m.queue_name_preferences,
		hardcover: m.queue_name_hardcover,
		servers: m.queue_name_servers
	};
	const stateLabel: Record<QueueState, () => string> = {
		idle: m.queue_state_idle,
		running: m.queue_state_running,
		retrying: m.queue_state_retrying,
		offline: m.queue_state_offline,
		'signed-out': m['queue_state_signed-out'],
		'needs-plan': m['queue_state_needs-plan'],
		parked: m.queue_state_parked
	};

	/** What the task is about: the book's title, a path, or a preference key. */
	async function subjectOf(t: SyncTask): Promise<string> {
		const p = t.payload as Record<string, unknown>;
		const itemUuid = p.uuid ?? p.itemUuid;
		if (typeof itemUuid === 'string') {
			const item = await getItem(itemUuid);
			if (item) return item.title;
		}
		if (typeof p.relativePath === 'string') return p.relativePath || m.job_root();
		if (typeof p.key === 'string') return p.key;
		return '';
	}

	async function load() {
		const tasks = await listTasks();
		rows = await Promise.all(tasks.map(async (task) => ({ task, subject: await subjectOf(task) })));
		states = queueStates();
		const raw = localStorage.getItem('bookplayer.lastSync');
		lastSync = raw ? Number(raw) : null;
	}

	$effect(() => {
		if (!open) return;
		void load();
		return onOutboxChange(() => void load());
	});

	const byQueue = $derived(
		QUEUES.map((q) => ({ queue: q, rows: rows.filter((r) => r.task.queueKey === q) }))
	);
	const total = $derived(rows.length);
	const fmtTime = (ms: number) => new Date(ms).toLocaleString();

	/** The queue shown on the right: the one picked, else the first with tasks. */
	let picked = $state<QueueKey | null>(null);
	const selected = $derived(picked ?? byQueue.find((g) => g.rows.length)?.queue ?? QUEUES[0]);
	const current = $derived(byQueue.find((g) => g.queue === selected) ?? byQueue[0]);

	const uid = $props.id();
	const tabId = (q: QueueKey) => `queue-tab-${uid}-${q}`;
	const panelId = `queue-panel-${uid}`;
	let tabs = $state<Record<string, HTMLButtonElement>>({});

	/** Arrow keys move between queues, as in any tab list. */
	function onTabKey(e: KeyboardEvent) {
		const i = QUEUES.indexOf(selected);
		const next =
			e.key === 'ArrowDown' || e.key === 'ArrowRight'
				? QUEUES[(i + 1) % QUEUES.length]
				: e.key === 'ArrowUp' || e.key === 'ArrowLeft'
					? QUEUES[(i - 1 + QUEUES.length) % QUEUES.length]
					: e.key === 'Home'
						? QUEUES[0]
						: e.key === 'End'
							? QUEUES[QUEUES.length - 1]
							: null;
		if (!next) return;
		e.preventDefault();
		picked = next;
		tabs[next]?.focus();
	}
</script>

<Sheet bind:open title={m.queue_title()} width={760}>
	<div class="wrap">
		<div class="summary">
			<span class="muted"
				>{lastSync ? m.queue_last_sync({ time: fmtTime(lastSync) }) : m.queue_never_synced()}</span
			>
			<button type="button" class="btn" onclick={() => wakeQueues()} disabled={total === 0}>
				<Icon name="refresh" size={16} />{m.queue_retry_now()}
			</button>
		</div>

		<!-- Queues on the left, the chosen queue's tasks on the right with the
		     whole height to itself. Both are grouped cards like the settings and
		     account pages, top-aligned; the selected queue already names the list,
		     so the list has no heading of its own. -->
		<div class="panes">
			<div
				class="queues group"
				role="tablist"
				aria-label={m.queue_title()}
				aria-orientation="vertical"
			>
				{#each byQueue as group (group.queue)}
					<button
						type="button"
						role="tab"
						id={tabId(group.queue)}
						bind:this={tabs[group.queue]}
						aria-selected={group.queue === selected}
						aria-controls={panelId}
						tabindex={group.queue === selected ? 0 : -1}
						onclick={() => (picked = group.queue)}
						onkeydown={onTabKey}
					>
						<span class="q-name">{queueLabel[group.queue]()}</span>
						<span class="q-count">{group.rows.length}</span>
						<span class="state {states[group.queue]}">{stateLabel[states[group.queue]]()}</span>
					</button>
				{/each}
			</div>

			<div
				class="panel group"
				role="tabpanel"
				id={panelId}
				aria-labelledby={tabId(current.queue)}
				tabindex="0"
			>
				{#if current.rows.length}
					<ol>
						{#each current.rows as row (row.task.id)}
							<li
								class:running={row.task.status === 'RUNNING'}
								class:failed={row.task.attempts > 0 && row.task.status !== 'RUNNING'}
							>
								<div class="main">
									<div class="job">
										{#if row.task.status === 'RUNNING'}<span
												class="dot"
												aria-label={m.queue_running()}
											></span>{/if}
										{jobLabel[row.task.jobType]?.() ?? row.task.jobType}
										{#if typeof row.task.payload.progress === 'number' && row.task.status === 'RUNNING'}<span
												class="pct">{row.task.payload.progress}%</span
											>{/if}
									</div>
									{#if row.subject}<div class="subject">{row.subject}</div>{/if}
									{#if row.task.status === 'FAILED'}
										<div class="error">{m.queue_parked()}</div>
									{/if}
									{#if row.task.errorMessage}
										<button
											type="button"
											class="error wrap-2"
											class:open={expanded[row.task.id]}
											aria-expanded={!!expanded[row.task.id]}
											title={row.task.errorMessage}
											onclick={() => (expanded[row.task.id] = !expanded[row.task.id])}
										>
											{m.queue_attempts({ count: row.task.attempts })} · {row.task.errorMessage}
										</button>
									{/if}
								</div>
								<span class="muted when">{new Date(row.task.createdAt).toLocaleTimeString()}</span>
								<button
									type="button"
									class="remove"
									onclick={() => removeTask(row.task.id)}
									disabled={row.task.status === 'RUNNING'}
									aria-label={m.queue_remove()}
								>
									<Icon name="close" size={16} />
								</button>
							</li>
						{/each}
					</ol>
				{:else}
					<p class="none muted">{m.queue_no_tasks()}</p>
				{/if}
			</div>
		</div>
	</div>
</Sheet>

<style>
	/* A fixed height, so switching queues or tasks finishing never resizes the sheet. */
	.wrap {
		--group-bg: var(--bg-grouped);
		height: min(520px, calc(100vh - 140px));
		display: flex;
		flex-direction: column;
		gap: 16px;
	}
	/* In the dark the sheet is lifted, so its cards take the page cards' colour. */
	:global(:root[data-scheme='dark']) .wrap {
		--group-bg: var(--bg-elev);
	}
	.summary {
		flex: none;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		font: var(--text-paragraph-2);
	}
	.summary .btn {
		flex: none;
		white-space: nowrap;
	}
	.panes {
		flex: 1 1 auto;
		min-height: 0;
		display: grid;
		grid-template-columns: 220px minmax(0, 1fr);
		gap: 16px;
	}
	.group {
		min-height: 0;
		overflow: auto;
		background: var(--group-bg);
		border-radius: var(--radius);
	}
	/* The queues: a sidebar list, the selected one marked like the top navigation. */
	.queues {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 6px;
	}
	.queues button {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		align-items: center;
		row-gap: 2px;
		column-gap: 8px;
		padding: 10px 12px;
		border-radius: 8px;
		text-align: left;
		color: var(--fg);
	}
	.queues button:hover {
		background: color-mix(in srgb, var(--fg) 6%, transparent);
	}
	.queues button[aria-selected='true'] {
		background: var(--accent-soft);
	}
	.queues button[aria-selected='true'] .q-name {
		color: var(--accent);
	}
	.q-name {
		font: var(--text-subheading);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.q-count {
		font: var(--text-paragraph-2);
		color: var(--secondary);
		font-variant-numeric: tabular-nums;
	}
	/* The state as plain text, coloured only when it needs attention. */
	.state {
		grid-column: 1 / -1;
		font: var(--text-paragraph-1);
		color: var(--secondary);
	}
	.state.running {
		color: var(--accent);
	}
	.state.retrying,
	.state.offline,
	.state.signed-out,
	.state.needs-plan,
	.state.parked {
		color: var(--error);
	}
	/* The tasks: rows with inset separators, as on the account page. */
	.panel {
		padding: 0 20px;
	}
	.panel:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}
	.none {
		margin: 0;
		height: 100%;
		display: grid;
		place-items: center;
		font: var(--text-paragraph-2);
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 14px 0;
		border-top: 1px solid var(--border);
	}
	li:first-child {
		border-top: 0;
	}
	li.running .job {
		color: var(--accent);
	}
	.main {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.job {
		font: var(--text-subheading);
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.dot {
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: var(--accent);
		animation: pulse 1s ease-in-out infinite alternate;
	}
	@keyframes pulse {
		to {
			opacity: 0.3;
		}
	}
	.subject,
	.error {
		font: var(--text-paragraph-1);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.subject {
		color: var(--secondary);
	}
	.error {
		color: var(--error);
	}
	/* An error message gets two lines before it is cut; a tap (or its tooltip) shows the rest. */
	.error.wrap-2 {
		white-space: normal;
		overflow-wrap: anywhere;
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		width: 100%;
		padding: 0;
		border: 0;
		background: none;
		text-align: start;
		cursor: pointer;
	}
	.error.wrap-2.open {
		display: block;
		-webkit-line-clamp: unset;
		line-clamp: unset;
	}
	.when {
		font: var(--text-paragraph-1);
		color: var(--secondary);
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.remove {
		width: 28px;
		height: 28px;
		flex: none;
		margin-right: -6px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		color: var(--secondary);
	}
	.remove:hover:not(:disabled) {
		background: color-mix(in srgb, var(--fg) 8%, transparent);
		color: var(--fg);
	}
	.remove:disabled {
		opacity: 0.3;
		cursor: default;
	}
	.pct {
		margin-left: 6px;
		color: var(--accent-2);
		font-variant-numeric: tabular-nums;
	}
	/* Phones: the queues become a row of chips above the list. */
	@media (max-width: 640px) {
		.panes {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto minmax(0, 1fr);
			gap: 12px;
		}
		.queues {
			flex-direction: row;
			overflow-x: auto;
			overflow-y: hidden;
			padding: 4px;
		}
		.queues button {
			flex: none;
			grid-template-columns: auto auto;
			padding: 8px 12px;
		}
		/* A short state under each chip, so it still says why sync is stuck;
		   only an idle queue, with nothing to say, shows none. */
		.queues .state.idle {
			display: none;
		}
		.panel {
			padding: 0 16px;
		}
	}
</style>
