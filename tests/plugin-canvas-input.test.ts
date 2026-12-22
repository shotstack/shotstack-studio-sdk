/**
 * @jest-environment jsdom
 */
import { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import type { PluginContext, StudioPlugin } from "@core/plugins";
import { selectionHandles } from "@core/ui/selection-handles-plugin";
import { UIController } from "@core/ui/ui-controller";
import type { Clip } from "@schemas";
import { TimelineStateManager } from "@timeline/timeline-state";
import * as pixi from "pixi.js";

import dispatchPointer from "./helpers/pointer-event";
import { frames, mountStudio } from "./helpers/studio-canvas";

const settle = (ms = 10) =>
	new Promise(resolve => {
		setTimeout(resolve, ms);
	});

const EVENTS = ["clip:click", "clip:doubleclick", "background:click"] as const;
const SQUARE: Clip = {
	asset: { type: "shape", shape: "rectangle", width: 100, height: 100, rectangle: { width: 100, height: 100 } },
	start: 0,
	length: 2,
	fit: "none"
};

let edit: Edit;
let canvas: Canvas;
let context: PluginContext;
/** The id of the clip the studio opens with, which fills the frame */
let clipId: string;
/** The canvas container, which jsdom doesn't lay out */
let root = { width: 1180, height: 820 };
let uis: UIController[];

const install = (name: string): PluginContext => edit.use({ name, setup: given => given });
const run = (action: string, payload?: unknown) => context.unstable_actions.run(action, payload);
const focused = () => context.unstable_state.get().focusedClip;

/** `before` runs before the canvas loads */
async function mount(before: (made: Edit) => void): Promise<void> {
	({ edit, canvas } = await mountStudio(made => {
		document.querySelector("[data-shotstack-studio]")!.getBoundingClientRect = () => DOMRect.fromRect(root);
		before(made);
	}));
	frames(canvas, 2);
	clipId = edit.getClipId(0, 0) as string;
}

beforeEach(async () => {
	root = { width: 1180, height: 820 };
	uis = [];
	await mount(made => made.use(selectionHandles()));
	context = install("acme-input");
});

afterEach(() => {
	uis.forEach(ui => ui.dispose());
	edit.dispose();
	jest.restoreAllMocks();
});

/** The id of a small clip added on a new top track, left of the middle */
async function add(): Promise<string> {
	await edit.addTrack(0, { clips: [{ ...SQUARE, offset: { x: -0.4, y: 0 } }] });
	await settle();
	frames(canvas, 2);
	return edit.getClipId(0, 0) as string;
}

/** Loads a canvas in a root of its own */
async function load(made: Canvas): Promise<void> {
	document.body.innerHTML = "<div data-shotstack-studio></div>";
	document.querySelector("[data-shotstack-studio]")!.getBoundingClientRect = () => DOMRect.fromRect(root);
	await made.load();
	made.application.stop();
	frames(made, 2);
}

/** A second canvas on the edit, in a root of its own and each with a UI. Fingers and presses go to it from here on. */
async function addCanvas(): Promise<Canvas> {
	const first = canvas;
	edit.removePlugin("selection-handles");
	uis.push(UIController.create(edit, first));
	canvas = new Canvas(edit);
	uis.push(UIController.create(edit, canvas));
	await load(canvas);
	return first;
}

/** What `act` does on another canvas, with both drawn after as on a page */
const on = (other: Canvas, act: () => void): void => {
	const kept = canvas;
	canvas = other;
	act();
	canvas = kept;
	frames(canvas, 1);
};

/** A pointer event over a point in the edit's pixels, on what Pixi finds there */
function pointer(type: string, x: number, y: number, pointerType: string): void {
	const { rootBoundary } = canvas.application.renderer.events;
	rootBoundary.rootTarget = canvas.application.stage;
	const event = new pixi.FederatedPointerEvent(rootBoundary);
	const nativeEvent = { timeStamp: performance.now(), composedPath: () => [canvas.application.canvas] };
	Object.assign(event, { type, pointerType, pointerId: 1, button: 0, buttons: 1, isPrimary: true, isTrusted: true, nativeEvent });
	const at = canvas.getViewportContainer().toGlobal({ x, y });
	event.global.copyFrom(at);
	event.client.copyFrom(at);
	event.screen.copyFrom(at);
	rootBoundary.mapEvent(event);
}

function press(x: number, y: number, pointerType = "mouse"): void {
	pointer("pointerdown", x, y, pointerType);
	pointer("pointerup", x, y, pointerType);
	frames(canvas, 1);
}

/** Selected, and outlined as a press finds it */
const select = () => {
	edit.selectClip(0, 0);
	frames(canvas, 1);
};
const pressClip = (pointerType?: string) => press(640, 360, pointerType);
const pressBackground = (pointerType?: string) => press(640, -60, pointerType);

/** What `given` hears from here on, with the selection as each listener reads it */
function hear(given = context): unknown[][] {
	const heard: unknown[][] = [];
	EVENTS.forEach(event => given.unstable_onCanvas(event, payload => heard.push([event, payload.clipId, [...given.unstable_state.get().selection]])));
	return heard;
}

describe("canvas presses", () => {
	it("hears a double-click with the clip's id", () => {
		const heard: unknown[] = [];
		context.unstable_onCanvas("clip:doubleclick", payload => heard.push(payload));
		select();

		pressClip();
		pressClip();

		expect(heard).toEqual([{ clipId }]);
	});

	it("hears a background click", () => {
		const heard: unknown[] = [];
		context.unstable_onCanvas("background:click", payload => heard.push(payload));

		pressBackground();

		expect(heard).toEqual([{ clipId: null }]);
	});

	it.each([
		["mouse", "selected"],
		["mouse", "unselected"],
		["touch", "selected"],
		["touch", "unselected"]
	])(
		"hears one click for each %s press on a clip that starts %s, once the selection has changed, and then the double-click",
		(pointerType, start) => {
			if (start === "selected") select();
			const heard = hear();

			pressClip(pointerType);
			pressClip(pointerType);
			pressBackground(pointerType);

			expect(heard).toEqual([
				["clip:click", clipId, [clipId]],
				["clip:click", clipId, [clipId]],
				["clip:doubleclick", clipId, [clipId]],
				["background:click", null, []]
			]);
		}
	);

	it("hears clip.open as a double-click, and nothing where a double tap runs another action", async () => {
		const heard = hear();
		await run("clip.open", { clipId });
		const opened = heard.splice(0);
		context.unstable_actions.bindGesture("doubleTap", "playback.pause");
		select();

		pressClip();
		pressClip();

		expect([opened, heard]).toEqual([
			[["clip:doubleclick", clipId, []]],
			[
				["clip:click", clipId, [clipId]],
				["clip:click", clipId, [clipId]]
			]
		]);
	});

	it("stops with the returned call or its plugin, and goes on past a listener that throws", () => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const boom = new Error("boom");
		const heard: string[] = [];
		context.unstable_onCanvas("clip:click", () => {
			throw boom;
		});
		const stop = context.unstable_onCanvas("clip:click", () => heard.push("stopped"));
		install("acme-removed").unstable_onCanvas("clip:click", () => heard.push("removed"));
		context.unstable_onCanvas("clip:click", () => heard.push("kept"));

		pressClip();
		stop();
		edit.removePlugin("acme-removed");
		pressClip();
		edit.removePlugin("acme-input");
		context.unstable_onCanvas("clip:click", () => heard.push("late"));
		pressClip();

		expect([heard, logged.mock.calls]).toEqual([
			["stopped", "removed", "kept", "kept"],
			[
				["[acme-input]", boom],
				["[acme-input]", boom]
			]
		]);
	});
});

