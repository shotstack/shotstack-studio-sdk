/**
 * @jest-environment jsdom
 */
import { TransformFields } from "../src/core/ui/composites/TransformFields";

type Doc = Record<string, unknown>;

// The fixtures are JSON data; jsdom does not provide structuredClone.
globalThis.structuredClone ??= value => JSON.parse(JSON.stringify(value));

function createEdit(initial: { doc?: Doc; resolved?: Doc; bound?: Record<string, string> } = {}) {
	const doc: Doc = { start: 0, length: 5, asset: { type: "image", src: "a.png" }, ...initial.doc };
	const other: Doc = { start: 5, length: 5, asset: { type: "video", src: "b.mp4" } };
	const docs: Record<string, Doc | undefined> = { clip: doc, other };
	const state = { resolved: { id: "clip", ...doc, ...initial.resolved } as Doc };
	const document = {
		getClipById: (id: string) => (docs[id] ? { clip: docs[id], trackIndex: 0, clipIndex: id === "clip" ? 0 : 1 } : null),
		replaceClipProperties: jest.fn((_track: number, index: number, props: Doc) => {
			const target = (index === 0 ? docs["clip"] : docs["other"]) as Doc;
			const { id } = target;
			Object.keys(target).forEach(key => delete target[key]);
			Object.assign(target, JSON.parse(JSON.stringify(props)));
			// The real document keeps the clip's own id rather than the one in the replacement.
			if (id === undefined) delete target["id"];
			else target["id"] = id;
		})
	};
	const edit = {
		size: { width: 1920, height: 1080 },
		getResolvedClipById: jest.fn((id: string) => {
			if (!docs[id]) return null;
			return id === "clip" ? state.resolved : { id, ...docs[id] };
		}),
		getDocument: jest.fn(() => document),
		updateClipInDocument: jest.fn((id: string, updates: Doc) => {
			if (docs[id]) Object.assign(docs[id] as Doc, updates);
		}),
		resolveClip: jest.fn(),
		commitClipUpdate: jest.fn(),
		getMergeFieldForProperty: jest.fn((_id: string, path: string) => initial.bound?.[path] ?? null)
	};
	return { edit, doc, other, docs, state, document };
}

