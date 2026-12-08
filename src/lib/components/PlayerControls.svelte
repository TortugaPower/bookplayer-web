<script lang="ts">
	import Icon from './Icon.svelte';
	import SkipIcon from './SkipIcon.svelte';
	import { player, playerView } from '$lib/state/player.svelte';
	import { settings } from '$lib/state/settings.svelte';
	import { formatDuration } from '$lib/core/time';
	import { m } from '$lib/paraglide/messages';

	let { size = 'bar' }: { size?: 'bar' | 'large' } = $props();
	const s = $derived(playerView.s);
	const chapter = $derived(playerView.currentChapter);
	let scrubbing = $state(false);
	let scrubValue = $state(0);

	// Chapter-relative or whole-book labels, remaining or total.
	const useChapter = $derived(settings.value.use_chapter_context && !!chapter);
	const base = $derived(useChapter && chapter ? chapter.start : 0);
	const total = $derived(useChapter && chapter ? chapter.duration : s.duration);
	const shown = $derived((scrubbing ? scrubValue : s.position) - base);
	const elapsed = $derived(Math.max(0, shown));
	const rightLabel = $derived(
		settings.value.use_remaining_time
			? m.player_remaining({
					remaining: formatDuration(Math.max(0, total - elapsed) / (s.speed || 1))
				})
			: formatDuration(total)
	);
	const max = $derived(Math.max(1, Math.ceil(total)));
	const fill = $derived(`${Math.min(100, Math.max(0, (elapsed / max) * 100))}%`);
	const big = $derived(size === 'large');
</script>

<div class="controls" class:large={big}>
	<button
		type="button"
		class="ctl"
		onclick={() => player.previousChapter()}
		aria-label={m.player_previous_chapter()}
	>
		<Icon name="prev" size={big ? 28 : 24} />
	</button>
	<button
		type="button"
		class="ctl"
		onclick={() => player.rewind()}
		aria-label={m.player_rewind({ seconds: settings.value.rewind_interval })}
	>
		<SkipIcon direction="back" seconds={settings.value.rewind_interval} size={big ? 32 : 28} />
	</button>
	<button
		type="button"
		class="ctl play"
		onclick={() => player.toggle()}
		aria-label={playerView.wantsPlay ? m.player_pause() : m.player_play()}
		aria-pressed={playerView.wantsPlay}
	>
		<Icon name={playerView.wantsPlay ? 'pause' : 'play'} size={big ? 34 : 24} />
	</button>
	<button
		type="button"
		class="ctl"
		onclick={() => player.forward()}
		aria-label={m.player_forward({ seconds: settings.value.forward_interval })}
	>
		<SkipIcon direction="forward" seconds={settings.value.forward_interval} size={big ? 32 : 28} />
	</button>
	<button
		type="button"
		class="ctl"
		onclick={() => player.nextChapter()}
		aria-label={m.player_next_chapter()}
	>
		<Icon name="next" size={big ? 28 : 24} />
	</button>
</div>
<div class="seek" class:large={big}>
	<span class="time">{formatDuration(elapsed)}</span>
	<input
		type="range"
		class="bp-range"
		style:--fill={fill}
		min="0"
		{max}
		step="1"
		value={elapsed}
		oninput={(e) => {
			scrubbing = true;
			scrubValue = base + (e.target as HTMLInputElement).valueAsNumber;
		}}
		onchange={(e) => {
			scrubbing = false;
			void player.seek(base + (e.target as HTMLInputElement).valueAsNumber);
		}}
		aria-label={m.player_seek()}
		aria-valuetext={m.player_elapsed_of_total({
			elapsed: formatDuration(s.position),
			total: formatDuration(s.duration)
		})}
		disabled={!settings.value.progress_bar_seeking}
	/>
	<span class="time right">{rightLabel}</span>
</div>
{#if !big}
	<!-- While a pressed book's chapters load, its title: what a one-file book shows anyway. -->
	<div class="chapter" aria-live="polite">{chapter?.title ?? s.item?.title ?? ''}</div>
{/if}

<style>
	.controls {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 22px;
	}
	/* 30px apart where there's room (344px wide), closer on a narrow card: a
	   fixed gap overflowed a phone's card and squeezed play into an oval. */
	.controls.large {
		gap: 0;
		justify-content: space-between;
		width: 100%;
		max-width: 344px;
		margin: 8px auto 12px;
	}
	.ctl {
		flex: none;
		color: var(--secondary);
		display: grid;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 50%;
		transition: color 0.12s;
	}
	.ctl:hover {
		color: var(--primary);
	}
	.play {
		width: 44px;
		height: 44px;
		background: var(--accent-2);
		color: var(--accent-2-fg);
	}
	.large .play {
		width: 64px;
		height: 64px;
	}
	.play:hover {
		color: var(--accent-2-fg);
		filter: brightness(1.08);
	}
	.seek {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-top: 2px;
	}
	.time {
		font: var(--text-paragraph-2);
		font-variant-numeric: tabular-nums;
		min-width: 56px;
		color: var(--secondary);
	}
	.time.right {
		text-align: right;
	}
	.large .time {
		min-width: 50px;
		font: var(--text-paragraph-1);
	}
	.seek input {
		flex: 1;
	}
	.chapter {
		text-align: center;
		font: var(--text-paragraph-2);
		/* One line, even empty, so the bar never changes height. */
		min-height: 1.4em;
		min-height: 1lh;
		color: var(--primary);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		margin-top: 2px;
	}
</style>
