import { Listeners } from "./listeners";

/** @internal What plugins add of one kind, in the order they added it */
export class Registry<Item> extends Listeners {
	private readonly entries: Item[] = [];

	add(item: Item): () => void {
		this.entries.push(item);
		this.emit();
		// Safe to call twice, as a plugin's early give-back and its removal both do
		return () => {
			const at = this.entries.indexOf(item);
			if (at < 0) return;
			this.entries.splice(at, 1);
			this.emit();
		};
	}

	items(): readonly Item[] {
		return [...this.entries];
	}
}
