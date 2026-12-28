/**
 * @jest-environment jsdom
 */
import "./helpers/text-encoding";
import { PlayerType } from "@canvas/players/player";
import { AddClipCommand } from "@core/commands/add-clip-command";
import { AddTrackCommand } from "@core/commands/add-track-command";
import { MoveClipCommand } from "@core/commands/move-clip-command";
import { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import type { Clip, Track } from "@schemas";
import { Timeline } from "@timeline/timeline";

// earcut is ESM-only, which jest cannot require. Nothing drawn here needs triangulating.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(async () => {
			const { Texture, ImageSource } = jest.requireActual("pixi.js");
			return new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) });
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: new (jest.requireActual("@core/events/asset-load-tracker").AssetLoadTracker)()
	}))
}));

jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => ({
		initialize: jest.fn(),
		update: jest.fn(),
		dispose: jest.fn(),
		cleanupForPlayer: jest.fn(),
		getActiveMaskCount: jest.fn().mockReturnValue(0)
	}))
}));

const PPS = 50;
const PADDING = 16;
const VIEW = { width: 400, height: 144 };
const IMAGE_ROW = 72;

const url = (name: string) => `https://example.com/${name}.jpg`;
const image = (name: string, start: number, length: number) => ({ asset: { type: "image", src: url(name) }, start, length }) as Clip;
const matte = (name: string, start: number, length: number) => ({ asset: { type: "luma", src: url(name) }, start, length }) as Clip;
const auto = (name: string, length: number) => ({ asset: { type: "image", src: url(name) }, start: "auto", length }) as Clip;