describe("TransformFields", () => {
	let host: HTMLDivElement;
	let fields: TransformFields;

	function mount(initial: Parameters<typeof createEdit>[0] = {}) {
		const made = createEdit(initial);
		fields = new TransformFields(made.edit as never);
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
	function pointer(label: string, kind: "pointerdown" | "pointerup" | "lostpointercapture"): void {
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
		const { edit } = mount();

		typeInto("X", "160");

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [id, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect(id).toBe("clip");
		expect(initial.offset).toBeUndefined();
		expect(final.offset.x).toBe(160 / 1920);
	});

	it("commits Y downwards: 100 px down is a negative offset", () => {
		const { edit } = mount({ doc: { offset: { x: 0.2 } } });

		typeInto("Y", "100");

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const final = edit.commitClipUpdate.mock.calls[0][2];
		expect(final.offset).toEqual({ x: 0.2, y: -100 / 1080 });
	});

	it("keeps a zero Y free of negative zero", () => {
		const { edit } = mount({ doc: { offset: { y: 0.1 } } });

		typeInto("Y", "0");

		const written = edit.updateClipInDocument.mock.calls[0][1] as { offset: { y: number } };
		expect(Object.is(written.offset.y, 0)).toBe(true);
	});

	it("clamps offsets to the schema range", () => {
		const { edit } = mount();

		typeInto("X", "999999");

		expect(edit.commitClipUpdate.mock.calls[0][2].offset.x).toBe(10);
	});

	it("commits rotation as transform.rotate.angle and keeps the other transform fields", () => {
		const { edit } = mount({ doc: { transform: { flip: { horizontal: true } } } });

		typeInto("Rotation", "8");

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		expect(edit.commitClipUpdate.mock.calls[0][2].transform).toEqual({ flip: { horizontal: true }, rotate: { angle: 8 } });
	});

	it("accepts rotation across the schema range", () => {
		const { edit } = mount();

		typeInto("Rotation", "-270");
		typeInto("Rotation", "400");

		expect(edit.commitClipUpdate.mock.calls.map(c => c[2].transform.rotate.angle)).toEqual([-270, 360]);
	});

	it("commits scale as a fraction, within 10 to 200 percent", () => {
		const { edit } = mount();

		typeInto("Scale", "150%");
		typeInto("Scale", "5");
		typeInto("Scale", "500");

		expect(edit.commitClipUpdate.mock.calls.map(c => c[2].scale)).toEqual([1.5, 0.1, 2]);
	});

	it("steps by 10 px, 5 percent and 5 degrees, one history entry per tap", () => {
		const { edit } = mount();

		stepper("X", 1).click();
		stepper("Y", 1).click();
		stepper("Scale", -1).click();
		stepper("Rotation", 1).click();

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(4);
		expect(edit.commitClipUpdate.mock.calls[0][2].offset.x).toBe(10 / 1920);
		expect(edit.commitClipUpdate.mock.calls[1][2].offset.y).toBe(-10 / 1080);
		expect(edit.commitClipUpdate.mock.calls[2][2].scale).toBe(0.95);
		expect(edit.commitClipUpdate.mock.calls[3][2].transform.rotate.angle).toBe(5);
	});

	it("steps a scale above the range down to the maximum, never up", () => {
		const { edit } = mount({ doc: { scale: 3 } });

		expect(text("Scale").value).toBe("300%");
		expect(stepper("Scale", 1).disabled).toBe(true);
		stepper("Scale", -1).click();

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		expect(edit.commitClipUpdate.mock.calls[0][2].scale).toBe(2);
	});

	it("shows the document value after a commit that writes nothing", () => {
		const { edit } = mount({ doc: { offset: { x: 10 } } });
		expect(text("X").value).toBe("19200");

		typeInto("X", "999999");

		expect(edit.commitClipUpdate).not.toHaveBeenCalled();
		expect(text("X").value).toBe("19200");
	});

	it("previews a slider drag in the document and commits one entry on release", () => {
		const { edit } = mount();

		slide("Rotation", 10, 20, 30);

		expect(edit.updateClipInDocument).toHaveBeenCalledTimes(3);
		expect(edit.resolveClip).toHaveBeenCalledTimes(3);
		expect(edit.commitClipUpdate).not.toHaveBeenCalled();

		range("Rotation").dispatchEvent(new Event("change", { bubbles: true }));

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect(initial.transform).toBeUndefined();
		expect(final.transform.rotate.angle).toBe(30);
	});

	it("records the second clip's own state when a stepper follows a round trip on the first", () => {
		const { edit, doc } = mount({ doc: { scale: 1 } });
		const before = JSON.stringify(doc);

		pointer("Scale", "pointerdown");
		slide("Scale", 150, 100);
		pointer("Scale", "pointerup");
		fields.show("other");
		stepper("X", 1).click();

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [id, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect(id).toBe("other");
		expect(initial.asset).toEqual({ type: "video", src: "b.mp4" });
		expect(final.asset).toEqual({ type: "video", src: "b.mp4" });
		expect(JSON.stringify(doc)).toBe(before);
	});

	it("ends an open drag when another field commits, so each history entry holds only its own change", () => {
		const { edit, doc, state } = mount();
		// The real edit re-resolves the clip after every write.
		edit.resolveClip.mockImplementation((id: string) => {
			state.resolved = { id, ...JSON.parse(JSON.stringify(doc)) };
		});

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		stepper("X", 1).click();
		slide("Scale", 100);
		pointer("Scale", "pointerup");

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(2);
		const [[, scaleFrom, scaleTo], [, xFrom, xTo]] = edit.commitClipUpdate.mock.calls;
		expect([scaleFrom.scale, scaleTo.scale, scaleTo.offset]).toEqual([undefined, 1.5, undefined]);
		expect([xFrom.scale, xFrom.offset, xTo.scale]).toEqual([1.5, undefined, 1.5]);
		expect(xTo.offset.x).toBeCloseTo(10 / 1920);
		expect(doc["scale"]).toBe(1.5);
		expect(text("Scale").value).toBe("150%");

		pointer("Scale", "pointerdown");
		slide("Scale", 175, 150);
		pointer("Scale", "pointerup");

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(2);
		expect(doc["scale"]).toBe(1.5);
		expect(text("Scale").value).toBe("150%");
	});

	it("ends a drag against its own clip when another clip is shown, and ignores the rest of the gesture", () => {
		const { edit, other } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		fields.show("other");
		slide("Scale", 170);
		pointer("Scale", "pointerup");

		expect(edit.updateClipInDocument.mock.calls.every(call => call[0] === "clip")).toBe(true);
		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		const [id, initial, final] = edit.commitClipUpdate.mock.calls[0];
		expect([id, initial.scale, final.scale]).toEqual(["clip", 1, 1.5]);
		expect(other).not.toHaveProperty("scale");
		expect(text("Scale").value).toBe("100%");
	});

	it("rolls a round trip back to the clip as it was, writing nothing that persists and recording no history", () => {
		const { edit, doc } = mount({ doc: { transform: { flip: { horizontal: true } } } });
		const before = JSON.stringify(doc);

		pointer("Scale", "pointerdown");
		slide("Scale", 150, 100);
		pointer("Scale", "pointerup");
		pointer("Rotation", "pointerdown");
		slide("Rotation", 90, 0);
		pointer("Rotation", "pointerup");

		expect(JSON.stringify(doc)).toBe(before);
		expect(doc).not.toHaveProperty("scale");
		expect(edit.commitClipUpdate).not.toHaveBeenCalled();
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
		const { edit, docs } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		delete docs["clip"];
		pointer("Scale", "pointerup");

		expect(edit.commitClipUpdate).not.toHaveBeenCalled();
	});

	it("ends a drag in progress on dispose, against its own clip", () => {
		const { edit } = mount({ doc: { scale: 1 } });

		pointer("Scale", "pointerdown");
		slide("Scale", 150);
		fields.dispose();

		expect(edit.commitClipUpdate).toHaveBeenCalledTimes(1);
		expect(edit.commitClipUpdate.mock.calls[0][0]).toBe("clip");
	});

	it("snapshots document values, so a merge placeholder on another property survives", () => {
		const { edit } = mount({ doc: { offset: { y: "{{ Y }}" } }, resolved: { offset: { y: 0.1 } }, bound: { "offset.y": "Y" } });

		typeInto("X", "10");

		expect(edit.commitClipUpdate.mock.calls[0][1].offset.y).toBe("{{ Y }}");
		expect(edit.commitClipUpdate.mock.calls[0][2].offset).toEqual({ y: "{{ Y }}", x: 10 / 1920 });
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
