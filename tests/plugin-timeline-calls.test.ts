/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { PluginContext, StudioPlugin } from "@core/plugins";
import { AssetLoader } from "@loaders/asset-loader";
import type { Clip } from "@schemas";
import { Timeline } from "@timeline/timeline";
import { ImageSource, Texture } from "pixi.js";

import stubMatchMedia from "./helpers/match-media";

type Tier = "compact" | "desktop";

let tier: Tier;
let edit: Edit;
let timeline: Timeline;
let context: PluginContext;
let made: { dispose(): void }[];
/** What the browser finds at any point, the topmost first */
let under: Element[];

beforeEach(() => {
	made = [];
	stubMatchMedia(media => media === "(pointer: coarse)" && tier !== "desktop");
	document.elementsFromPoint = () => under;
	// So the edit needs no network
	jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
	jest.spyOn(AssetLoader.prototype, "load").mockImplementation(async () => {
		const resource = document.createElement("canvas");
		return new Texture({ source: new ImageSource({ resource }) });
	});
});

afterEach(() => {
	made.reverse().forEach(part => part.dispose());
	document.body.replaceChildren();
	jest.restoreAllMocks();
});

const image = (start: number): Clip => ({ asset: { type: "image", src: "https://example.com/mask.png" }, start, length: 2 });
const speech = (start: number): Clip => ({ asset: { type: "text-to-speech", text: "Hello", voice: "Matthew" }, start, length: 2 });

async function newEdit(tracks: Clip[][]): Promise<Edit> {
	const next = new Edit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { format: "mp4", size: { width: 1280, height: 720 } } });
	made.push(next);
	await next.load();
	return next;
}

async function newTimeline(on = edit): Promise<Timeline> {
	const container = document.body.appendChild(document.createElement("div"));
	const [width, height] = tier === "desktop" ? [1280, 300] : [390, 105];
	container.getBoundingClientRect = () => ({ width, height }) as DOMRect;
	const next = new Timeline(on, container);
	made.push(next);
	await next.load();
	return next;
}

/** A plugin on a real edit under a real timeline, which is folded on compact */
async function mount(tracks: Clip[][], on: Tier = "desktop"): Promise<void> {
	tier = on;
	edit = await newEdit(tracks);
	edit.use({
		name: "acme-test",
		setup: given => {
			context = given;
		}
	});
	timeline = await newTimeline();
}

const id = (track: number, clip: number, on = edit) => on.getClipId(track, clip)!;
const block = (clipId: string, on = timeline) => on.element.querySelector<HTMLElement>(`[data-clip-id="${clipId}"]`)!;
const part = (selector: string, on = timeline) => on.element.querySelector<HTMLElement>(selector)!;
const ownTimeline = (): StudioPlugin => ({
	name: "acme-timeline",
	setup: ({ unstable_areas: areas }) => areas.replace("timeline", "timeline", { mount: () => undefined, dispose: () => undefined })
});
/** A command runs through the queue */
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve);
	});
