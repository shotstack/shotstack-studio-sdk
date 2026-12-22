/**
 * @jest-environment jsdom
 */
import { Actions } from "../src/core/actions";
import { addEditActions } from "../src/core/edit-actions";
import { TransformFields } from "../src/core/ui/composites/TransformFields";
import contextOf from "./helpers/plugin-context";

type Doc = Record<string, unknown>;

// The fixtures are JSON data; jsdom does not provide structuredClone.
globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));

function createEdit(initial: { doc?: Doc; resolved?: Doc; bound?: Record<string, string> } = {}) {
	const doc: Doc = { start: 0, length: 5, asset: { type: "image", src: "a.png" }, ...initial.doc };
	const other: Doc = { start: 5, length: 5, asset: { type: "video", src: "b.mp4" } };
	const docs: Record<string, Doc | undefined> = { clip: doc, other };
	const state = { resolved: { id: "clip", ...doc, ...initial.resolved } as Doc };
	const document = {
		getClipById: (id: string) => (docs[id] ? { clip: docs[id], trackIndex: 0, clipIndex: id === "clip" ? 0 : 1 } : null)
	};
	// The undo entries the edit records: the clip's id, then its state at the transaction's first update and at the commit.
	const historyEntry = jest.fn();
	const transactions: Array<Record<"update" | "commit" | "cancel", jest.Mock>> = [];
	const edit = {
		actions: new Actions(),
		size: { width: 1920, height: 1080 },
		getResolvedClipById: jest.fn((id: string) => {
			if (!docs[id]) return null;
			return id === "clip" ? state.resolved : { id, ...docs[id] };
		}),
		getDocument: jest.fn(() => document),
		resolveClip: jest.fn(),
		// Like the edit's own: updates write in place and resolve the clip, and an ended transaction takes no more.
		beginTransaction: jest.fn(() => {
			const touched = new Map<string, Doc>();
			let open = true;
			const transaction = {
				update: jest.fn((id: string, updates: Doc) => {
					const target = docs[id];
					if (!open || !target) return false;
					if (!touched.has(id)) touched.set(id, structuredClone(target));
					Object.assign(target, updates);
					edit.resolveClip(id);
					return true;
				}),
				commit: jest.fn(async () => {
					if (!open) return;
					open = false;
					touched.forEach((before, id) => {
						const after = docs[id];
						if (after && JSON.stringify(after) !== JSON.stringify(before)) historyEntry(id, before, structuredClone(after));
					});
				}),
				cancel: jest.fn(() => {
					if (!open) return;
					open = false;
					touched.forEach((before, id) => {
						const target = docs[id];
						if (!target) return;
						Object.keys(target).forEach(key => delete target[key]);
						Object.assign(target, before);
						edit.resolveClip(id);
					});
				})
			};
			transactions.push(transaction);
			return transaction;
		}),
		getMergeFieldForProperty: jest.fn((_id: string, path: string) => initial.bound?.[path] ?? null)
	};
	addEditActions(edit as never);
	return { edit, doc, other, docs, state, historyEntry, transactions };
}

