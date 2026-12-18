import { Listeners } from "./listeners";

/** @internal What plugins add of one kind, in the order they added it */
export class Registry<Item> extends Listeners {
	private readonly entries: Item[] = [];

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
}