function pointer(target: EventTarget, type: string, x = 0, y = 0): void {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === "pointerup" ? 0 : 1 });
	Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
	target.dispatchEvent(event);
}
const click = (target: EventTarget): void => {
	pointer(target, "pointerdown");
	pointer(target, "pointerup");
	target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

describe("unstable_timelineClipAt", () => {
	const at = (...found: Element[]) => {
		under = found;
		return context.unstable_timelineClipAt(40, 20);
	};
	/** A plugin's button in a layer over each clip, or over each track */
	const layers: StudioPlugin = {
		name: "acme-layers",
		setup: ({ unstable_registerClipDecoration: onClips, unstable_registerTrackDecoration: onTracks }) => {
			const render = (_: unknown, layer: HTMLElement) => layer.replaceChildren(document.createElement("button"));
			onClips({ render });
			onTracks({ render });
		}
	};

	it("finds the clip block under a point", async () => {
		await mount([[image(0), image(2)], [image(0)]]);
		edit.use(layers);
		const second = await newTimeline();
		const [first, , below] = [id(0, 0), id(0, 1), id(1, 0)];

		expect([
			at(block(first)),
			at(block(below).querySelector(".ss-clip-label")!),
			at(block(first).querySelector(".ss-clip-decoration button")!),
			at(block(below, second))
		]).toEqual([first, below, first, below]);
	});

	it("gives the clip under one being dragged, though a button on that one still takes hits", async () => {
		await mount([[image(0), image(2)]]);
		edit.use(layers);
		const [dragged, below] = [block(id(0, 0)), block(id(0, 1))];
		// Drawn again as the clip changes
		const button = () => dragged.querySelector(".ss-clip-decoration button")!;
		pointer(dragged, "pointerdown", 40, 10);
		pointer(document, "pointermove", 400, 10);
		const during = [at(button(), below), at(button())];
		pointer(document, "pointercancel");

		expect([during, at(button(), below)]).toEqual([[id(0, 1), null], id(0, 0)]);
	});

	it("gives null where something covers the clip, or no clip of the edit's sits", async () => {
		await mount([[image(0)]]);
		edit.use(layers);
		const cover = document.body.appendChild(document.createElement("div"));
		const other = await newEdit([[image(0)]]);
		const theirs = await newTimeline(other);
		const gone = block(id(0, 0));
		const seen = [cover, part(".ss-track"), part(".ss-track-decoration button"), part(".ss-timeline-ruler"), block(id(0, 0, other), theirs)].map(
			found => at(found, gone)
		);
		seen.push(at());
		edit.use(ownTimeline());
		seen.push(at(gone));

		expect(seen).toEqual([null, null, null, null, null, null, null]);
	});
});

describe("timeline.pickMask", () => {
	const maskPick = () => context.unstable_state.get().maskPick;
	const can = (clipId: string | null) => context.unstable_actions.can("timeline.pickMask", { clipId });
	/** Why it refused, if it did */
	const pick = (clipId: string | null): string | void => {
		const refused = can(clipId);
		if (refused === undefined) context.unstable_actions.run("timeline.pickMask", { clipId });
		return refused;
	};
	/** `maskPick` each time it changes */
	const listen = (): (string | null)[] => {
		const seen: (string | null)[] = [];
		let last = maskPick();
		context.unstable_state.on(state => {
			if (state.maskPick === last) return;
			last = state.maskPick;
			seen.push(last);
		});
		return seen;
	};
	const highlighted = (on = timeline) => [...on.element.querySelectorAll<HTMLElement>(".ss-clip-luma-target")].map(el => el.dataset["clipId"]);
	const assets = () => edit.getEdit().timeline.tracks.map(({ clips }) => clips.map(({ asset }) => asset?.type));

	it("timeline.pickMask starts a mask pick for the clip", async () => {
		await mount([[image(0), speech(2)], [image(0)]]);
		const [mask, target] = [id(0, 0), id(1, 0)];
		const seen = listen();
		const refused = pick(mask);
		const started = [maskPick(), highlighted(), edit.editorState.get().selection];
		click(block(target));
		await settle();

		expect([refused, started, seen, assets()]).toEqual([undefined, [mask, [target], []], [mask, null], [["text-to-speech"], ["image", "luma"]]]);
	});

	it("says why it can't, and starts nothing", async () => {
		await mount([[image(0), speech(2)]]);
		const mask = id(0, 0);
		const reasons = [can(id(0, 1)), can("gone"), can(mask)];
		edit.use(ownTimeline());
		reasons.push(can(mask));
		timeline.dispose();
		reasons.push(can(mask));

		expect([reasons, can(null), maskPick()]).toEqual([
			[
				"Only an image or video can be a mask",
				"No clip with id gone",
				"No clip here can take a mask",
				"A plugin's timeline is shown",
				"No timeline is loaded"
			],
			undefined,
			null
		]);
	});

	it.each<[string, () => unknown]>([
		["a null clip", () => pick(null)],
		["Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
		["a click on empty track", () => click(part(".ss-track"))],
		["a click outside the timeline", () => click(document.body)],
		["a selection", () => edit.selectClip(0, 1)],
		["an edit", () => edit.updateClip(0, 1, { opacity: 0.5 })],
		["an edit loaded", () => edit.loadEdit({ ...edit.getEdit(), timeline: { tracks: [{ clips: [image(0)] }] } })],
		["a plugin's timeline", () => edit.use(ownTimeline())],
		["another timeline", () => newTimeline()],
		["the timeline going", () => timeline.dispose()]
	])("ends once, with no clip masked, on %s", async (_, end) => {
		await mount([[image(0), image(2)]]);
		const mask = id(0, 0);
		const seen = listen();
		pick(mask);
		await end();

		expect([seen, highlighted(), assets().flat().includes("luma")]).toEqual([[mask, null], [], false]);
	});

	it("puts a clip back that is being dragged as a pick starts", async () => {
		await mount([[image(0), image(2)]]);
		const before = edit.getEdit();
		const dragged = block(id(0, 0));
		pointer(dragged, "pointerdown", 40, 10);
		pointer(document, "pointermove", 400, 10);
		const ghosts = () => timeline.element.querySelectorAll(".ss-drag-ghost").length;
		const dragging = ghosts();
		pick(id(0, 1));
		pointer(part(".ss-timeline-tracks"), "pointerup", 400, 10);
		await settle();

		expect([dragging, ghosts(), dragged.style.position, edit.getEdit()]).toEqual([1, 0, "", before]);
	});

	it.each<[string, (start: () => void) => void, () => unknown]>([
		["clip:selected", start => context.on("clip:selected", start), () => edit.selectClip(0, 1)],
		["edit:changed", start => context.on("edit:changed", start), () => edit.updateClip(0, 1, { opacity: 0.5 })],
		["a selection in the state", start => context.unstable_state.on(({ selection }) => selection.length > 0 && start()), () => edit.selectClip(0, 1)]
	])("started from %s it ends with that event, and from a timeout there it goes on", async (_, on, happen) => {
		await mount([[image(0), image(2)]]);
		const mask = id(0, 0);
		const seen = listen();
		let begun = 0;
		on(() => {
			begun += 1;
			if (begun > 1) return;
			pick(mask);
			setTimeout(() => pick(mask));
		});
		await happen();
		const after = [...seen];
		await settle();

		expect([after, seen, maskPick()]).toEqual([[mask, null], [mask, null, mask], mask]);
	});

	it("runs on the timeline loaded last, one pick at a time", async () => {
		await mount([[image(0), image(2)]]);
		const second = await newTimeline();
		const seen = listen();
		pick(id(0, 0));
		const first = [highlighted(), highlighted(second)];
		pick(id(0, 1));

		expect([first, highlighted(second), seen]).toEqual([[[], [id(0, 1)]], [id(0, 0)], [id(0, 0), null, id(0, 1)]]);
	});

	describe("and the action bar", () => {
		const FOLDED: Tier = "compact";
		const bar = () => part(".ss-action-bar");
		const button = (name: string) => bar().querySelector<HTMLElement>(`[data-action="${name}"]`)!;
		const prompt = () => bar().querySelector(".ss-action-prompt")!.textContent;
		const focused = () => (document.activeElement as HTMLElement | null)?.dataset["action"];

		it("a bar in place of ours hears a pick start and end, and its own Tracks and Cancel work through it", async () => {
			await mount([[image(0), image(2)]], FOLDED);
			const heard: unknown[] = [];
			const row = document.createElement("div");
			const [tracks, cancel] = ["tracks", "cancel"].map(() => row.appendChild(document.createElement("button")));
			edit.use({
				name: "acme-kit",
				setup: ({ unstable_replace: replace }) =>
					replace("action-bar", {
						name: "acme-bar",
						setup: ({ unstable_actions: actions, unstable_areas: areas, unstable_state: state }) => {
							tracks.addEventListener("click", () => actions.run("timeline.tracks", undefined));
							cancel.addEventListener("click", () => pick(null));
							state.on(({ maskPick: picking, tracksOpen }) => heard.push([picking, tracksOpen]));
							areas.add("timeline.bottom", { id: "row", mount: container => container.append(row), dispose: () => row.remove() });
						}
					})
			});
			const mask = id(0, 0);
			heard.length = 0;
			pick(mask);
			click(tracks);
			click(cancel);

			expect(heard).toEqual([
				[mask, false],
				[mask, true],
				[null, true]
			]);
		});

		it("ours shows a pick a plugin starts, and takes focus only from its own buttons", async () => {
			await mount([[image(0), image(2)]], FOLDED);
			const elsewhere = document.body.appendChild(document.createElement("button"));
			elsewhere.dataset["action"] = "acme";
			elsewhere.focus();
			pick(id(0, 0));
			const seen = [[prompt(), button("cancel").hidden, focused()]];
			button("cancel").click();
			seen.push([prompt(), button("cancel").hidden, focused()]);
			button("undo").focus();
			pick(id(0, 0));
			seen.push([prompt(), button("cancel").hidden, focused()]);
			pick(null);
			seen.push([prompt(), button("cancel").hidden, focused()]);

			expect(seen).toEqual([
				["Choose the clip to mask", false, "acme"],
				["", true, "acme"],
				["Choose the clip to mask", false, "cancel"],
				// More is hidden with no clip selected
				["", true, "undo"]
			]);
		});

		it("a pick ends as our bar leaves, which takes its Cancel away", async () => {
			await mount([[image(0), image(2)]], FOLDED);
			const mask = id(0, 0);
			const seen = listen();
			pick(mask);
			edit.removePlugin("action-bar");

			expect(seen).toEqual([mask, null]);
		});
	});
});

describe("clip.menu", () => {
	const menu = () => document.querySelector(".ss-clip-context-menu");
	/** Whether it holds the browser's own menu back */
	const rightClick = (clipId: string, { on = timeline, pointerType = "mouse" } = {}): boolean => {
		const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 });
		Object.defineProperty(event, "pointerType", { value: pointerType });
		block(clipId, on).dispatchEvent(event);
		return event.defaultPrevented;
	};
	const pressButton = (clipId: string, on = timeline): void => {
		const trigger = block(clipId, on).querySelector<HTMLElement>(".ss-clip-menu-trigger")!;
		trigger.getBoundingClientRect = () => ({ left: 90, bottom: 16 }) as DOMRect;
		trigger.click();
	};
	/** The stylesheet hides each clip's button without the mark */
	const marked = (on = timeline) => on.element.hasAttribute("data-ss-clip-menu");
	const replaceOurs = (setup: StudioPlugin["setup"]): void =>
		edit.use({ name: "acme-kit", setup: ({ unstable_replace: replace }) => replace("clip-menu", { name: "acme-menu", setup }) });

	it("a menu in place of ours gets a clip's button and a right click, from either of two timelines", async () => {
		await mount([[image(0), image(2)]]);
		const second = await newTimeline();
		const [first, last] = [id(0, 0), id(0, 1)];
		const asked: unknown[] = [];
		replaceOurs(({ unstable_actions: actions }) => actions.add("clip.menu", { run: payload => asked.push(payload) }));
		const held = [rightClick(first), rightClick(last, { on: second })];
		pressButton(first);
		pressButton(last, second);

		expect([held, marked(), marked(second), menu(), asked]).toEqual([
			[true, true],
			true,
			true,
			null,
			[
				{ clipId: first, x: 40, y: 20 },
				{ clipId: last, x: 40, y: 20 },
				{ clipId: first, x: 90, y: 16 },
				{ clipId: last, x: 90, y: 16 }
			]
		]);
	});

	it("a plugin that wraps it can refuse ours", async () => {
		await mount([[image(0)]]);
		context.unstable_actions.wrap("clip.menu", inner => ({ ...inner, can: () => "Locked" }));
		const seen = [rightClick(id(0, 0)), menu()];
		pressButton(id(0, 0));

		expect([...seen, menu()]).toEqual([true, null, null]);
	});

	it("a clip has its button once a menu is added, and until then a right click is the browser's", async () => {
		await mount([[image(0)]]);
		let add!: () => void;
		replaceOurs(({ unstable_actions: actions }) => {
			add = () => actions.add("clip.menu", { run: () => undefined });
		});
		const before = [rightClick(id(0, 0)), marked()];
		add();

		expect([before, rightClick(id(0, 0)), marked()]).toEqual([[false, false], true, true]);
	});

	it("a long press opens nothing, the browser's menu included, with ours or without, and a pen's button opens ours", async () => {
		await mount([[image(0)]]);
		const press = (pointerType: string) => [rightClick(id(0, 0), { pointerType }), menu() !== null];
		const ours = [press("touch"), press("pen")];
		edit.removePlugin("clip-menu");

		expect([ours, press("touch")]).toEqual([
			[
				[true, false],
				[true, true]
			],
			[true, false]
		]);
	});

	it("a right click between clips is the browser's", async () => {
		await mount([[image(0)]]);
		const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
		part(".ss-track").dispatchEvent(event);

		expect([event.defaultPrevented, menu()]).toEqual([false, null]);
	});

	it("opens ours for a clip a plugin names, closes it when asked again, and refuses one not in the edit", async () => {
		await mount([[image(0), image(2)]]);
		const open = [id(0, 0), id(0, 0), id(0, 0), id(0, 1)].map(clipId => {
			context.unstable_actions.run("clip.menu", { clipId, x: 5, y: 5 });
			return menu() !== null;
		});

		expect([open, context.unstable_actions.can("clip.menu", { clipId: "gone", x: 5, y: 5 })]).toEqual([
			[true, false, true, true],
			"No clip with id gone"
		]);
	});

	it("ours closes on a scroll of anything but its own list, and on the menu key pressed again on its clip", async () => {
		await mount([[image(0)]]);
		const page = document.body.appendChild(document.createElement("div"));
		const [open] = [rightClick(id(0, 0))];
		menu()?.dispatchEvent(new Event("scroll"));
		const seen = [open, menu() !== null];
		page.dispatchEvent(new Event("scroll"));
		seen.push(menu() !== null);
		// The key makes the event with no press before it
		rightClick(id(0, 0));
		seen.push(menu() !== null);
		rightClick(id(0, 0));
		seen.push(menu() !== null);

		expect(seen).toEqual([true, true, false, true, false]);
	});

	it.each(["split", "delete"])("ours stays open as its clip goes, and %s then changes nothing", async name => {
		await mount([[image(0), image(2), image(4)]]);
		edit.seek(1);
		rightClick(id(0, 0));
		await edit.deleteClip(0, 0);
		const before = edit.getEdit();
		const stayed = menu() !== null;
		menu()?.querySelector<HTMLElement>(`[data-action="${name}"]`)?.click();
		await settle();

		expect([stayed, menu(), edit.getEdit()]).toEqual([true, null, before]);
	});
});
