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
		external_update: m.job_external_update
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
		'signed-out': m['queue_state_signed-out']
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
</script>

<Sheet bind:open title={m.queue_title()}>
	<div class="wrap">
		<div class="summary">
			<span class="muted"
				>{lastSync ? m.queue_last_sync({ time: fmtTime(lastSync) }) : m.queue_never_synced()}</span
			>
			<button type="button" class="btn" onclick={() => wakeQueues()} disabled={total === 0}>
				<Icon name="refresh" size={16} />{m.queue_retry_now()}
			</button>
		</div>

		<div class="scroll">
			{#each byQueue as group (group.queue)}
				<section class="queue">
					<header>
						<h3>{queueLabel[group.queue]()}</h3>
						<span class="state {states[group.queue]}">{stateLabel[states[group.queue]]()}</span>
						<span class="muted count"
							>{group.rows.length === 1
								? m.queue_tasks_one()
								: m.queue_tasks({ count: group.rows.length })}</span
						>
					</header>
					<div class="box">
						{#if group.rows.length}
							<ol>
								{#each group.rows as row (row.task.id)}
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
												<div class="error">
													{m.queue_attempts({ count: row.task.attempts })} · {row.task.errorMessage}
												</div>
											{/if}
										</div>
										<span class="muted when"
											>{new Date(row.task.createdAt).toLocaleTimeString()}</span
										>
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
				</section>
			{/each}
		</div>
	</div>
</Sheet>

<style>
	.wrap {
		height: min(560px, 72vh);
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		font: var(--text-paragraph-2);
	}
	/* One fixed slot per queue: a queue gaining or losing tasks never moves the others. */
	.scroll {
		flex: 1 1 auto;
		min-height: 0;
		display: grid;
		grid-template-rows: repeat(5, minmax(0, 1fr));
		gap: 14px;
	}
	.queue {
		min-height: 0;
		display: flex;
		flex-direction: column;
	}
	.box {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: 10px;
	}
	.none {
		margin: 0;
		height: 100%;
		display: grid;
		place-items: center;
		font: var(--text-paragraph-1);
	}
	.queue header {
		flex: none;
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 6px;
	}
	h3 {
		font: var(--text-h4);
		margin: 0;
	}
	.count {
		margin-left: auto;
		font: var(--text-paragraph-1);
	}
	.state {
		font: var(--text-caption);
		font-weight: 600;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--bg-sunken);
		color: var(--secondary);
	}
	.state.running {
		background: var(--accent-soft);
		color: var(--accent);
	}
	.state.retrying,
	.state.offline,
	.state.signed-out {
		background: color-mix(in srgb, var(--error) 14%, transparent);
		color: var(--error);
	}
	ol {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 12px;
		border-top: 1px solid var(--border);
	}
	li:first-child {
		border-top: 0;
	}
	li.running {
		background: var(--accent-soft);
	}
	.main {
		flex: 1;
		min-width: 0;
		display: grid;
		gap: 2px;
	}
	.job {
		font: var(--text-paragraph-2);
		font-weight: 600;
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
	.when {
		font: var(--text-caption);
		white-space: nowrap;
	}
	.remove {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		display: grid;
		place-items: center;
		color: var(--secondary);
	}
	.remove:hover:not(:disabled) {
		background: var(--bg-sunken);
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
</style>
