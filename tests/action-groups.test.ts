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
	const tick = () =>
		new Promise(resolve => {
			setTimeout(resolve);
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
		const gone = { action: "clip.delete", payload: { clipId: first } };
		const state = () => [saved(), studio.state.get().selection, edit.canUndo, edit.canRedo];

		const flip = { action: "clip.flip", payload: { clipId: second, axis: "horizontal" } };
		expect(await studio.actions.group([gone, flip])).toBe("clip.flip: This clip is locked");
		expect(state()).toEqual([before, [first], false, true]);

		await expect(studio.actions.group([gone, { action: "acme.fail" }])).rejects.toThrow("The server is down");
		expect(state()).toEqual([before, [first], false, true]);

		await edit.redo();
		expect(clips()[0].scale).toBe(0.5);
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

	it("is taken back when an action takes too long, or another edit is loaded", async () => {
		const steps = [set(first, "opacity", 0.5), { action: "acme.ask" }];
		const before = saved();
		const answer = asking();
		jest.useFakeTimers();
		try {
			const late = studio.actions.group([...steps, set(second, "opacity", 0.5)]);
			await jest.advanceTimersByTimeAsync(34_000);
			// What a person selects meanwhile stays selected
			edit.selectClips([second]);
			expect(clips()[0].opacity).toBe(0.5);
			await jest.advanceTimersByTimeAsync(2_000);
			expect(await late).toBe("acme.ask took too long, so nothing changed");
			expect([saved(), studio.state.get().selection, edit.canUndo]).toEqual([before, [second], false]);
			answer();
			await jest.advanceTimersByTimeAsync(0);
			// What the plugin writes from then on is a change of its own, and the group goes no further
			expect(clips()).toEqual([image(0, { scale: 0.5, fit: "contain" }), image(5)]);
		} finally {
			jest.useRealTimers();
		}

		studio.actions.add("acme.never", { run: () => new Promise(() => {}) });
		const group = studio.actions.group([set(first, "opacity", 0.5), { action: "acme.never" }]);
		await tick();
		await edit.loadEdit(config(image(0), image(5), image(10)));
		expect(await group).toBe("Another edit was loaded");
		expect([clips(), edit.canUndo]).toEqual([[image(0), image(5), image(10)], false]);
	});
});
