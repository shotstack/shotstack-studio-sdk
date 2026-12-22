/**
 * @jest-environment jsdom
 */
import { DELETE_DISABLED_REASON } from "@core/edit-actions";
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { Controls } from "@core/inputs/controls";
import type { PluginActions, StudioPlugin } from "@core/plugins";
import { TransformFields } from "@core/ui/composites/TransformFields";
import { MediaToolbar } from "@core/ui/media-toolbar";
import { SelectionHandles } from "@core/ui/selection-handles";
import { clipMenu } from "@timeline/components/clip/clip-menu-plugin";

import contextOf from "./helpers/plugin-context";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const plugin = (name: string, setup: (actions: PluginActions) => void): StudioPlugin => ({ name, setup: context => setup(context.unstable_actions) });

// A move runs through the command queue
const settle = () =>
	new Promise(resolve => {
		setTimeout(resolve, 0);
	});

function press(code: string, init: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent("keydown", { code, bubbles: true, cancelable: true, ...init });
	document.dispatchEvent(event);
	return event;
}

describe("actions", () => {
	let edit: Edit;
	let controls: Controls;
	let clipId: string;

	beforeEach(async () => {
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
		controls = new Controls(edit);
		await controls.load();
	});

	afterEach(() => {
		controls.dispose();
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("runs a plugin's action from its own key, and keeps the browser from acting on that key", () => {
		const run = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.mark", { run });
				actions.bindKey("Mod+KeyM", "acme.mark");
			})
		);

		expect(press("KeyM", { metaKey: true }).defaultPrevented).toBe(true);
		expect(press("KeyM", { ctrlKey: true }).defaultPrevented).toBe(true);
		expect(press("KeyM").defaultPrevented).toBe(false);
		expect(run).toHaveBeenCalledTimes(2);
	});

	it("lets a plugin rebind one of our keys until it is removed", () => {
		const play = jest.spyOn(edit, "play").mockImplementation(() => {});
		const run = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.mark", { run });
				actions.bindKey("Space", "acme.mark");
			})
		);

		press("Space");
		expect(run).toHaveBeenCalledTimes(1);
		expect(play).not.toHaveBeenCalled();

		edit.removePlugin("acme");
		press("Space");
		expect(run).toHaveBeenCalledTimes(1);
		expect(play).toHaveBeenCalledTimes(1);
	});

	it("runs the most specific chord held, and ignores modifiers a chord doesn't name", () => {
		const plain = jest.fn();
		const shifted = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.plain", { run: plain });
				actions.add("acme.shifted", { run: shifted });
				actions.bindKey("KeyD", "acme.plain");
				actions.bindKey("Shift+KeyD", "acme.shifted");
			})
		);

		press("KeyD", { shiftKey: true });
		press("KeyD", { shiftKey: true, ctrlKey: true });
		press("KeyD", { altKey: true });

		expect(shifted).toHaveBeenCalledTimes(2);
		expect(plain).toHaveBeenCalledTimes(1);
	});

	it("takes the first binding that can run, and leaves a key that nothing can take to the browser", () => {
		const refused = jest.fn();
		const fallback = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.selected", { can: () => "Nothing is selected", run: refused });
				actions.add("acme.fallback", { run: fallback });
				actions.bindKey("KeyD", "acme.selected", "acme.fallback");
				actions.bindKey("Shift+KeyD", "acme.selected");
				actions.bindKey("KeyE", "acme.selected");
			})
		);

		expect(press("KeyD").defaultPrevented).toBe(true);
		expect(press("KeyD", { shiftKey: true }).defaultPrevented).toBe(true);
		expect(press("KeyE").defaultPrevented).toBe(false);
		expect(refused).not.toHaveBeenCalled();
		expect(fallback).toHaveBeenCalledTimes(2);
	});

	it("lets the browser act on a key when its binding says so, and unbinds a key bound to nothing", () => {
		const run = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.mark", { run });
				actions.bindKey("KeyD", { action: "acme.mark", preventDefault: false });
			})
		);
		expect(press("KeyD").defaultPrevented).toBe(false);
		expect(run).toHaveBeenCalledTimes(1);

		edit.use(plugin("quiet", actions => actions.bindKey("KeyD")));
		press("KeyD");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("runs wrappers in install order, each able to change the payload, refuse or replace the handler", async () => {
		const calls: string[] = [];
		edit.use(plugin("count", actions => actions.add<number>("acme.count", { run: n => calls.push(`count ${n}`) })));
		edit.use(
			plugin("double", actions =>
				actions.wrap<number>("acme.count", inner => ({
					...inner,
					run: n => {
						calls.push("double");
						return inner.run(n * 2);
					}
				}))
			)
		);
		edit.use(plugin("cap", actions => actions.wrap<number>("acme.count", inner => ({ ...inner, can: n => (n > 10 ? "Too many" : inner.can?.(n)) }))));

		expect(await edit.actions.run("acme.count", 1)).toBe(true);
		expect(calls).toEqual(["double", "count 2"]);
		expect(edit.actions.can("acme.count", 11)).toBe("Too many");
		expect(await edit.actions.run("acme.count", 11)).toBe(false);
		expect(calls).toEqual(["double", "count 2"]);

		edit.use(plugin("replace", actions => actions.wrap<number>("acme.count", () => ({ run: n => calls.push(`replaced ${n}`) }))));
		await edit.actions.run("acme.count", 1);
		expect(calls).toEqual(["double", "count 2", "double", "replaced 2"]);
	});

	it("hands our UI what a run resolved, or the reason it refused", async () => {
		edit.use(plugin("count", actions => actions.add<number>("acme.count", { can: n => (n > 10 ? "Too many" : undefined), run: async n => n * 2 })));

		expect([await edit.actions.attempt("acme.count", 2), await edit.actions.attempt("acme.count", 11)]).toEqual([
			{ returned: 4 },
			{ refused: "Too many" }
		]);
	});

	it("tells a plugin why nothing changed: a refusal in the words of `can`, or what the run said", async () => {
		let actions!: PluginActions;
		edit.use(
			plugin("count", own => {
				actions = own;
				own.add<number>("acme.count", {
					can: n => (n > 10 ? "Too many" : undefined),
					run: async n => {
						if (n === 3) throw new Error("Lost count");
						if (n === 2) return { status: "noop" };
						return n ? { status: "success" } : { status: "noop", message: "Nothing to count" };
					}
				});
			})
		);

		expect([
			await actions.attempt("acme.count", 11),
			await actions.attempt("acme.count", 0),
			await actions.attempt("acme.count", 1),
			await actions.attempt("acme.count", 2),
			await actions.attempt("clip.focus", { clipId: "none" })
		]).toEqual(["Too many", "Nothing to count", undefined, "Nothing changed", actions.can("clip.focus", { clipId: "none" })]);
		await expect(actions.attempt("acme.count", 3)).rejects.toThrow("Lost count");
		expect([await actions.attempt("acme.none"), await actions.run("acme.none")]).toEqual([actions.can("acme.none"), false]);
		expect(actions.can("acme.none")).toBe('Unknown action "acme.none"');
	});

	it("drops a paste still reading the clipboard as the edit is disposed", async () => {
		const paste = jest.spyOn(edit, "pasteClip");
		edit.copyClip(0, 0);

		const pasting = edit.actions.run("clip.paste", undefined);
		edit.dispose();
		await pasting;

		expect(paste).not.toHaveBeenCalled();
	});

	it("pastes into an edit loaded again after it was disposed", async () => {
		edit.dispose();
		await edit.load();
		const paste = jest.spyOn(edit, "pasteClip").mockResolvedValue();
		edit.copyClip(0, 0);
		await edit.actions.run("clip.paste", undefined);

		expect(paste).toHaveBeenCalledTimes(1);
	});

	it("pastes into an edit loaded again while a paste from before it was disposed still reads", async () => {
		const reads: Array<(text: string) => void> = [];
		const readText = () =>
			new Promise<string>(resolve => {
				reads.push(resolve);
			});
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
		const paste = jest.spyOn(edit, "pasteClip").mockResolvedValue();
		edit.copyClip(0, 0);
		edit.playbackTime = 1;
		const first = edit.actions.run("clip.paste", undefined);
		await settle();

		edit.dispose();
		await edit.load();
		edit.copyClip(0, 0);
		edit.playbackTime = 2;
		const second = edit.actions.run("clip.paste", undefined);
		await settle();
		reads.forEach(read => read(""));
		await Promise.all([first, second]);
		Reflect.deleteProperty(navigator, "clipboard");

		expect(paste.mock.calls).toEqual([[2]]);
	});

	it("refuses a second action with the same name, undoing the plugin that tried", () => {
		const run = jest.fn();
		edit.use(plugin("first", actions => actions.add("acme.mark", { run })));

		expect(() =>
			edit.use(
				plugin("second", actions => {
					actions.bindKey("KeyQ", "acme.mark");
					actions.add("acme.mark", { run });
				})
			)
		).toThrow('Action "acme.mark" already exists');

		press("KeyQ");
		expect(run).not.toHaveBeenCalled();
	});

	it("takes a plugin's actions, wrappers and bindings away with it, and gives back what it replaced", async () => {
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const first = jest.fn();
		const second = jest.fn();
		edit.use(
			plugin("first", actions => {
				actions.add("first.run", { run: first });
				actions.bindKey("KeyQ", "first.run");
			})
		);
		edit.use(
			plugin("second", actions => {
				actions.add("second.run", { run: second });
				actions.bindKey("KeyQ", "second.run");
				actions.wrap("first.run", inner => ({ ...inner, can: () => "Wrapped" }));
			})
		);
		expect(warn).toHaveBeenCalledWith('Plugin "second" replaces key KeyQ from plugin "first"');
		press("KeyQ");
		expect(edit.actions.can("first.run", undefined)).toBe("Wrapped");

		edit.removePlugin("second");
		press("KeyQ");

		expect(second).toHaveBeenCalledTimes(1);
		expect(first).toHaveBeenCalledTimes(1);
		await expect(edit.actions.run("second.run", undefined)).resolves.toBe(false);
		expect(edit.actions.can("second.run", undefined)).toBe('Unknown action "second.run"');
	});

	it("names what is wrong with a key it can't bind", () => {
		expect(() => edit.use(plugin("acme", actions => actions.bindKey("Ctrl+KeyZ", "edit.undo")))).toThrow(
			'Key "Ctrl+KeyZ": the modifiers are Mod, Alt and Shift'
		);
	});

	it("treats a check that throws as a refusal, and logs a run that fails while still taking the key", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const run = jest.fn();
		edit.use(
			plugin("acme", actions => {
				actions.add("acme.check", {
					can: () => {
						throw new Error("check broke");
					},
					run
				});
				actions.add("acme.fail", { run: () => Promise.reject(new Error("run broke")) });
				actions.bindKey("KeyQ", "acme.check");
				actions.bindKey("KeyW", "acme.fail");
			})
		);

		expect(edit.actions.can("acme.check", undefined)).toBe("check broke");
		expect(press("KeyQ").defaultPrevented).toBe(false);
		expect(press("KeyW").defaultPrevented).toBe(true);
		await Promise.resolve();

		expect(run).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith('Action "acme.fail" failed:', new Error("run broke"));
	});

	describe("a double tap on a clip", () => {
		let opened: jest.Mock;

		const doubleTap = () => {
			const player = edit.getPlayerClip(0, 0)!;
			edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
			edit.getInternalEvents().emit(InternalEvent.CanvasClipClicked, { player });
		};

		beforeEach(() => {
			opened = jest.fn();
			edit.getInternalEvents().on(InternalEvent.CanvasClipDoubleClicked, opened);
			edit.selectClip(0, 0);
		});

		it("runs the action a plugin binds to it, in place of ours, until the plugin is removed", () => {
			const run = jest.fn();
			edit.use(
				plugin("acme", actions => {
					actions.add("acme.trim", { run });
					actions.bindGesture("doubleTap", "acme.trim");
				})
			);

			doubleTap();
			expect(run).toHaveBeenCalledWith({ clipId });
			expect(opened).not.toHaveBeenCalled();

			edit.removePlugin("acme");
			doubleTap();
			expect(opened).toHaveBeenCalledTimes(1);
		});

		it("does nothing when bound to nothing", () => {
			edit.use(plugin("acme", actions => actions.bindGesture("doubleTap")));

			doubleTap();

			expect(opened).not.toHaveBeenCalled();
		});
	});

	describe("clip.move", () => {
		const offset = () => structuredClone(edit.getResolvedClipById(clipId)?.offset);

		it("moves the selected clip with the arrows, as one undo step", async () => {
			edit.selectClip(0, 0);
			const before = offset();

			press("ArrowRight");
			await settle();
			const moved = offset();
			await edit.undo();

			expect(moved?.x).toBeGreaterThan(0);
			expect(offset()).toEqual(before);
		});

		it("takes an arrow key on a clip whose position is keyframed, moving neither the clip nor the playhead", async () => {
			const keyframe = edit.beginTransaction();
			keyframe.update(clipId, { offset: { x: [{ from: 0, to: 0.1, start: 0, length: 1 }], y: 0 } });
			await keyframe.commit();
			edit.selectClip(0, 0);
			const keyframed = offset();

			const event = press("ArrowRight");
			await settle();

			expect([event.defaultPrevented, offset(), edit.playbackTime]).toEqual([true, keyframed, 0]);
		});

		it("lets a plugin lock clips, so the handles, fields and arrows refuse to move them", async () => {
			edit.use(plugin("acme-lock", actions => actions.wrap("clip.move", move => ({ ...move, can: () => "Locked" }))));
			const handles = new SelectionHandles(edit, contextOf(edit)) as unknown as { startDrag(event: unknown): void; isDragging: boolean };
			edit.selectClip(0, 0);
			const before = offset();
			const host = document.body.appendChild(document.createElement("div"));
			const fields = new TransformFields(edit, contextOf(edit));
			fields.mount(host);

			handles.startDrag({ globalX: 0, globalY: 0 });
			fields.show(clipId);
			press("ArrowRight");
			await settle();

			const x = [...host.querySelectorAll(".ss-value-field")].find(el => el.querySelector(".ss-value-field__label")?.textContent === "X");
			expect([handles.isDragging, x?.querySelector(".ss-value-field__reason")?.textContent, offset()]).toEqual([false, "Locked", before]);
			host.remove();
		});
	});

	describe("clip.set", () => {
		it("sets a value inside a list and keeps the rest of the list", async () => {
			const fade = [
				{ from: 0, to: 1, start: 0, length: 0.5, interpolation: "linear" as const },
				{ from: 1, to: 0.5, start: 0.5, length: 0.5, interpolation: "linear" as const }
			];
			await edit.updateClipById(clipId, { opacity: fade });

			await edit.actions.run("clip.set", { clipId, path: "opacity.1.to", value: 0.25 });

			expect(edit.getDocumentClipById(clipId)?.opacity).toEqual([fade[0], { ...fade[1], to: 0.25 }]);
		});

		it.each(["__proto__", "asset.__proto__.extra", "asset.constructor", "asset.prototype.extra"])(
			"refuses %s, a path the clip has no place for",
			async path => {
				const before = edit.getEdit();
				const reason = edit.actions.can("clip.set", { clipId, path });
				const ran = await edit.actions.run("clip.set", { clipId, path, value: "yes" });

				expect([reason, ran, "extra" in structuredClone({}), edit.canUndo, edit.getEdit()]).toEqual([
					`${path} isn't a clip property`,
					false,
					false,
					false,
					before
				]);
			}
		);
	});

	describe("clip.delete", () => {
		const clipCount = () => edit.getEdit().timeline.tracks[0].clips.length;

		it("refuses to delete the timeline's only clip", () => {
			expect(edit.actions.can("clip.delete", { clipId })).toBe(DELETE_DISABLED_REASON);
		});

		describe("with a second clip", () => {
			let host: HTMLElement;

			beforeEach(async () => {
				await edit.duplicateClip(0, 0);
				edit.selectClip(0, 0);
				host = document.body.appendChild(document.createElement("div"));
			});

			afterEach(() => {
				document.body.replaceChildren();
			});

			/** The selected clip's toolbar and an open clip menu, each with its delete button */
			const deleteButtons = () => {
				const toolbar = new MediaToolbar(edit, contextOf(edit));
				toolbar.mount(host);
				toolbar.show(0, 0);
				edit.use(clipMenu());
				edit.actions.run("clip.menu", { clipId, x: 0, y: 0 });
				return [
					host.querySelector<HTMLButtonElement>(".ss-toolbar-delete-btn")!,
					document.querySelector<HTMLButtonElement>('.ss-clip-context-menu [data-action="delete"]')!
				];
			};

			it("dims every delete button with a plugin's reason, and leaves the Delete key deleting nothing", async () => {
				edit.use(plugin("acme-lock", actions => actions.wrap("clip.delete", remove => ({ ...remove, can: () => "Locked" }))));
				const [toolbar, menu] = deleteButtons();

				press("Delete");
				await settle();

				expect([toolbar.disabled, toolbar.title, menu.disabled, menu.title, clipCount()]).toEqual([true, "Locked", true, "Locked", 2]);
			});

			it("sends the clip's id from every delete button and the Delete key, so a plugin can take deleting over", async () => {
				const deleted: unknown[] = [];
				edit.use(plugin("acme-bin", actions => actions.wrap("clip.delete", remove => ({ ...remove, run: payload => deleted.push(payload) }))));

				deleteButtons().forEach(button => button.click());
				press("Delete");
				await settle();

				expect([deleted, clipCount()]).toEqual([Array(3).fill({ clipId }), 2]);
			});
		});
	});

	describe("merge values", () => {
		const merge = () => edit.getEdit().merge ?? [];
		const loadBound = async () => {
			const bound = new Edit({
				timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: "{{ LENGTH }}" }] }] },
				merge: [{ find: "LENGTH", replace: "1" }],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await bound.load();
			return bound;
		};

		it("lets a plugin set and remove a merge value, each as one undo step", async () => {
			let actions: PluginActions | undefined;
			edit.use(
				plugin("acme", given => {
					actions = given;
				})
			);

			await actions!.run("merge.set", { find: "NAME", replace: "Jane" });
			const set = merge();
			await actions!.run("merge.remove", { find: "NAME" });
			const removed = merge();
			await edit.undo();
			const restored = merge();
			await edit.undo();

			expect([set, removed, restored, merge()]).toEqual([[{ find: "NAME", replace: "Jane" }], [], [{ find: "NAME", replace: "Jane" }], []]);
		});

		it("leaves a clip showing the value of a field it used, and undo binds it again", async () => {
			const bound = await loadBound();
			const length = () => bound.getEdit().timeline.tracks[0].clips[0].length;

			await bound.actions.run("merge.remove", { find: "LENGTH" });
			const removed = [length(), bound.getEdit().merge ?? []];
			await bound.undo();

			expect([removed, [length(), bound.getEdit().merge]]).toEqual([
				[1, []],
				["{{ LENGTH }}", [{ find: "LENGTH", replace: "1" }]]
			]);
			bound.dispose();
		});

		it("keeps another field in the same value as its placeholder", async () => {
			const bound = new Edit({
				timeline: {
					tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/{{ FOLDER }}/{{ NAME }}.jpg" }, start: 0, length: 1 }] }]
				},
				merge: [
					{ find: "FOLDER", replace: "a" },
					{ find: "NAME", replace: "b" }
				],
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await bound.load();

			await bound.actions.run("merge.remove", { find: "FOLDER" });

			expect(bound.getEdit().timeline.tracks[0].clips[0].asset).toMatchObject({ src: "https://example.com/a/{{ NAME }}.jpg" });
			bound.dispose();
		});

		it("lets a plugin bind a property to a field, and unbind one that keeps the value it shows", async () => {
			const bound = await loadBound();
			const id = bound.getClipId(0, 0)!;
			const timing = () => {
				const { start, length } = bound.getEdit().timeline.tracks[0].clips[0];
				return { start, length };
			};

			await bound.actions.run("merge.bind", { clipId: id, path: "start", find: "LENGTH" });
			const both = timing();
			await bound.actions.run("merge.unbind", { clipId: id, path: "length" });
			const one = timing();
			await bound.undo();

			expect([both, one, timing()]).toEqual([
				{ start: "{{ LENGTH }}", length: "{{ LENGTH }}" },
				{ start: "{{ LENGTH }}", length: 1 },
				{ start: "{{ LENGTH }}", length: "{{ LENGTH }}" }
			]);
			bound.dispose();
		});

		it("lets a plugin bind a text property, as a clip's source, to a field, but not a keyframed property", async () => {
			const bound = await loadBound();
			const id = bound.getClipId(0, 0)!;
			await bound.actions.run("merge.set", { find: "PHOTO", replace: "https://example.com/b.jpg" });
			await bound.actions.run("clip.set", { clipId: id, path: "opacity", value: [{ from: 0, to: 1, start: 0, length: 1 }] });

			await bound.actions.run("merge.bind", { clipId: id, path: "asset.src", find: "PHOTO" });

			expect([
				bound.getEdit().timeline.tracks[0].clips[0].asset,
				bound.actions.can("merge.bind", { clipId: id, path: "opacity", find: "LENGTH" })
			]).toEqual([expect.objectContaining({ src: "{{ PHOTO }}" }), "opacity is keyframed"]);
			bound.dispose();
		});

		it("lets a plugin bind a property to a new field with the value it gives, as one undo step", async () => {
			const bound = await loadBound();
			const id = bound.getClipId(0, 0)!;
			const state = () => [bound.getEdit().timeline.tracks[0].clips[0].asset, bound.getEdit().merge];

			await bound.actions.run("merge.bind", { clipId: id, path: "asset.src", find: "PHOTO", replace: "https://example.com/b.jpg" });
			const after = state();
			await bound.undo();

			expect([after, state(), bound.actions.can("merge.bind", { clipId: id, path: "start", find: "LENGTH", replace: "2" })]).toEqual([
				[
					expect.objectContaining({ src: "{{ PHOTO }}" }),
					[
						{ find: "LENGTH", replace: "1" },
						{ find: "PHOTO", replace: "https://example.com/b.jpg" }
					]
				],
				[expect.objectContaining({ src: "https://example.com/a.jpg" }), [{ find: "LENGTH", replace: "1" }]],
				'Merge field "LENGTH" exists'
			]);
			bound.dispose();
		});

		it("refuses to set a property a merge field holds", async () => {
			const bound = await loadBound();
			const id = bound.getClipId(0, 0)!;

			expect([
				bound.actions.can("clip.set", { clipId: id, path: "length", value: 3 }),
				bound.actions.can("clip.set", { clipId: id, path: "start", value: 1 })
			]).toEqual(["Merge field: {{ LENGTH }}", undefined]);
			bound.dispose();
		});

		it("refuses to bind a field a property can't take, or unbind a property no field holds", async () => {
			const bound = await loadBound();
			const id = bound.getClipId(0, 0)!;
			await bound.actions.run("merge.set", { find: "WORD", replace: "soon" });

			expect([
				bound.actions.can("merge.bind", { clipId: id, path: "start", find: "NAME" }),
				typeof bound.actions.can("merge.bind", { clipId: id, path: "start", find: "WORD" }),
				bound.actions.can("merge.bind", { clipId: "gone", path: "start", find: "LENGTH" }),
				bound.actions.can("merge.unbind", { clipId: id, path: "start" })
			]).toEqual(['No merge field "NAME"', "string", "No clip with id gone", "start holds no merge field"]);
			bound.dispose();
		});

		it("refuses to bind or unbind a path the clip has no place for", async () => {
			const bound = await loadBound();
			const at = { clipId: bound.getClipId(0, 0)!, path: "asset.__proto__.extra" };
			const before = bound.getEdit();
			const bind = bound.actions.can("merge.bind", { ...at, find: "LENGTH" });
			await bound.actions.run("merge.bind", { ...at, find: "LENGTH" });

			expect([bind, bound.actions.can("merge.unbind", at), "extra" in structuredClone({}), bound.canUndo, bound.getEdit()]).toEqual([
				"asset.__proto__.extra can't take LENGTH's value",
				"asset.__proto__.extra holds no merge field",
				false,
				false,
				before
			]);
			bound.dispose();
		});

		it("refuses a value a property bound to the field can't take, and removing a field the edit doesn't have", async () => {
			const bound = await loadBound();

			expect([
				typeof bound.actions.can("merge.set", { find: "LENGTH", replace: "soon" }),
				bound.actions.can("merge.set", { find: "LENGTH", replace: "2" }),
				bound.actions.can("merge.remove", { find: "NAME" })
			]).toEqual(["string", undefined, 'No merge field "NAME"']);
			bound.dispose();
		});
	});
});
