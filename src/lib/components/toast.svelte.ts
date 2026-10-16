export interface ToastAction {
	label: string;
	href: string;
}

export interface Toast {
	id: number;
	text: string;
	kind: 'info' | 'error';
	action?: ToastAction;
}

class ToastState {
	items = $state<Toast[]>([]);
	private n = 0;

	/** A toast with an action stays a little longer, to leave time to use it. */
	show(
		text: string,
		kind: Toast['kind'] = 'info',
		{ action, ms = action ? 6000 : 3500 }: { action?: ToastAction; ms?: number } = {}
	) {
		const id = ++this.n;
		this.items = [...this.items, { id, text, kind, action }];
		setTimeout(() => this.dismiss(id), ms);
	}

	dismiss(id: number) {
		this.items = this.items.filter((t) => t.id !== id);
	}
}

export const toast = new ToastState();
