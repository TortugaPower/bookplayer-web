export interface Toast {
	id: number;
	text: string;
	kind: 'info' | 'error';
}

class ToastState {
	items = $state<Toast[]>([]);
	private n = 0;

	show(text: string, kind: Toast['kind'] = 'info', ms = 3500) {
		const id = ++this.n;
		this.items = [...this.items, { id, text, kind }];
		setTimeout(() => (this.items = this.items.filter((t) => t.id !== id)), ms);
	}
}

export const toast = new ToastState();
