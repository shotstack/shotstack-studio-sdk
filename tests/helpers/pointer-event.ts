class FakePointerEvent extends Event {
	readonly pointerId: number;

	constructor(type: string, init: PointerEventInit) {
		super(type, init);
		this.pointerId = init.pointerId ?? 0;
	}
}

/** Dispatches `event` with a PointerEvent to construct, which jsdom lacks. It goes again after, as pixi changes the events it listens for where the class exists. */
export default function dispatchPointer(target: EventTarget, event: Event): void {
	Object.assign(globalThis, { PointerEvent: FakePointerEvent });
	target.dispatchEvent(event);
	Reflect.deleteProperty(globalThis, "PointerEvent");
}