it("hears each press once on either of two canvases, and on the one left as the first goes", async () => {
	const first = await addCanvas();
	const heard = hear();
	pressClip();
	on(first, pressBackground);
	const both = heard.splice(0);
	uis[0]!.dispose();
	first.dispose();
	pressClip();
	pressBackground();

	expect([both, heard]).toEqual([
		[
			["clip:click", clipId, [clipId]],
			["background:click", null, []]
		],
		[
			["clip:click", clipId, [clipId]],
			["background:click", null, []]
		]
	]);
});

describe("canvas.click", () => {
	it("does what a press does: selects, counts towards a double tap and clears", async () => {
		const heard = hear();

		await run("canvas.click", { clipId });
		await run("canvas.click", { clipId });
		await run("canvas.click", { clipId: null });

		expect(heard).toEqual([
			["clip:click", clipId, [clipId]],
			["clip:click", clipId, [clipId]],
			["clip:doubleclick", clipId, [clipId]],
			["background:click", null, []]
		]);
	});

	it("refuses a clip that is gone", async () => {
		const heard = hear();

		expect([context.unstable_actions.can("canvas.click", { clipId: "gone" }), await run("canvas.click", { clipId: "gone" }), heard]).toEqual([
			"No clip with id gone",
			false,
			[]
		]);
	});

	it("carries the presses our handles take, and none of the canvas's own", () => {
		const sent: unknown[] = [];
		context.unstable_actions.wrap<{ clipId: string | null }>("canvas.click", click => ({
			...click,
			run: payload => {
				sent.push(payload);
				return click.run(payload);
			}
		}));

		pressClip();
		pressBackground();
		const own = sent.splice(0);
		select();
		pressClip();

		expect([own, sent]).toEqual([[], [{ clipId }]]);
	});
});

