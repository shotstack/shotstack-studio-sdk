/** @internal What plugins add of one kind, in the order they added it */
export class Registry<Item> {
	private readonly entries: Item[] = [];
	private readonly listeners = new Set<() => void>();

	add(item: Item): () => void {
		this.entries.push(item);
		this.emit();
		return () => {
			this.entries.splice(this.entries.indexOf(item), 1);
			this.emit();
		};
	}

	items(): readonly Item[] {
		return [...this.entries];
	}

	on(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(): void {
		this.listeners.forEach(listener => listener());
	}
}