describe("TransformFields", () => {
	let host: HTMLDivElement;
	let fields: TransformFields;

	function mount(initial: Parameters<typeof createEdit>[0] = {}) {
		const made = createEdit(initial);
		fields = new TransformFields(made.edit as never, contextOf(made.edit));
		fields.mount(host);
		fields.show("clip");
		return made;
	}

	const field = (label: string): HTMLElement =>
		[...host.querySelectorAll<HTMLElement>(".ss-value-field")].find(
			el => el.querySelector(".ss-value-field__label")?.textContent === label
		) as HTMLElement;
	const text = (label: string): HTMLInputElement => field(label).querySelector(".ss-value-field__input") as HTMLInputElement;
	const range = (label: string): HTMLInputElement => field(label).querySelector('input[type="range"]') as HTMLInputElement;
	const stepper = (label: string, dir: -1 | 1): HTMLButtonElement =>
		field(label).querySelector(`.ss-step-btn[data-step="${dir}"]`) as HTMLButtonElement;

	// jsdom has no PointerEvent, so a MouseEvent carries the pointer id the handlers read.
	function pointer(label: string, kind: "pointerdown" | "pointerup"): void {
		const event = new MouseEvent(kind, { bubbles: true });
		Object.assign(event, { pointerId: 1 });
		range(label).dispatchEvent(event);
	}

	function slide(label: string, ...values: number[]): void {
		values.forEach(v => {
			range(label).value = String(v);
			range(label).dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	function typeInto(label: string, value: string): void {
		text(label).focus();
		text(label).value = value;
		text(label).blur();
	}

	beforeEach(() => {
		host = document.createElement("div");
		document.body.appendChild(host);
	});

	afterEach(() => {
		fields.dispose();
		host.remove();
	});

	it("shows offset in output pixels, scale as a percentage and rotation in degrees", () => {
		mount({ resolved: { offset: { x: 0.1, y: 0.25 }, scale: 0.5, transform: { rotate: { angle: 30 } } } });

		expect(text("X").value).toBe("192");
		expect(text("Y").value).toBe("-270");
		expect(text("Scale").value).toBe("50%");
		expect(text("Rotation").value).toBe("30°");
	});

	it("shows defaults for a clip with no offset, scale or rotation", () => {
		mount();

		expect([text("X").value, text("Y").value, text("Scale").value, text("Rotation").value]).toEqual(["0", "0", "100%", "0°"]);
	});

	it("asks for a text keyboard where a minus sign is needed and a decimal pad for scale", () => {
		mount();

		const keyboards = ["X", "Y", "Scale", "Rotation"].map(label => text(label).getAttribute("inputmode"));
		expect(keyboards).toEqual(["text", "text", "decimal", "text"]);
	});

	it("commits X as a fraction of the edit width in one history entry", () => {
		const { historyEntry, transactions } = mount();

		typeInto("X", "160");

		expect(transactions.map(({ update, commit }) => [update.mock.calls.length, commit.mock.calls.length])).toEqual([[1, 1]]);
		expect(historyEntry).toHaveBeenCalledTimes(1);
		const [id, initial, final] = historyEntry.mock.calls[0];
		expect(id).toBe("clip");
		expect(initial.offset).toBeUndefined();
		expect(final.offset.x).toBe(160 / 1920);
	});

	it("commits Y downwards: 100 px down is a negative offset", () => {
		const { historyEntry } = mount({ doc: { offset: { x: 0.2 } } });

		typeInto("Y", "100");

		expect(historyEntry).toHaveBeenCalledTimes(1);
		const final = historyEntry.mock.calls[0][2];
		expect(final.offset).toEqual({ x: 0.2, y: -100 / 1080 });
	});

	it("keeps a zero Y free of negative zero", () => {
		const { transactions } = mount({ doc: { offset: { y: 0.1 } } });

		typeInto("Y", "0");

		const written = transactions[0].update.mock.calls[0][1] as { offset: { y: number } };
		expect(Object.is(written.offset.y, 0)).toBe(true);
	});

	it("clamps offsets to the schema range", () => {
		const { historyEntry } = mount();

		typeInto("X", "999999");

		expect(historyEntry.mock.calls[0][2].offset.x).toBe(10);
	});

	it("commits rotation as transform.rotate.angle and keeps the other transform fields", () => {
		const { historyEntry } = mount({ doc: { transform: { flip: { horizontal: true } } } });

		typeInto("Rotation", "8");

		expect(historyEntry).toHaveBeenCalledTimes(1);
		expect(historyEntry.mock.calls[0][2].transform).toEqual({ flip: { horizontal: true }, rotate: { angle: 8 } });
	});

	it("accepts rotation across the schema range", () => {
		const { historyEntry } = mount();

		typeInto("Rotation", "-270");
		typeInto("Rotation", "400");

		expect(historyEntry.mock.calls.map(c => c[2].transform.rotate.angle)).toEqual([-270, 360]);
	});

	it("commits scale as a fraction, within 10 to 200 percent", () => {
		const { historyEntry } = mount();

		typeInto("Scale", "150%");
		typeInto("Scale", "5");
		typeInto("Scale", "500");

		expect(historyEntry.mock.calls.map(c => c[2].scale)).toEqual([1.5, 0.1, 2]);
	});

	it("steps by 10 px, 5 percent and 5 degrees, one history entry per tap", () => {
		const { historyEntry, transactions } = mount();

		stepper("X", 1).click();
		stepper("Y", 1).click();
		stepper("Scale", -1).click();
		stepper("Rotation", 1).click();

		expect(transactions.map(({ commit }) => commit.mock.calls.length)).toEqual([1, 1, 1, 1]);
		expect(historyEntry).toHaveBeenCalledTimes(4);
		expect(historyEntry.mock.calls[0][2].offset.x).toBe(10 / 1920);
		expect(historyEntry.mock.calls[1][2].offset.y).toBe(-10 / 1080);
		expect(historyEntry.mock.calls[2][2].scale).toBe(0.95);
		expect(historyEntry.mock.calls[3][2].transform.rotate.angle).toBe(5);
	});

	it("steps a scale above the range down to the maximum, never up", () => {
		const { historyEntry } = mount({ doc: { scale: 3 } });

		expect(text("Scale").value).toBe("300%");
		expect(stepper("Scale", 1).disabled).toBe(true);
		stepper("Scale", -1).click();

		expect(historyEntry).toHaveBeenCalledTimes(1);
		expect(historyEntry.mock.calls[0][2].scale).toBe(2);
	});

	it("shows the document value after a commit that writes nothing", () => {
		const { historyEntry } = mount({ doc: { offset: { x: 10 } } });
		expect(text("X").value).toBe("19200");

		typeInto("X", "999999");

		expect(historyEntry).not.toHaveBeenCalled();
		expect(text("X").value).toBe("19200");
	});

	it("previews a slider drag in the document and commits one entry on release", () => {
		const { doc, historyEntry, transactions } = mount();

		slide("Rotation", 10, 20, 30);

		expect(transactions).toHaveLength(1);
		expect(transactions[0].update).toHaveBeenCalledTimes(3);
		expect(transactions[0].commit).not.toHaveBeenCalled();
		expect(doc["transform"]).toEqual({ rotate: { angle: 30 } });

		range("Rotation").dispatchEvent(new Event("change", { bubbles: true }));

		expect(transactions).toHaveLength(1);
		expect(transactions[0].commit).toHaveBeenCalledTimes(1);
		expect(historyEntry).toHaveBeenCalledTimes(1);
		const [, initial, final] = historyEntry.mock.calls[0];
		expect(initial.transform).toBeUndefined();
		expect(final.transform.rotate.angle).toBe(30);
	});

	it("records the second clip's own state when a stepper follows a round trip on the first", () => {
		const { doc, historyEntry } = mount({ doc: { scale: 1 } });
		const before = JSON.stringify(doc);

		pointer("Scale", "pointerdown");
		slide("Scale", 150, 100);
		pointer("Scale", "pointerup");
		fields.show("other");
		stepper("X", 1).click();

		expect(historyEntry).toHaveBeenCalledTimes(1);
		const [id, initial, final] = historyEntry.mock.calls[0];
		expect(id).toBe("other");
		expect(initial.asset).toEqual({ type: "video", src: "b.mp4" });
		expect(final.asset).toEqual({ type: "video", src: "b.mp4" });
		expect(JSON.stringify(doc)).toBe(before);
	});

	it("ends an open drag when another field commits, so each history entry holds only its own change", () => {
		const { edit, doc, state, historyEntry } = mount();
		// The real edit re-resolves the clip after every write.
		edit.resolveClip.mockImplementation((id: string) => {
			state.resolved = { id, ...JSON.parse(JSON.stringify(doc)) };
		});

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		stepper("X", 1).click();
		slide("Scale", 100);
		pointer("Scale", "pointerup");

		expect(historyEntry).toHaveBeenCalledTimes(2);
		const [[, scaleFrom, scaleTo], [, xFrom, xTo]] = historyEntry.mock.calls;
		expect([scaleFrom.scale, scaleTo.scale, scaleTo.offset]).toEqual([undefined, 1.5, undefined]);
		expect([xFrom.scale, xFrom.offset, xTo.scale]).toEqual([1.5, undefined, 1.5]);
		expect(xTo.offset.x).toBeCloseTo(10 / 1920);
		expect(doc["scale"]).toBe(1.5);
		expect(text("Scale").value).toBe("150%");

		pointer("Scale", "pointerdown");
		slide("Scale", 175, 150);
		pointer("Scale", "pointerup");

		expect(historyEntry).toHaveBeenCalledTimes(2);
		expect(doc["scale"]).toBe(1.5);
		expect(text("Scale").value).toBe("150%");
	});

	it("ends a drag against its own clip when another clip is shown, and ignores the rest of the gesture", () => {
		const { other, historyEntry, transactions } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		fields.show("other");
		slide("Scale", 170);
		pointer("Scale", "pointerup");

		expect(transactions).toHaveLength(1);
		expect(transactions[0].update.mock.calls.every(call => call[0] === "clip")).toBe(true);
		expect(transactions[0].commit).toHaveBeenCalledTimes(1);
		expect(historyEntry).toHaveBeenCalledTimes(1);
		const [id, initial, final] = historyEntry.mock.calls[0];
		expect([id, initial.scale, final.scale]).toEqual(["clip", 1, 1.5]);
		expect(other).not.toHaveProperty("scale");
		expect(text("Scale").value).toBe("100%");
	});

	it("rolls a round trip back to the clip as it was, writing nothing that persists and recording no history", () => {
		const { doc, historyEntry, transactions } = mount({ doc: { transform: { flip: { horizontal: true } } } });
		const before = JSON.stringify(doc);

		pointer("Scale", "pointerdown");
		slide("Scale", 150, 100);
		pointer("Scale", "pointerup");
		pointer("Rotation", "pointerdown");
		slide("Rotation", 90, 0);
		pointer("Rotation", "pointerup");

		expect(JSON.stringify(doc)).toBe(before);
		expect(doc).not.toHaveProperty("scale");
		expect(transactions.map(({ commit, cancel }) => [commit.mock.calls.length, cancel.mock.calls.length])).toEqual([
			[0, 1],
			[0, 1]
		]);
		expect(historyEntry).not.toHaveBeenCalled();
	});

	it("follows an undo after a round trip", () => {
		const { state } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150, 100);
		pointer("Scale", "pointerup");
		state.resolved = { id: "clip", scale: 0.5 };
		fields.show("clip");

		expect(text("Scale").value).toBe("50%");
	});

	it("drops a drag whose clip has gone", () => {
		const { docs, historyEntry } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		delete docs["clip"];
		pointer("Scale", "pointerup");

		expect(historyEntry).not.toHaveBeenCalled();
	});

	it("ends a drag in progress on dispose, against its own clip", () => {
		const { historyEntry } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		fields.dispose();

		expect(historyEntry).toHaveBeenCalledTimes(1);
		expect(historyEntry.mock.calls[0][0]).toBe("clip");
	});

	it("commits document values, so a merge placeholder on another property survives", () => {
		const { historyEntry } = mount({ doc: { offset: { y: "{{ Y }}" } }, resolved: { offset: { y: 0.1 } }, bound: { "offset.y": "Y" } });

		typeInto("X", "10");

		expect(historyEntry.mock.calls[0][1].offset.y).toBe("{{ Y }}");
		expect(historyEntry.mock.calls[0][2].offset).toEqual({ y: "{{ Y }}", x: 10 / 1920 });
	});

	it.each(["x", "y"])("disables X and Y with one reason when offset.%s is keyframed", axis => {
		mount({ resolved: { offset: { x: 0, y: 0, [axis]: [{ start: 0, length: 1, from: 0, to: 0.1 }] } } });

		["X", "Y"].forEach(label => {
			expect(text(label).disabled).toBe(true);
			expect(stepper(label, 1).disabled).toBe(true);
			expect(field(label).querySelector(".ss-value-field__reason")?.textContent).toBe("Position is keyframed");
		});
		expect(text("Scale").disabled).toBe(false);
	});

	it("disables scale and rotation when keyframed", () => {
		mount({
			resolved: { scale: [{ start: 0, length: 1, from: 1, to: 2 }], transform: { rotate: { angle: [{ start: 0, length: 1, from: 0, to: 90 }] } } }
		});

		expect(field("Scale").querySelector(".ss-value-field__reason")?.textContent).toBe("Scale is keyframed");
		expect(field("Rotation").querySelector(".ss-value-field__reason")?.textContent).toBe("Rotation is keyframed");
		expect(range("Scale").disabled).toBe(true);
	});

	it("disables a merge-bound value with the merge field text and shows its resolved value", () => {
		mount({ doc: { scale: "{{ SIZE }}" }, resolved: { scale: 0.8 }, bound: { scale: "SIZE" } });

		expect(text("Scale").value).toBe("80%");
		expect(text("Scale").disabled).toBe(true);
		expect(field("Scale").querySelector(".ss-value-field__reason")?.textContent).toBe("Merge field: {{ SIZE }}");
		expect(text("X").disabled).toBe(false);
	});

	it("looks up merge bindings by each field's schema path", () => {
		mount({ bound: { "offset.x": "LEFT", "offset.y": "TOP", "transform.rotate.angle": "SPIN" } });

		const reasons = ["X", "Y", "Scale", "Rotation"].map(label => field(label).querySelector(".ss-value-field__reason")?.textContent);
		expect(reasons).toEqual(["Merge field: {{ LEFT }}", "Merge field: {{ TOP }}", "", "Merge field: {{ SPIN }}"]);
	});

	it("disables a value a plugin refuses to set, with its reason", () => {
		const { edit } = mount();
		edit.actions.wrap<{ path: string }>("clip.set", action => ({
			...action,
			can: payload => (payload.path === "offset.x" ? "Held by the layout" : action.can?.(payload))
		}));

		fields.show("clip");

		expect([text("X").disabled, field("X").querySelector(".ss-value-field__reason")?.textContent, text("Y").disabled]).toEqual([
			true,
			"Held by the layout",
			false
		]);
	});

	it("reads the new values on show, and re-enables fields that are no longer refused", () => {
		const { edit, state } = mount({ bound: { scale: "SIZE" } });
		expect(text("Scale").disabled).toBe(true);

		edit.getMergeFieldForProperty.mockReturnValue(null as never);
		state.resolved = { id: "clip", offset: { x: 0.5 }, scale: 2 };
		fields.show("clip");

		expect(text("X").value).toBe("960");
		expect(text("Scale").value).toBe("200%");
		expect(text("Scale").disabled).toBe(false);
	});

	it("leaves the fields alone while a slider drag is in progress", () => {
		const { state } = mount();

		slide("Scale", 150);
		state.resolved = { id: "clip", offset: { x: 0.5 }, scale: 0.2 };
		fields.show("clip");

		expect(text("Scale").value).toBe("150%");
		expect(text("X").value).toBe("0");
		range("Scale").dispatchEvent(new Event("change", { bubbles: true }));
	});

	it("removes its markup on dispose", () => {
		mount();
		fields.dispose();

		expect(host.querySelector(".ss-transform-fields")).toBeNull();
	});
});