it("our handles log what a plugin throws around a press", async () => {
	const error = jest.spyOn(console, "error").mockImplementation(() => {});
	select();
	context.unstable_actions.wrap("canvas.click", click => ({
		...click,
		run: () => {
			throw new Error("Broken wrapper");
		}
	}));
	pressClip();
	await settle();

	expect(error.mock.calls).toEqual([['Action "canvas.click" failed:', new Error("Broken wrapper")]]);
});

describe("an overlay above our handles that sends its presses on", () => {
	it.each([
		["stops them there", true, ["clip:click"]],
		["lets them on to the handles", false, ["clip:click", "clip:click", "clip:doubleclick"]]
	])("%s", (_, stops, expected) => {
		context.unstable_registerCanvasOverlay({
			mount(layer) {
				const cover = new pixi.Container({ eventMode: "static", hitArea: new pixi.Rectangle(0, 0, 1280, 720) });
				cover.on("pointerdown", event => {
					if (stops) event.stopPropagation();
					run("canvas.click", { clipId });
				});
				layer.addChild(cover);
				Object.assign(layer, { zIndex: 100 });
			}
		});
		select();
		const heard = hear();

		pressClip();

		expect(heard.map(([event]) => event)).toEqual(expected);
	});
});

describe("clip focus", () => {
	/** The internal events the timeline and the glow follow, with `focusedClip` as each finds it */
	const events = () => {
		const fired: unknown[][] = [];
		edit.getInternalEvents().on(InternalEvent.ClipFocused, at => fired.push(["focused", at, focused()]));
		edit.getInternalEvents().on(InternalEvent.ClipBlurred, () => fired.push(["blurred", focused()]));
		return fired;
	};

	it("clip.focus and clip.blur fire what focusClip and blurClip fire", async () => {
		await add();
		const fired = events();
		edit.focusClip(1, 0);
		edit.blurClip();
		const direct = fired.splice(0);

		await run("clip.focus", { clipId });
		await run("clip.blur");

		expect([direct, fired]).toEqual([
			[
				["focused", { trackIndex: 1, clipIndex: 0 }, clipId],
				["blurred", null]
			],
			direct
		]);
	});

	it("refuses a clip that is gone", async () => {
		const fired = events();

		expect([context.unstable_actions.can("clip.focus", { clipId: "gone" }), await run("clip.focus", { clipId: "gone" }), fired]).toEqual([
			"No clip with id gone",
			false,
			[]
		]);
	});

	it.each<[string, () => unknown]>([
		["its delete", () => edit.deleteClip(0, 0)],
		["the undo of its add", () => edit.undo()],
		["its track's delete", () => edit.deleteTrack(0)],
		["load()", () => edit.load()],
		["a loadEdit()", () => edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: [SQUARE] }] } })],
		["a loadEdit() that keeps the clip", () => edit.loadEdit(edit.getEdit({ includeIds: true }))]
	])("ends with %s", async (_, end) => {
		const added = await add();
		await run("clip.focus", { clipId: added });
		const before = focused();
		const fired = events();

		await end();

		expect([before, focused(), fired]).toEqual([added, null, [["blurred", null]]]);
	});

	it("stays through another clip's delete", async () => {
		await add();
		await run("clip.focus", { clipId });

		await edit.deleteClip(0, 0);

		expect(focused()).toBe(clipId);
	});

	it.each([
		["on its track", true],
		["on a track above it", false]
	])("keeps the timeline's highlight on the clip as an earlier one %s is deleted and put back", async (_, onTrack) => {
		const above = await add();
		if (onTrack) await edit.addClip(1, { ...SQUARE, start: 100 });
		const [id, earlier] = onTrack ? [edit.getClipId(1, 1) as string, clipId] : [clipId, above];
		const timeline = new TimelineStateManager(edit);
		const lit = () =>
			timeline
				.getTracks()
				.flatMap(({ clips }) => clips)
				.filter(({ isFocused }) => isFocused)
				.map(clip => clip.id);

		await run("clip.focus", { clipId: id });
		const seen = [lit()];
		await run("clip.delete", { clipId: earlier });
		seen.push(lit());
		await edit.undo();
		seen.push(lit());
		await run("clip.blur");
		seen.push(lit());
		timeline.dispose();

		expect(seen).toEqual([[id], [id], [id], []]);
	});

	it("ends with the plugin that focused the clip, and outlives any other", async () => {
		const [first, second] = ["acme-first", "acme-second"].map(install);
		const added = await add();
		await first.unstable_actions.run("clip.focus", { clipId });
		await second.unstable_actions.run("clip.focus", { clipId: added });

		edit.removePlugin("acme-first");
		const kept = focused();
		edit.removePlugin("acme-second");

		expect([kept, focused()]).toEqual([added, null]);
	});

	type Actions = PluginContext["unstable_actions"];
	const goes = "goes with the plugin that focused the clip";
	const stays = "stays as its focuser goes";

	it.each<[string, string, (first: Actions, second: Actions) => unknown]>([
		[goes, "asked for a clip that is gone", first => first.run("clip.focus", { clipId: "gone" })],
		[stays, "was followed by another plugin on the same clip", (_, second) => second.run("clip.focus", { clipId })],
		[stays, "was followed by the host on the same clip", () => edit.focusClip(0, 0)],
		[
			stays,
			"ended its focus before another plugin's",
			async (first, second) => {
				await first.run("clip.blur", undefined);
				await second.run("clip.focus", { clipId });
			}
		]
	])("%s and since %s", async (outcome, _, then) => {
		const [first, second] = ["acme-first", "acme-second"].map(name => install(name).unstable_actions);
		await first.run("clip.focus", { clipId });
		await then(first, second);

		edit.removePlugin("acme-first");

		expect(focused()).toBe(outcome === goes ? null : clipId);
	});

	it("stays as a plugin goes whose own focus on the clip was refused", async () => {
		edit.focusClip(0, 0);
		context.unstable_actions.wrap("clip.focus", focus => ({ ...focus, can: () => "Not now" }));
		await install("acme-refused").unstable_actions.run("clip.focus", { clipId });

		edit.removePlugin("acme-refused");

		expect(focused()).toBe(clipId);
	});

	/** Holds each `clip.focus` until the call it returns */
	const hold = () => {
		let release = () => {};
		const held = new Promise<void>(resolve => {
			release = resolve;
		});
		context.unstable_actions.wrap<{ clipId: string }>("clip.focus", focus => ({
			...focus,
			run: async payload => {
				await held;
				return focus.run(payload);
			}
		}));
		return release;
	};

	it("stays on a clip the host focused while a plugin's own focus waited", async () => {
		const added = await add();
		hold();
		install("acme-held").unstable_actions.run("clip.focus", { clipId });
		edit.focusClip(0, 0);

		edit.removePlugin("acme-held");

		expect(focused()).toBe(added);
	});

	it("ends once, as the plugin blurs it, and not again as the plugin goes", async () => {
		const { run: runFirst } = install("acme-first").unstable_actions;
		await runFirst("clip.focus", { clipId });
		const fired = events();

		await runFirst("clip.blur", undefined);
		edit.removePlugin("acme-first");

		expect(fired).toEqual([["blurred", null]]);
	});

	it("ends at once when the plugin that asked is gone by the time it lands", async () => {
		const late = install("acme-late").unstable_actions;
		edit.removePlugin("acme-late");
		await late.run("clip.focus", { clipId });
		const after = focused();

		const release = hold();
		const fired = events();
		const asked = install("acme-held").unstable_actions.run("clip.focus", { clipId });
		edit.removePlugin("acme-held");
		release();
		await asked;

		expect([after, focused(), fired.map(([event]) => event)]).toEqual([null, null, ["focused", "blurred"]]);
	});
});

