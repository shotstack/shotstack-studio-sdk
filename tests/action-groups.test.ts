/** @jest-environment jsdom */
import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import type { Clip, EditConfig } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = (start: number, more: object = {}) =>
	({ asset: { type: "image", src: "https://example.com/a.jpg" }, start, length: 5, ...more }) as Clip;
const config = (...clips: Clip[]): EditConfig => ({
	timeline: { tracks: [{ clips }] },
	output: { size: { width: 1920, height: 1080 }, format: "mp4" }
});

describe("a group of actions", () => {
	let edit: Edit;
	let studio: Studio;
	let first: string;
	let second: string;

	const setup = (name: string) => edit.use<Studio>({ name, setup: given => given });
	const saved = () => edit.getEdit({ includeIds: true });
	const clips = () => edit.getEdit().timeline.tracks.flatMap(track => track.clips);
	const set = (clipId: string, path: string, value: unknown) => ({ action: "clip.set", payload: { clipId, path, value } });
	const tick = (ms = 0) =>
		new Promise<void>(resolve => {
			setTimeout(resolve, ms);
		});
	/** An action of the plugin's that waits for a server, then changes the first clip */
	const asking = (): (() => void) => {
		let answer = () => {};
		const server = new Promise<void>(resolve => {
			answer = resolve;
		});
		studio.actions.add("acme.ask", {
			run: async () => {
				await server;
				await studio.edit.updateClipById(first, { scale: 0.5 });
				await studio.actions.run("clip.set", { clipId: first, path: "fit", value: "contain" });
			}
		});
		return answer;
	};

	beforeEach(async () => {
		jest.spyOn(console, "warn").mockImplementation(); // Deleting a clip that isn't there warns
		edit = new Edit(config(image(0), image(5)));
		await edit.load();
		[first, second] = [edit.getClipId(0, 0)!, edit.getClipId(0, 1)!];
		studio = setup("acme");
	});
	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("is one undo step, which a plugin hears once", async () => {
		const before = saved();
		const [changed, veto, append] = [jest.fn(), jest.fn(), jest.fn()];
		edit.events.on("edit:changed", ({ source }) => changed(source));
		studio.actions.onTransaction({ veto, append });

		const crop = { action: "clip.crop", payload: { clipId: first, crop: { left: 0.2 } } };
		const inner = [set(first, "opacity", 0.5), { action: "clip.flip", payload: { clipId: second, axis: "horizontal" } }];
		studio.actions.add("acme.both", { run: () => studio.actions.group(inner) });
		expect(await studio.actions.group([crop, { action: "acme.both" }])).toBeUndefined();

		const after = saved();
		expect(clips()).toMatchObject([{ asset: { crop: { left: 0.2 } }, opacity: 0.5 }, { transform: { flip: { horizontal: true } } }]);
		expect(changed.mock.calls).toEqual([["group"]]);
		expect([veto, append].map(hook => hook.mock.calls.length)).toEqual([1, 1]);

		await edit.undo();
		expect([saved(), edit.canUndo]).toEqual([before, false]);
		await edit.redo();
		expect(saved()).toEqual(after);
	});

	it("takes back what it had done when an action is refused or throws, and says why", async () => {
		await edit.updateClipById(first, { scale: 0.5 });
		await edit.undo();
		edit.selectClips([first]);
		const before = saved();
		studio.actions.wrap<{ clipId: string }>("clip.flip", action => ({
			...action,
			can: payload => (payload.clipId === second ? "This clip is locked" : action.can?.(payload))
		}));
		studio.actions.add("acme.fail", { run: () => Promise.reject(new Error("The server is down")) });
		studio.actions.add("acme.generate", { run: () => studio.edit.generateClip(second) });
		const gone = { action: "clip.delete", payload: { clipId: first } };
		const state = () => [saved(), studio.state.get().selection, edit.canUndo, edit.canRedo];
		const heard: unknown[] = [];
		edit.events.on("edit:changed", ({ source }) => heard.push([source, ...state()]));

		const flip = { action: "clip.flip", payload: { clipId: second, axis: "horizontal" } };
		expect(await studio.actions.group([flip])).toBe("clip.flip: This clip is locked");
		expect(heard).toEqual([]);
		expect(await studio.actions.group([gone, flip])).toBe("clip.flip: This clip is locked");
		expect(state()).toEqual([before, [first], false, true]);

		await expect(studio.actions.group([gone, { action: "acme.fail" }])).rejects.toThrow("The server is down");
		expect(state()).toEqual([before, [first], false, true]);
		await expect(studio.actions.group([gone, { action: "acme.generate" }])).rejects.toThrow("Generating can't be one of several actions");
		expect(heard).toEqual(Array(3).fill(["rollback:group", before, [first], false, true]));

		await edit.redo();
		expect(clips()[0].scale).toBe(0.5);

		// A sound that one had cut short has its fade where it was
		const volume = [
			{ from: 1, to: 1, start: 0, length: 4 },
			{ from: 1, to: 0, start: 4, length: 1 }
		];
		await edit.loadEdit(config({ asset: { type: "audio", src: "https://example.com/a.mp3", volume }, start: 0, length: 8 } as Clip));
		await studio.actions.group([set(edit.getClipId(0, 0)!, "length", 5), { action: "nope" }]);
		expect(edit.getResolvedEdit().timeline.tracks[0].clips[0].asset).toMatchObject({ volume });
	});

	it("goes on past an action with nothing to change, and says so when none had", async () => {
		const fade = (clipId: string) => set(clipId, "opacity", 0.5);
		const again = { action: "acme.again" };
		studio.actions.add("acme.same", { run: () => ({ status: "noop" }) });
		studio.actions.add("acme.again", { run: () => studio.actions.group([fade(second), { action: "acme.same" }]) });

		expect(await studio.actions.group([again, fade(first), again])).toBeUndefined();
		expect(clips()).toEqual([image(0, { opacity: 0.5 }), image(5, { opacity: 0.5 })]);

		await edit.updateClipById(first, { scale: 0.5 });
		await edit.undo();
		expect(await studio.actions.group([fade(first), again])).toBe("Nothing changed");
		expect(edit.canRedo).toBe(true);
		await edit.undo();
		expect([clips(), edit.canUndo]).toEqual([[image(0), image(5)], false]);
	});

	it("has a change from elsewhere wait, which gets a step of its own", async () => {
		const answer = asking();
		const other = setup("other");
		const group = studio.actions.group([set(first, "opacity", 0.5), { action: "acme.ask" }]);
		const elsewhere = [edit.updateClipById(second, { opacity: 0.1 }), other.edit.updateClipById(second, { scale: 2 })];
		await tick();
		expect(clips()).toEqual([image(0, { opacity: 0.5 }), image(5)]);

		answer();
		expect(await group).toBeUndefined();
		await Promise.all(elsewhere);
		expect(clips()).toEqual([image(0, { opacity: 0.5, scale: 0.5, fit: "contain" }), image(5, { opacity: 0.1, scale: 2 })]);

		await edit.undo();
		await edit.undo();
		expect(clips()).toEqual([image(0, { opacity: 0.5, scale: 0.5, fit: "contain" }), image(5)]);
		await edit.undo();
		expect([clips(), edit.canUndo]).toEqual([[image(0), image(5)], false]);
	});

	it("keeps what a wrapper runs, and what two actions of one plugin write, after they have waited", async () => {
		const other = setup("other");
		let answer = () => {};
		const server = new Promise<void>(resolve => {
			answer = resolve;
		});
		other.actions.add("other.fade", {
			run: async (clipId: string) => {
				await (clipId === first ? tick() : server);
				await other.edit.updateClipById(clipId, { opacity: 0.5 });
			}
		});
		studio.actions.add("acme.fadeBoth", { run: () => Promise.all([first, second].map(id => studio.actions.run("other.fade", id))) });
		other.actions.wrap("clip.flip", action => ({ ...action, run: payload => tick().then(() => action.run(payload)) }));

		const flip = { action: "clip.flip", payload: { clipId: first, axis: "horizontal" } };
		const group = studio.actions.group([flip, { action: "acme.fadeBoth" }]);
		setTimeout(answer, 50);
		expect(await group).toBeUndefined();
		expect(clips()).toMatchObject([{ opacity: 0.5, transform: { flip: { horizontal: true } } }, { opacity: 0.5 }]);
		await edit.undo();
		expect([clips(), edit.canUndo]).toEqual([[image(0), image(5)], false]);
	});

	it("is taken back when an action takes too long", async () => {
		const trim = { action: "clip.trim", payload: { clipId: first, edge: "start", time: 1 } };
		const steps = [set(first, "opacity", 0.5), trim, { action: "acme.ask" }];
		const before = saved();
		const answer = asking();
		jest.useFakeTimers();
		try {
			const late = studio.actions.group([...steps, { action: "playback.play" }]);
			await jest.advanceTimersByTimeAsync(34_000);
			// What a person selects meanwhile stays selected, though a trim selects its clip again as it's undone
			edit.selectClips([second]);
			expect(clips()[0].opacity).toBe(0.5);
			await jest.advanceTimersByTimeAsync(2_000);
			expect(await late).toBe("acme.ask took too long, so nothing changed");
			expect([saved(), studio.state.get().selection, edit.canUndo]).toEqual([before, [second], false]);
			answer();
			await jest.advanceTimersByTimeAsync(0);
			// What the plugin writes from then on is a change of its own, and the group goes no further
			expect([clips(), edit.isPlaying]).toEqual([[image(0, { scale: 0.5, fit: "contain" }), image(5)], false]);

			studio.actions.add("acme.poll", {
				run: async () => {
					await tick(10_000);
					await studio.actions.group([set(first, "scale", 0.4)]);
					await studio.actions.run("acme.poll");
				}
			});
			// Only its first call changes anything, 10 s in
			const idle = studio.actions.group([{ action: "acme.poll" }]);
			await jest.advanceTimersByTimeAsync(44_000);
			expect(await Promise.race([idle, "Still going"])).toBe("Still going");
			await jest.advanceTimersByTimeAsync(2_000);
			expect(await Promise.race([idle, "Still going"])).toBe("acme.poll took too long, so nothing changed");

			// Each action has the whole time
			studio.actions.add("acme.wait", { run: () => tick(20_000) });
			const long = studio.actions.group([{ action: "acme.wait" }, { action: "acme.wait" }]);
			await jest.advanceTimersByTimeAsync(41_000);
			expect(await Promise.race([long, "Still going"])).toBeUndefined();
		} finally {
			jest.useRealTimers();
		}
	});

	it("gives way to a load, which finds the edit as it was before", async () => {
		const [taken, small] = ["Another edit was loaded", { width: 640, height: 360 }];
		const state = () => [saved(), edit.getOutputSize(), edit.canUndo, studio.state.get().selection];
		edit.selectClips([first]);
		const before = state();
		studio.actions.add("acme.size", { run: () => studio.edit.setOutputSize(400, 300) });
		studio.actions.add("acme.never", { run: () => new Promise(() => {}) });
		const steps = [{ action: "acme.size" }, { action: "clip.delete", payload: { clipId: first } }];

		const failing = (meanwhile = () => {}) => {
			const start = jest.spyOn(edit as unknown as { initializeFromDocument: () => Promise<void> }, "initializeFromDocument");
			start.mockImplementationOnce(async () => {
				meanwhile();
				await tick();
				throw new Error("No fonts");
			});
			return expect(edit.loadEdit(config(image(0), image(5), image(10)))).rejects.toThrow("No fonts");
		};

		// The second has its turn as the first gives way
		const groups = [studio, setup("other")].map(({ actions }) => actions.group([...steps, { action: "acme.never" }]));
		await tick();
		await failing();
		expect([await Promise.all(groups), state()]).toEqual([[taken, taken], before]);

		let during: Promise<string | undefined> | undefined;
		await failing(() => {
			during = studio.actions.group([{ action: "acme.size" }, { action: "acme.never" }]);
		});
		// Any change under a load that fails loses the selection
		expect([await during, state().slice(0, 3)]).toEqual([taken, before.slice(0, 3)]);

		let loading: Promise<void> | undefined;
		studio.actions.add("acme.load", {
			run: () => {
				loading = edit.loadEdit({ ...config(image(0, { opacity: 0.2 }), image(5)), output: { size: small, format: "mp4" } });
				return loading;
			}
		});
		expect(await studio.actions.group([...steps, { action: "acme.load" }])).toBe(taken);
		await loading;
		expect([clips(), edit.getOutputSize()]).toEqual([[image(0, { opacity: 0.2 }), image(5)], small]);

		const changed = jest.fn();
		edit.events.on("edit:changed", ({ source }) => changed(source));
		loading = edit.load();
		studio.actions.group([{ action: "acme.never" }]);
		await loading;
		expect(changed.mock.calls).toEqual([["load"]]);
	});

	it("is taken back whole before a load begins or the edit closes, though an undo waits for a file", async () => {
		studio.actions.add("acme.never", { run: () => new Promise(() => {}) });
		/** Gives the call that lets the undo of the first action go on */
		const begin = async (last: string) => {
			await edit.loadEdit(config(image(0), image(5, { length: "auto" })));
			let read = () => {};
			const file = new Promise<void>(resolve => {
				read = resolve;
			});
			const lengths = jest.spyOn(edit as unknown as { resolveClipAutoLength: () => Promise<void> }, "resolveClipAutoLength");
			lengths.mockResolvedValueOnce().mockReturnValueOnce(file);
			const group = studio.actions.group([set(edit.getClipId(0, 1)!, "asset.src", "https://example.com/b.jpg"), { action: last }]);
			await tick();
			return { group, read };
		};

		const { read } = await begin("acme.never");
		const earlier = edit.loadEdit(config(image(0)));
		await tick();
		const later = edit.loadEdit(config(image(0), image(5)));
		await tick();
		let last: Promise<void> | undefined;
		edit.events.on("edit:changed", ({ source }) => {
			if (source === "rollback:group") last ??= edit.loadEdit(config(image(0), image(5), image(10)));
		});
		read();
		await Promise.all([earlier, later]);
		await last;
		expect(clips()).toEqual([image(0), image(5), image(10)]);

		const closing = await begin("nope");
		const changed = jest.fn();
		edit.events.on("edit:changed", changed);
		edit.dispose();
		closing.read();
		await closing.group;
		expect(changed).not.toHaveBeenCalled();
	});

	it("adds a clip and changes it by the id it chose", async () => {
		const steps = [
			{ action: "clip.add", payload: { clip: image(10), clipId: "film" } },
			{ action: "clip.crop", payload: { clipId: "film", crop: { left: 0.2 } } },
			{ action: "clip.duplicate", payload: { clipId: "film", newId: "film_copy-2" } },
			set("film_copy-2", "opacity", 0.5)
		];
		expect(await studio.actions.group(steps)).toBeUndefined();
		const after = saved();
		expect(edit.getClipById("film")).toMatchObject({ start: 10, asset: { crop: { left: 0.2 } } });
		expect(edit.getClipById("film_copy-2")).toMatchObject({ start: 15, asset: { crop: { left: 0.2 } }, opacity: 0.5 });

		await edit.undo();
		expect(clips()).toEqual([image(0), image(5)]);
		await edit.redo();
		expect(saved()).toEqual(after);
	});

	it("refuses an id that a clip has, or gets first", async () => {
		const taken = `Another clip has the id ${first}`;
		expect(studio.actions.can("clip.add", { clip: image(10), clipId: first })).toBe(taken);
		expect(studio.actions.can("clip.duplicate", { clipId: second, newId: first })).toBe(taken);
		["my clip", "", 5, null].forEach(clipId =>
			expect([clipId, studio.actions.can("clip.add", { clip: image(10), clipId })]).toEqual([clipId, "A clip's id takes letters, digits, - and _"])
		);

		// Both pass `can`. The third would overlap, so it gets a track of its own.
		const added = [10, 20, 0].map(start => studio.actions.run("clip.add", { clip: image(start), clipId: "film" }));
		const copied = studio.actions.run("clip.duplicate", { clipId: second, newId: "film" });
		expect((await Promise.all([...added, copied])).filter(Boolean)).toEqual(Array(3).fill("Another clip has the id film"));
		expect(clips()).toHaveLength(3);
	});
});