describe("revealing what an undo or redo changed", () => {
	let coarse: boolean;
	let tierListeners: Set<() => void>;
	let mounted: { edit: Edit; timeline: Timeline; container: HTMLElement }[];

	beforeEach(() => {
		coarse = true;
		tierListeners = new Set();
		mounted = [];
		window.matchMedia = jest.fn(
			(media: string) =>
				({
					media,
					get matches() {
						return media === "(pointer: coarse)" && coarse;
					},
					addEventListener: (_: string, listener: () => void) => tierListeners.add(listener),
					removeEventListener: (_: string, listener: () => void) => tierListeners.delete(listener)
				}) as unknown as MediaQueryList
		);
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 800 });
	});

	afterEach(() => {
		mounted.forEach(({ edit, timeline, container }) => {
			if (timeline.element.isConnected) timeline.dispose();
			container.remove();
			edit.dispose();
		});
		jest.restoreAllMocks();
	});

	/** A real edit under a real timeline whose tracks show a 400 x 144 window */
	async function mount(tracks: Clip[][], tier: "touch-wide" | "desktop" = "touch-wide") {
		coarse = tier !== "desktop";
		const edit = new Edit({
			timeline: { tracks: tracks.map(clips => ({ clips })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 30 }
		});
		await edit.load();
		const container = document.createElement("div");
		container.getBoundingClientRect = () => ({ width: 1100, height: 300 }) as DOMRect;
		document.body.append(container);
		const timeline = new Timeline(edit, container, { actionBar: "never" });
		await timeline.load();
		mounted.push({ edit, timeline, container });

		const view = container.querySelector<HTMLElement>(".ss-timeline-tracks")!;
		Object.defineProperties(view, { clientWidth: { value: VIEW.width }, clientHeight: { value: VIEW.height } });
		const find = (name: string) => {
			const found = edit
				.getDocument()!
				.getTracks()
				.flatMap((track, trackIndex) => track.clips.map((clip, clipIndex) => ({ clip, trackIndex, clipIndex })))
				.find(({ clip }) => (clip.asset as { src?: string }).src === url(name))!;
			return { trackIndex: found.trackIndex, clipIndex: found.clipIndex };
		};
		/** Selects `name` and puts the window at the top left, so a reveal has to bring something in */
		const park = (name: string) => {
			const { trackIndex, clipIndex } = find(name);
			edit.selectClip(trackIndex, clipIndex);
			view.scrollLeft = 0;
			view.scrollTop = 0;
		};
		const selected = () => edit.getSelectedClipInfo();
		const setTier = (next: "touch-wide" | "desktop") => {
			coarse = next !== "desktop";
			tierListeners.forEach(listener => listener());
		};
		return { edit, timeline, container, view, find, park, selected, setTier };
	}

	/** Whether the selected clip lies inside the window, with the timeline's own padding either side */
	const selectedInView = ({ edit, view }: Awaited<ReturnType<typeof mount>>) => {
		const { player, trackIndex } = edit.getSelectedClipInfo()!;
		const left = player.getStart() * PPS;
		const right = left + player.getLength() * PPS + 2 * PADDING;
		const top = trackIndex * IMAGE_ROW;
		return {
			x: view.scrollLeft <= left && right <= view.scrollLeft + VIEW.width,
			y: view.scrollTop <= top && top + IMAGE_ROW <= view.scrollTop + VIEW.height
		};
	};

	/** Nudges a clip far along the track, then selects one at the start with the window at the top left */
	const nudgeFar = async (tier?: "touch-wide" | "desktop") => {
		const ctx = await mount([[image("d", 0, 2), image("a", 40, 2)]], tier);
		const a = ctx.find("a");
		ctx.edit.selectClip(a.trackIndex, a.clipIndex);
		await ctx.edit.moveClipWithMatte(a.trackIndex, a.clipIndex, { kind: "nudge", direction: 1 });
		ctx.park("d");
		return { ...ctx, a };
	};

	it("undoing a move selects the moved clip and scrolls it into view, without moving the playhead", async () => {
		const ctx = await nudgeFar();
		const { edit, a, selected } = ctx;
		const seek = jest.spyOn(edit, "seek");
		const time = edit.playbackTime;

		await edit.undo();

		expect(selected()).toMatchObject(a);
		expect(selectedInView(ctx)).toEqual({ x: true, y: true });
		expect(seek).not.toHaveBeenCalled();
		expect(edit.playbackTime).toBe(time);
	});

	it("undoing a move on a track of auto starts reveals the clip that moved, not its neighbour", async () => {
		const ctx = await mount([[auto("a", 6), auto("b", 6), auto("c", 6)]]);
		const { edit, find, park, selected } = ctx;
		await edit.executeEditCommand(new MoveClipCommand(0, find("b").clipIndex, 0, sec(30)));
		park("a");

		await edit.undo();

		expect((edit.getClip(selected()!.trackIndex, selected()!.clipIndex)!.asset as { src: string }).src).toBe(url("b"));
		expect(selectedInView(ctx)).toEqual({ x: true, y: true });
	});

	describe("with a matte", () => {
		const layout = () => [[image("d", 0, 2), image("c", 40, 6), matte("m", 40, 6)]];
		const operations: [string, (ctx: Awaited<ReturnType<typeof mount>>) => Promise<unknown>][] = [
			["a split", ({ edit }) => edit.splitClip(0, 1, 43)],
			["a trim of the end", ({ edit }) => edit.trimClipToPlayhead(0, 1, "end", 43)],
			["a trim of the start", ({ edit }) => edit.trimClipToPlayhead(0, 1, "start", 43)],
			["a nudge", ({ edit }) => edit.moveClipWithMatte(0, 1, { kind: "nudge", direction: 1 })]
		];

		it.each(operations)("reveals the clip, not its matte, when %s is undone and redone", async (_, operate) => {
			const ctx = await mount(layout());
			const { edit, park, selected } = ctx;
			edit.selectClip(0, 1);
			await operate(ctx);

			const expectClipRevealed = () => {
				expect(selected()!.player.playerType).not.toBe(PlayerType.Luma);
				expect((edit.getClip(selected()!.trackIndex, selected()!.clipIndex)!.asset as { src: string }).src).toBe(url("c"));
				expect(selectedInView(ctx)).toEqual({ x: true, y: true });
			};

			park("d");
			await edit.undo();
			expectClipRevealed();

			park("d");
			await edit.redo();
			expectClipRevealed();
		});

		it.each(["loaded", "added"])("reveals the clip, not a matte over part of it that was %s, when a trim is undone", async how => {
			const m = matte("m", 45, 1);
			const { edit, find, park, selected } = await mount([[image("d", 0, 2), image("c", 40, 6), ...(how === "loaded" ? [m] : [])]]);
			if (how === "added") await edit.addClip(0, m);
			await edit.trimClipToPlayhead(0, find("c").clipIndex, "end", 43);
			park("d");

			await edit.undo();

			expect(selected()).toMatchObject(find("c"));
		});

		it("keeps a selected matte selected through its move's undo and redo", async () => {
			const ctx = await mount([[image("a", 2, 3), matte("a-matte", 2, 3)]]);
			const { edit, selected } = ctx;
			edit.selectClip(0, 1);
			const { player } = selected()!;
			await edit.moveClipWithMatte(0, 1, { kind: "nudge", direction: 1 });

			await edit.undo();
			expect(selected()!.player.clipId).toBe(player.clipId);
			await edit.redo();
			expect(selected()!.player.clipId).toBe(player.clipId);
		});
	});

	it("does not announce a selection that already stands", async () => {
		const selections = async (tier: "touch-wide" | "desktop") => {
			const { edit } = await mount([[image("a", 2, 3)]], tier);
			edit.selectClip(0, 0);
			await edit.moveClipWithMatte(0, 0, { kind: "nudge", direction: 1 });
			const announced = jest.fn();
			edit.events.on(EditEvent.ClipSelected, announced);
			await edit.undo();
			return announced.mock.calls.length;
		};

		expect(await selections("touch-wide")).toBe(await selections("desktop"));
	});

	it("leaves a clip that is fully in view where it is", async () => {
		const { edit, view, find, park, selected } = await mount([[image("d", 0, 2), image("a", 3, 2)]]);
		const a = find("a");
		edit.selectClip(a.trackIndex, a.clipIndex);
		await edit.moveClipWithMatte(a.trackIndex, a.clipIndex, { kind: "nudge", direction: 1 });
		park("d");
		view.scrollLeft = 20;

		await edit.undo();

		expect(selected()).toMatchObject(a);
		expect([view.scrollLeft, view.scrollTop]).toEqual([20, 0]);
	});

	describe("on a lower track", () => {
		const tracks = () => [[image("d", 0, 2)], [image("t1", 0, 2)], [image("t2", 0, 2)], [image("t3", 0, 2)], [image("low", 40, 2)]];

		const nudgeLow = async () => {
			const ctx = await mount(tracks());
			const low = ctx.find("low");
			ctx.edit.selectClip(low.trackIndex, low.clipIndex);
			await ctx.edit.moveClipWithMatte(low.trackIndex, low.clipIndex, { kind: "nudge", direction: 1 });
			ctx.park("d");
			return ctx;
		};

		it("scrolls down to its track", async () => {
			const ctx = await nudgeLow();

			await ctx.edit.undo();

			expect(selectedInView(ctx)).toEqual({ x: true, y: true });
			expect(ctx.view.scrollTop).toBeGreaterThan(0);
		});

		it("keeps the vertical position when the track is already in view", async () => {
			const ctx = await nudgeLow();
			ctx.view.scrollTop = 250;

			await ctx.edit.undo();

			expect(ctx.view.scrollTop).toBe(250);
			expect(ctx.view.scrollLeft).toBeGreaterThan(0);
		});
	});

	describe("when the step deleted a clip", () => {
		it("clears a selection that was left on a clip the undo removed", async () => {
			const { edit, selected } = await mount([[image("a", 0, 2)]]);
			await edit.executeEditCommand(new AddTrackCommand(1, { clips: [image("pasted", 0, 2)] } as Track));
			edit.selectClip(1, 0);
			const cleared = jest.fn();
			edit.events.on(EditEvent.SelectionCleared, cleared);

			await edit.undo();

			expect(cleared).toHaveBeenCalledTimes(1);
			expect(selected()).toBeNull();
		});

		it("announces no clear when nothing was selected", async () => {
			const { edit } = await mount([[image("a", 0, 2)]]);
			await edit.executeEditCommand(new AddClipCommand(0, image("added", 3, 2) as never));
			edit.clearSelection();
			const cleared = jest.fn();
			edit.events.on(EditEvent.SelectionCleared, cleared);

			await edit.undo();

			expect(cleared).not.toHaveBeenCalled();
		});

		it("announces a clear once when the command clears the selection itself", async () => {
			const { edit, find } = await mount([[image("a", 0, 2), image("b", 3, 2)]]);
			const b = find("b");
			edit.selectClip(b.trackIndex, b.clipIndex);
			await edit.deleteClip(b.trackIndex, b.clipIndex);
			await edit.undo();
			const cleared = jest.fn();
			edit.events.on(EditEvent.SelectionCleared, cleared);

			await edit.redo();

			expect(cleared).toHaveBeenCalledTimes(1);
		});

		it("keeps the selection of a clip that survived", async () => {
			const { edit, find, selected } = await mount([[image("a", 0, 2), image("b", 3, 2)]]);
			await edit.executeEditCommand(new AddClipCommand(0, image("added", 6, 2) as never));
			const a = find("a");
			edit.selectClip(a.trackIndex, a.clipIndex);
			const cleared = jest.fn();
			edit.events.on(EditEvent.SelectionCleared, cleared);

			await edit.undo();

			expect(cleared).not.toHaveBeenCalled();
			expect(selected()).toMatchObject(a);
		});
	});

	it("ignores clip events that no undo or redo followed", async () => {
		const { edit, view, selected } = await nudgeFar();
		await edit.setOutputFps(24);
		const d = selected()!;

		await edit.undo();

		expect(selected()).toMatchObject({ trackIndex: d.trackIndex, clipIndex: d.clipIndex });
		expect(view.scrollLeft).toBe(0);
	});

	it("keeps a selected matte when the clip it masks is the last one a step touched", async () => {
		const { edit, selected } = await mount([[image("a", 2, 3), matte("a-matte", 2, 3)]]);
		edit.selectClip(0, 1);
		const { player } = selected()!;
		const location = (clipIndex: number) => ({ current: { trackIndex: 0, clipIndex } });

		edit.getInternalEvents().emit(EditEvent.ClipUpdated, location(1) as never);
		edit.getInternalEvents().emit(EditEvent.ClipUpdated, location(0) as never);
		edit.getInternalEvents().emit(EditEvent.EditUndo, { command: "test" });

		expect(selected()!.player.clipId).toBe(player.clipId);
	});

	it("does nothing when the clip a step touched is gone", async () => {
		const { edit, park, selected } = await mount([[image("d", 0, 2), image("a", 3, 2)]]);
		park("d");
		const select = jest.spyOn(edit, "selectClip");
		edit.getInternalEvents().emit(EditEvent.ClipUpdated, { current: { trackIndex: 0, clipIndex: 1 } } as never);
		jest.spyOn(edit, "getPlayerByClipId").mockReturnValue(null);

		edit.getInternalEvents().emit(EditEvent.EditUndo, { command: "test" });

		expect(select).not.toHaveBeenCalled();
		expect(selected()).toMatchObject({ trackIndex: 0, clipIndex: 0 });
	});

	describe("on desktop", () => {
		it("selects, clears and scrolls nothing", async () => {
			const { edit, view } = await nudgeFar("desktop");
			const select = jest.spyOn(edit, "selectClip");
			const clear = jest.spyOn(edit, "clearSelection");

			await edit.undo();
			await edit.redo();

			expect([select, clear].map(spy => spy.mock.calls.length)).toEqual([0, 0]);
			expect([view.scrollLeft, view.scrollTop]).toEqual([0, 0]);
		});

		it("reads the tier when the step finishes, not when the timeline mounted", async () => {
			const { edit, view, setTier } = await nudgeFar("desktop");
			setTier("touch-wide");

			await edit.undo();

			expect(view.scrollLeft).toBeGreaterThan(0);
		});
	});

	it("stops revealing once the timeline is disposed", async () => {
		const { edit, timeline } = await nudgeFar();
		timeline.dispose();
		const select = jest.spyOn(edit, "selectClip");

		await edit.undo();

		expect(select).not.toHaveBeenCalled();
		// Nothing else listens to these, and the emitter keeps its listeners private
		const registry = (edit.getInternalEvents() as unknown as { events: Record<string, Set<unknown> | undefined> }).events;
		expect(["clip:updated", "clip:added", "clip:restored", "clip:deleted", "edit:undo", "edit:redo"].map(name => registry[name]?.size ?? 0)).toEqual([
			0, 0, 0, 0, 0, 0
		]);
	});
});