describe("a pinch", () => {
	/** A finger on the canvas. jsdom has no PointerEvent, so an Event carries the fields the canvas reads. */
	const finger = (type: string, pointerId: number, clientX: number, clientY = 100): void => {
		const event = new Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { pointerId, clientX, clientY, pointerType: "touch", isPrimary: pointerId === 1 });
		dispatchPointer(canvas.application.canvas, event);
	};
	const land = () => {
		finger("pointerdown", 1, 100);
		finger("pointerdown", 2, 200);
	};
	/** Twice as far apart as they landed */
	const spread = () => finger("pointermove", 2, 300);
	const lift = (type = "pointerup") => [1, 2].forEach(id => finger(type, id, 100));
	const target = () => ({ move: jest.fn(), end: jest.fn(), cancel: jest.fn() });
	const calls = ({ move, end, cancel }: ReturnType<typeof target>) => [move, end, cancel].map(({ mock }) => mock.calls.length);
	/** A first finger on the selected clip, where our handles take a pinch and start a drag */
	const pressSelected = () => {
		// Measuring the dimension label needs a DOM canvas; its size doesn't matter here
		jest.spyOn(pixi.CanvasTextMetrics, "measureText").mockReturnValue({ width: 60, height: 14 } as pixi.CanvasTextMetrics);
		select();
		pointer("pointerdown", 640, 360, "touch");
	};
	const entries = () => (edit as unknown as { commandHistory: unknown[] }).commandHistory.length;
	const placed = () => {
		const { width, height, offset } = edit.getEdit().timeline.tracks[0].clips[0];
		return { width, height, offset };
	};

	it("gives the plugin that takes it both fingers in client pixels, and leaves the canvas's zoom alone", () => {
		const pinch = target();
		const zoom = canvas.getZoom();
		context.unstable_onPinch(() => pinch);

		land();
		spread();
		lift();

		const landed = [
			{ x: 100, y: 100 },
			{ x: 200, y: 100 }
		];
		expect([pinch.move.mock.calls, calls(pinch), canvas.getZoom()]).toEqual([[[landed, [landed[0], { x: 300, y: 100 }]]], [1, 1, 0], zoom]);
	});

	it.each<[string, () => void]>([
		["takes nothing", () => context.unstable_onPinch(() => {})],
		[
			"throws",
			() =>
				context.unstable_onPinch(() => {
					throw new Error("boom");
				})
		],
		["has stopped", () => context.unstable_onPinch(target)()]
	])("zooms the canvas where the listener %s", (does, listen) => {
		const logged = jest.spyOn(console, "error").mockImplementation(() => {});
		const zoom = canvas.getZoom();
		listen();

		land();
		spread();

		expect(canvas.getZoom()).toBeCloseTo(zoom * 2);
		expect(logged.mock.calls).toEqual(does === "throws" ? [["[acme-input]", new Error("boom")]] : []);
	});

	it("asks the listener added last first, and no more once one takes it", () => {
		const asked: string[] = [];
		const [first, second] = [target(), target()];
		const listen = (name: string, pinch?: ReturnType<typeof target>) =>
			install(name).unstable_onPinch(() => {
				asked.push(name);
				return pinch;
			});
		listen("acme-first", first);
		listen("acme-second", second);
		listen("acme-last");

		land();
		spread();
		lift();

		expect([asked, calls(first), calls(second)]).toEqual([
			["acme-last", "acme-second"],
			[0, 0, 0],
			[1, 1, 0]
		]);
	});

	it.each([
		["by one asked before it isn't asked", "acme-after", 0, [0, 0, 0]],
		["as it answers doesn't keep it", "acme-pinch", 1, [0, 0, 1]]
	])("a plugin removed %s, and the canvas zooms", (_, remover, asked, expected) => {
		const pinch = target();
		const zoom = canvas.getZoom();
		const removes = (name: string) => {
			if (name === remover) edit.removePlugin("acme-pinch");
		};
		const answer = jest.fn(() => {
			removes("acme-pinch");
			return pinch;
		});
		install("acme-pinch").unstable_onPinch(answer);
		install("acme-after").unstable_onPinch(() => removes("acme-after"));

		land();
		spread();
		lift();

		expect([answer.mock.calls.length, calls(pinch)]).toEqual([asked, expected]);
		expect(canvas.getZoom()).toBeCloseTo(zoom * 2);
	});

	it("on the first of two canvases zooms that one, and on the second is the plugin's once the first goes", async () => {
		const first = await addCanvas();
		const pinch = target();
		const zooms = () => [first, canvas].map(shown => shown.getZoom());
		const before = zooms();
		context.unstable_onPinch(() => pinch);
		const stretch = () => {
			land();
			spread();
			lift();
		};
		on(first, stretch);
		const [zoomed, untaken] = [zooms(), calls(pinch)];
		uis[0]!.dispose();
		first.dispose();
		stretch();

		expect([zoomed[0]! / before[0]!, zoomed[1], untaken]).toEqual([expect.closeTo(2), before[1], [0, 0, 0]]);
		expect([zooms(), calls(pinch)]).toEqual([zoomed, [1, 1, 0]]);
	});

	it("on the first of two canvases is the plugin's once that one loads again", async () => {
		const first = await addCanvas();
		const pinch = target();
		await load(first);
		const [fits, zoom] = [first.getZoom(), canvas.getZoom()];
		context.unstable_onPinch(() => pinch);
		const stretch = () => {
			land();
			spread();
			lift();
		};
		on(first, stretch);
		const taken = calls(pinch);
		stretch();

		expect([taken, first.getZoom(), calls(pinch), canvas.getZoom() / zoom]).toEqual([[1, 1, 0], fits, [1, 1, 0], expect.closeTo(2)]);
	});

	it("on the first of two canvases leaves the clip last touched on the second as it is", async () => {
		const first = await addCanvas();
		pressSelected();
		pointer("pointerup", 640, 360, "touch");
		const before = placed();
		const zoom = first.getZoom();
		on(first, () => {
			land();
			spread();
			lift();
		});

		expect([placed(), first.getZoom() / zoom]).toEqual([before, expect.closeTo(2)]);
	});

	/** Takes each pinch, writing `change` to the clip as it does */
	const writes = (name: string, change: { width: number; height: number; offset?: { x: number; y: number } }) => {
		const given = install(name);
		given.unstable_onPinch(() => {
			const transaction = given.unstable_beginTransaction();
			transaction.update(clipId, change);
			return { move: () => {}, end: () => transaction.commit(), cancel: () => transaction.cancel() };
		});
	};

	describe.each<[string, () => void]>([
		["nothing", () => {}],
		["our handles", pressSelected],
		["another plugin that writes too", () => writes("acme-under", { width: 200, height: 100 })],
		[
			"a drag of the clip",
			() => {
				pressSelected();
				pointer("pointermove", 760, 360, "touch");
				expect(placed().offset).toBeDefined();
			}
		]
	])("taken over %s, by a plugin that sizes and moves the clip as it takes it", (_, under) => {
		const written = { width: 640, height: 320, offset: { x: 0.1, y: 0 } };

		it.each([
			["leaves nothing when cancelled", "pointercancel", {}, 0],
			["keeps what it wrote as one history entry", "pointerup", written, 1]
		])("%s", (__, type, change, added) => {
			const [before, history] = [placed(), entries()];
			under();
			writes("acme-over", written);

			land();
			spread();
			pointer("pointermove", 800, 360, "touch");
			lift(type);
			pointer("pointerup", 800, 360, "touch");

			expect([placed(), entries() - history]).toEqual([{ ...before, ...change }, added]);
		});
	});

	it.each([
		["after ours takes it from them", "after", [1, 1, 0]],
		["before ours leaves it to them", "before", [0, 0, 0]]
	])("on the selected clip: a plugin installed %s", async (_, order, expected) => {
		edit.dispose();
		const pinch = target();
		const early: StudioPlugin = {
			name: "acme-early",
			setup: given => {
				given.unstable_onPinch(() => pinch);
			}
		};
		await mount(made => {
			const ours = selectionHandles();
			(order === "after" ? [ours, early] : [early, ours]).forEach(plugin => made.use(plugin));
		});

		pressSelected();
		land();
		spread();
		lift();

		expect(calls(pinch)).toEqual(expected);
	});

	it("is cancelled as the canvas goes, and not again with its plugin", () => {
		const pinch = target();
		install("acme-pinch").unstable_onPinch(() => pinch);

		land();
		spread();
		canvas.dispose();
		const gone = calls(pinch);
		edit.removePlugin("acme-pinch");

		expect([gone, calls(pinch)]).toEqual([
			[1, 0, 1],
			[1, 0, 1]
		]);
	});

	it("of our handles keeps its size as the canvas goes, as one history entry", () => {
		const history = entries();
		pressSelected();
		land();
		finger("pointermove", 2, 150);
		const sized = placed();

		canvas.dispose();

		expect(sized.width).toBeCloseTo(640);
		expect([placed(), entries() - history]).toEqual([sized, 1]);
	});

	it("is cancelled once with its plugin, and leaves the canvas's zoom alone until the next one", () => {
		const pinch = target();
		const zoom = canvas.getZoom();
		install("acme-pinch").unstable_onPinch(() => pinch);

		land();
		spread();
		edit.removePlugin("acme-pinch");
		finger("pointermove", 2, 400);
		const after = canvas.getZoom();
		lift();
		land();
		spread();

		expect([calls(pinch), after]).toEqual([[1, 0, 1], zoom]);
		expect(canvas.getZoom()).toBeCloseTo(zoom * 2);
	});

	it("is cancelled once when the browser takes a finger, with its plugin removed after", () => {
		const pinch = target();
		install("acme-pinch").unstable_onPinch(() => pinch);

		land();
		lift("pointercancel");
		edit.removePlugin("acme-pinch");

		expect(calls(pinch)).toEqual([0, 0, 1]);
	});
});

describe("a drag of the selected clip", () => {
	/** Where a drag 120 px right leaves the clip, with `during` halfway */
	const drag = (during: () => void) => {
		select();
		pointer("pointerdown", 640, 360, "mouse");
		pointer("pointermove", 700, 360, "mouse");
		during();
		pointer("pointermove", 760, 360, "mouse");
		pointer("pointerup", 760, 360, "mouse");
		return edit.getClip(0, 0)?.offset;
	};

	it.each<[string, () => void]>([
		["a claim narrows the stage", () => context.unstable_claimRoom("left", 200)],
		[
			"the host resizes the canvas",
			() => {
				root = { width: 900, height: 820 };
				canvas.resize();
			}
		]
	])("is put back when %s", (_, refit) => {
		expect(drag(refit)).toBeUndefined();
	});

	it.each<[string, () => void]>([
		["the canvas zooms", () => canvas.setZoom(canvas.getZoom() * 0.9)],
		["resize() finds the size it had", () => canvas.resize()]
	])("goes on while %s", (_, change) => {
		expect(drag(change)?.x).toBeCloseTo(120 / 1280);
	});
});
