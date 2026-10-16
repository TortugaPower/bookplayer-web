<script lang="ts">
	let {
		checked,
		onchange,
		id,
		disabled = false,
		label
	}: {
		checked: boolean;
		onchange: (v: boolean) => void;
		id?: string;
		disabled?: boolean;
		label?: string;
	} = $props();
</script>

<button
	type="button"
	{id}
	class="switch"
	role="switch"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	onclick={() => onchange(!checked)}
>
	<span class="track"></span>
	<span class="thumb"></span>
</button>

<style>
	.switch {
		position: relative;
		width: 50px;
		height: 26px;
		flex: none;
	}
	.switch:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.track {
		position: absolute;
		left: 4px;
		right: 4px;
		top: 8px;
		height: 10px;
		border-radius: 999px;
		background: var(--secondary-system-fill);
		transition: background 0.15s;
	}
	.thumb {
		position: absolute;
		top: 0;
		left: 0;
		width: 26px;
		height: 26px;
		border-radius: 50%;
		background: #fff;
		box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
		transition:
			transform 0.15s,
			background 0.15s;
	}
	.switch[aria-checked='true'] .track {
		background: var(--accent-track);
	}
	.switch[aria-checked='true'] .thumb {
		transform: translateX(24px);
		background: var(--accent);
	}
</style>
