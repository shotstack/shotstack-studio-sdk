import { Edit } from "@core/edit-session";
import type { StudioPlugin } from "@core/plugins";
import type { TransactionChange, TransactionHooks } from "@core/transactions";
import type { ResolvedClip } from "@schemas";

import installGenerator from "./helpers/install-generator";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = (src: string) => ({ type: "image" as const, src });

const watching = (name: string, hooks: TransactionHooks): StudioPlugin => ({ name, setup: studio => studio.actions.onTransaction(hooks) });

/** Not a valid `fit`, so the clip schema refuses it. */
const sideways = { fit: "sideways" } as unknown as Partial<ResolvedClip>;

describe("transactions", () => {
	let edit: Edit;
	let ids: [string, string];
	const opacityOf = (index: number) => edit.getEdit().timeline.tracks[0].clips[index].opacity;

	afterEach(() => jest.restoreAllMocks());

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: image("https://example.com/a.jpg"), start: 0, length: 1, opacity: 1 },
							{ asset: image("https://example.com/b.jpg"), start: 1, length: 1, opacity: 1 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		ids = [edit.getClipId(0, 0)!, edit.getClipId(0, 1)!];
	});

	it("lets a plugin refuse a change, leaving the edit, its events and its history as they were", async () => {
		edit.use(watching("lock", { veto: change => (change.clips.some(clip => clip.id === ids[0]) ? "the clip is locked" : undefined) }));
		const updated = jest.fn();
		edit.events.on("clip:updated", updated);
		const before = edit.getEdit();

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).resolves.toEqual({
			status: "noop",
			message: "the clip is locked"
		});
		expect([edit.getEdit(), updated.mock.calls, edit.canUndo]).toEqual([before, [], false]);
	});

	it("shows each hook its own copy of the clips a change touched, before and after", async () => {
		const seen: TransactionChange[] = [];
		edit.use(
			watching("first", {
				veto: change => {
					Object.assign(change.clips[0].after!.clip, { opacity: 0 });
				}
			})
		);
		edit.use(
			watching("second", {
				veto: change => {
					seen.push(change);
				}
			})
		);

		await edit.updateClip(0, 0, { opacity: 0.5 });
		expect(seen).toEqual([
			{
				phase: "commit",
				output: null,
				fonts: null,
				merge: null,
				clips: [
					{
						id: ids[0],
						before: { track: 0, clip: expect.objectContaining({ opacity: 1 }) },
						after: { track: 0, clip: expect.objectContaining({ opacity: 0.5 }) }
					}
				]
			}
		]);
		expect(opacityOf(0)).toBe(0.5);
	});

	it("applies a plugin's appended updates with the change, and undoes and redoes them as one step", async () => {
		edit.use(
			watching("link", {
				append: change =>
					change.clips.filter(clip => clip.id === ids[0]).map(clip => ({ id: ids[1], updates: { opacity: clip.after?.clip.opacity } }))
			})
		);
		const updated = jest.fn();
		edit.events.on("clip:updated", updated);

		await edit.updateClip(0, 0, { opacity: 0.5 });
		expect([opacityOf(0), opacityOf(1), updated.mock.calls.length]).toEqual([0.5, 0.5, 2]);
		await edit.undo();
		expect([opacityOf(0), opacityOf(1), edit.canUndo]).toEqual([1, 1, false]);
		await edit.redo();
		expect([opacityOf(0), opacityOf(1)]).toEqual([0.5, 0.5]);
	});

	it("rolls back when appends never settle, naming the plugin", async () => {
		let round = 0;
		edit.use(
			watching("counter", {
				append: () => {
					round += 1;
					return [{ id: ids[1], updates: { opacity: round / 100 } }];
				}
			})
		);
		const before = edit.getEdit();

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).rejects.toThrow('Plugin "counter" still appended updates after 8 rounds');
		expect(edit.getEdit()).toEqual(before);
	});

	it("rolls back an append that would fail the clip schema, naming the plugin and the path", async () => {
		edit.use(watching("fitter", { append: () => [{ id: ids[1], updates: sideways }] }));
		const before = edit.getEdit();

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).rejects.toThrow(
			'The edit would fail the schema at timeline.tracks.0.clips.1.fit after an update from plugin "fitter"'
		);
		expect(edit.getEdit()).toEqual(before);
	});

	it("rolls back when a hook throws, naming the plugin", async () => {
		edit.use(
			watching("broken", {
				veto: () => {
					throw new Error("boom");
				}
			})
		);
		const before = edit.getEdit();

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).rejects.toThrow('Plugin "broken" failed in veto: boom');
		expect(edit.getEdit()).toEqual(before);
	});

	it("refuses a hook that changes the edit itself", async () => {
		edit.use({
			name: "sneaky",
			setup: context =>
				context.actions.onTransaction({
					veto: () => {
						context.edit.updateClip(0, 1, { opacity: 0.1 });
					}
				})
		});

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).rejects.toThrow(`Plugin "sneaky" failed in veto: A transaction hook can't change the edit`);
		expect([opacityOf(0), opacityOf(1)]).toEqual([1, 1]);
	});

	it.each(["update", "commit"] as const)("refuses a hook that changes the edit through a transaction's %s, leaving it open", async call => {
		const transaction = edit.beginTransaction();
		transaction.update(ids[1], { opacity: 0.1 });
		const write = () => (call === "update" ? transaction.update(ids[1], { opacity: 0.2 }) : transaction.commit());
		edit.use(
			watching("sneaky", {
				veto: ({ phase }) => {
					if (phase === "commit") write();
				}
			})
		);

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).rejects.toThrow(`Plugin "sneaky" failed in veto: A transaction hook can't change the edit`);
		expect([opacityOf(0), opacityOf(1), edit.canUndo]).toEqual([1, 0.1, false]);
		transaction.cancel();
		expect(opacityOf(1)).toBe(1);
	});

	it("drops a plugin's hooks when the plugin is removed", async () => {
		edit.use(watching("lock", { veto: () => "locked" }));
		edit.removePlugin("lock");

		await expect(edit.updateClip(0, 0, { opacity: 0.5 })).resolves.toEqual({ status: "success" });
	});

	it("sends event payloads as copies", async () => {
		edit.events.on("clip:updated", ({ current }) => {
			Object.assign(current.clip.asset, { src: "https://example.com/changed.jpg" });
		});

		await edit.updateClip(0, 0, { opacity: 0.5 });
		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual(image("https://example.com/a.jpg"));
	});

	describe("for writes that undo leaves alone", () => {
		const brand = { src: "https://example.com/brand.ttf" };
		const other = { src: "https://example.com/other.ttf" };
		const fontsOf = () => edit.getEdit().timeline.fonts;

		it("shows plugins each font change, keeps it out of history, and sends edit:changed as before", async () => {
			const fonts: TransactionChange["fonts"][] = [];
			edit.use(
				watching("fonts", {
					veto: change => {
						fonts.push(change.fonts);
					}
				})
			);
			const changed = jest.fn();
			edit.events.on("edit:changed", changed);

			await edit.addFont(brand.src);
			await edit.setFonts([brand, other]);

			expect(fonts).toEqual([
				{ before: [], after: [brand] },
				{ before: [brand], after: [brand, other] }
			]);
			expect(changed.mock.calls.map(([{ source }]) => source)).toEqual(["addFont", "setFonts"]);
			expect(edit.canUndo).toBe(false);
		});

		it("adds a font from the built-in Google list at once, before the picker's next write, where plugins see it", async () => {
			const google = { src: "https://fonts.gstatic.com/s/roboto/v50/KFOmCnqEu92Fr1Me5WZLCzYlKw.ttf" };
			const fonts: TransactionChange["fonts"][] = [];
			edit.use(
				watching("fonts", {
					veto: change => {
						fonts.push(change.fonts);
					}
				})
			);

			const added = edit.addFont(google.src);

			expect(fontsOf()).toEqual([google]);
			await added;
			expect([fonts, edit.canUndo]).toEqual([[{ before: [], after: [google] }], false]);
		});

		it("leaves the fonts exactly as they were when a plugin refuses", async () => {
			edit.use(watching("fixed", { veto: change => (change.fonts ? "fonts are fixed" : undefined) }));
			const changed = jest.fn();
			edit.events.on("edit:changed", changed);

			await edit.addFont(brand.src);

			expect([fontsOf(), changed.mock.calls.length]).toEqual([undefined, 0]);
		});

		it("prunes fonts nothing uses, outside history, where plugins see it", async () => {
			const google = { src: "https://fonts.gstatic.com/s/roboto/v1/unused.ttf" };
			await edit.setFonts([google, brand]);
			const fonts: TransactionChange["fonts"][] = [];
			edit.use(
				watching("fonts", {
					veto: change => {
						fonts.push(change.fonts);
					}
				})
			);

			await edit.pruneUnusedFonts();

			expect([fontsOf(), fonts, edit.canUndo]).toEqual([[brand], [{ before: [google, brand], after: [brand] }], false]);
		});

		it("keeps the fonts a refused command pruned on the way", async () => {
			const google = { src: "https://fonts.gstatic.com/s/roboto/v1/unused.ttf" };
			await edit.setFonts([google]);
			edit.use(watching("locked", { veto: change => (change.clips.some(({ after }) => !after) ? "clips are locked" : undefined) }));

			await expect(edit.deleteClip(0, 0)).resolves.toEqual({ status: "noop", message: "clips are locked" });
			expect([edit.getEdit().timeline.tracks[0].clips.length, fontsOf()]).toEqual([2, [google]]);
		});

		it("pairs each luma with its content on load, outside history, where plugins see it", async () => {
			const paired = new Edit({
				timeline: {
					tracks: [
						{
							clips: [
								{ asset: image("https://example.com/c.jpg"), start: 0, length: 2 },
								{ asset: { type: "luma", src: "https://example.com/mask.jpg" }, start: 0.01, length: 1.99 }
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			const timings: unknown[] = [];
			paired.use(
				watching("timings", {
					veto: change => {
						timings.push(change.clips.map(({ before, after }) => [before?.clip.start, after?.clip.start, after?.clip.length]));
					}
				})
			);

			await paired.load();

			expect(timings).toEqual([[[0.01, 0, 2]]]);
			expect(paired.getEdit().timeline.tracks[0].clips[1]).toMatchObject({ start: 0, length: 2 });
			expect(paired.canUndo).toBe(false);
		});

		it("leaves a luma where the edit put it when a plugin refuses the pairing", async () => {
			const paired = new Edit({
				timeline: {
					tracks: [
						{
							clips: [
								{ asset: image("https://example.com/c.jpg"), start: 0, length: 2 },
								{ asset: { type: "luma", src: "https://example.com/mask.jpg" }, start: 0.5, length: 1 }
							]
						}
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			paired.use(watching("fixed", { veto: () => "timing is fixed" }));

			await paired.load();

			expect(paired.getEdit().timeline.tracks[0].clips[1]).toMatchObject({ start: 0.5, length: 1 });
		});

		describe("to merge values", () => {
			const opacity = { find: "OPACITY", replace: 0.5 };
			let merged: Edit;
			let clipId: string;
			const watchMerge = () => {
				const seen: TransactionChange["merge"][] = [];
				merged.use(
					watching("merge", {
						veto: change => {
							seen.push(change.merge);
						}
					})
				);
				return seen;
			};
			const fixMerge = () => merged.use(watching("fixed", { veto: change => (change.merge ? "merge values are fixed" : undefined) }));

			beforeEach(async () => {
				merged = new Edit({
					timeline: {
						tracks: [{ clips: [{ asset: image("https://example.com/a.jpg"), start: 0, length: 1, opacity: "{{ OPACITY }}" as unknown as number }] }]
					},
					output: { size: { width: 1920, height: 1080 }, format: "mp4" },
					merge: [opacity]
				});
				await merged.load();
				clipId = merged.getClipId(0, 0)!;
			});

			it("shows plugins a value set live as a change to merge values alone, outside history", () => {
				const seen: TransactionChange[] = [];
				merged.use(
					watching("all", {
						veto: change => {
							seen.push(change);
						}
					})
				);

				merged.updateMergeFieldValueLive("OPACITY", "0.8");

				expect([seen, merged.canUndo]).toEqual([
					[{ phase: "commit", clips: [], output: null, fonts: null, merge: { before: [opacity], after: [{ find: "OPACITY", replace: "0.8" }] } }],
					false
				]);
			});

			it("leaves a field it doesn't know out of the edit when set live", () => {
				expect([merged.updateMergeFieldValueLive("UNKNOWN", "x"), merged.getEdit().merge]).toEqual([
					{ status: "noop", message: 'No merge field "UNKNOWN"' },
					[opacity]
				]);
			});

			it("leaves a value set live, its clips and the export as they were when a plugin refuses", async () => {
				fixMerge();
				const before = merged.getEdit();

				expect(merged.updateMergeFieldValueLive("OPACITY", "0.8")).toEqual({
					status: "noop",
					message: "merge values are fixed"
				});
				expect([merged.getEdit(), merged.getResolvedClipById(clipId)?.opacity]).toEqual([before, 0.5]);
			});

			it("shows plugins the field a clip property takes, and leaves no field behind when a plugin refuses", async () => {
				const seen = watchMerge();
				fixMerge();

				await merged.actions.run("merge.bind", { clipId, path: "scale", find: "SCALE", replace: "2" });

				expect([seen, merged.getEdit().merge]).toEqual([[{ before: [opacity], after: [opacity, { find: "SCALE", replace: "2" }] }], [opacity]]);
			});

			it("keeps a field's value, its type and the picture when a plugin refuses taking it off a property", async () => {
				fixMerge();

				await merged.actions.run("merge.unbind", { clipId, path: "opacity" });

				expect([merged.getEdit().merge, merged.getResolvedClipById(clipId)?.opacity]).toEqual([[opacity], 0.5]);
			});

			it("keeps a clip bound to its field through later edits, whichever values plugins refuse", async () => {
				const bound = new Edit({
					timeline: { tracks: [{ clips: [{ asset: image("{{ URL }}"), start: 0, length: 1 }] }] },
					output: { size: { width: 1920, height: 1080 }, format: "mp4" },
					merge: [{ find: "URL", replace: "https://example.com/a.jpg" }]
				});
				await bound.load();
				const boundId = bound.getClipId(0, 0)!;
				const refused = "https://example.com/c.jpg";
				bound.use(
					watching("no-c", { veto: change => (change.merge?.after.some(({ replace }) => replace === refused) ? "c is refused" : undefined) })
				);

				bound.updateMergeFieldValueLive("URL", "https://example.com/b.jpg");
				bound.updateMergeFieldValueLive("URL", refused);
				await bound.updateClip(0, 0, { opacity: 0.3 });

				expect([bound.getMergeFieldForProperty(boundId, "asset.src"), bound.getResolvedClipById(boundId)?.asset]).toEqual([
					"URL",
					image("https://example.com/b.jpg")
				]);
			});

			it("shows a later value in a prompt typed with a field, keeping the field for the render, unless a plugin refuses", async () => {
				const typed = new Edit({
					timeline: { tracks: [{ clips: [{ asset: { type: "text-to-image", prompt: "a cat" }, start: 0, length: 1 }] }] },
					output: { size: { width: 1920, height: 1080 }, format: "mp4" },
					merge: [{ find: "ANIMAL", replace: "dog" }]
				});
				await typed.load();
				const typedId = typed.getClipId(0, 0)!;
				// What the text bars do with text typed with a field
				typed.getDocument()!.setClipBinding(typedId, "asset.prompt", { placeholder: "a {{ ANIMAL }}", resolvedValue: "a dog" });
				await typed.updateClip(0, 0, { asset: { type: "text-to-image", prompt: "a dog" } });
				const prompts = () =>
					[typed.getResolvedClipById(typedId)?.asset, typed.getEdit().timeline.tracks[0].clips[0].asset].map(
						asset => (asset as { prompt: string }).prompt
					);

				typed.updateMergeFieldValueLive("ANIMAL", "fox");
				const followed = prompts();
				typed.use(watching("fixed", { veto: change => (change.merge ? "merge values are fixed" : undefined) }));
				typed.updateMergeFieldValueLive("ANIMAL", "owl");

				expect([followed, prompts()]).toEqual([
					["a fox", "a {{ ANIMAL }}"],
					["a fox", "a {{ ANIMAL }}"]
				]);
			});

			describe("events", () => {
				const announced = () => {
					const emit = jest.spyOn(merged.getInternalEvents(), "emit");
					return () => emit.mock.calls.map(([name]) => name).filter(name => name === "timeline:updated" || name === "mergefield:changed");
				};

				it("tells the timeline about a new value", () => {
					const sent = announced();

					merged.updateMergeFieldValueLive("OPACITY", "0.8");

					expect(sent()).toEqual(["timeline:updated"]);
				});

				it("sends none for a value a plugin refuses", () => {
					fixMerge();
					const sent = announced();

					merged.updateMergeFieldValueLive("OPACITY", "0.8");

					expect(sent()).toEqual([]);
				});

				it("sends a value's at once while a command a plugin refuses awaits", async () => {
					merged.use(
						watching("lengths", {
							veto: change => (change.clips.some(({ before, after }) => before?.clip.length !== after?.clip.length) ? "lengths are fixed" : undefined)
						})
					);
					const sent = announced();

					const refused = merged.updateClip(0, 0, { length: 2 });
					merged.updateMergeFieldValueLive("OPACITY", "0.8");
					const atOnce = sent();
					await refused;

					expect([atOnce, sent()]).toEqual([["timeline:updated"], ["timeline:updated"]]);
				});
			});

			it("keeps the value a plugin fails on, and logs the failure", () => {
				const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
				merged.use(
					watching("broken", {
						veto: () => {
							throw new Error("boom");
						}
					})
				);

				expect(merged.updateMergeFieldValueLive("OPACITY", "0.8")).toEqual({ status: "noop", message: 'Plugin "broken" failed in veto: boom' });
				expect([merged.getEdit().merge, warn.mock.calls.length]).toEqual([[opacity], 1]);
			});

			it("sets a value live past a host's listener that throws, and logs the failure", () => {
				const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
				merged.events.on("timeline:updated", () => {
					throw new Error("boom");
				});

				expect(merged.updateMergeFieldValueLive("OPACITY", "0.8")).toEqual({ status: "success" });
				expect([merged.getEdit().merge, warn.mock.calls.length]).toEqual([[{ find: "OPACITY", replace: "0.8" }], 1]);
			});
		});
	});

	describe("for a gesture", () => {
		it("previews each update and commits them all as one history entry", async () => {
			const changed = jest.fn();
			edit.events.on("edit:changed", changed);
			const transaction = edit.beginTransaction();

			expect([transaction.update(ids[0], { opacity: 0.2 }), transaction.update(ids[1], { opacity: 0.4 })]).toEqual([true, true]);
			expect([opacityOf(0), opacityOf(1), edit.canUndo]).toEqual([0.2, 0.4, false]);
			await expect(transaction.commit()).resolves.toEqual({ status: "success" });
			expect(changed).toHaveBeenCalledWith(expect.objectContaining({ source: "commit:setUpdatedClip" }));

			await edit.undo();
			expect([opacityOf(0), opacityOf(1), edit.canUndo]).toEqual([1, 1, false]);
		});

		it("keeps a clip where the last accepted update left it when a plugin refuses a preview", async () => {
			const phases: string[] = [];
			edit.use(
				watching("limit", {
					veto: change => {
						phases.push(change.phase);
						const opacity = change.clips[0]?.after?.clip.opacity;
						return typeof opacity === "number" && opacity > 0.25 ? "too far" : undefined;
					}
				})
			);
			const transaction = edit.beginTransaction();

			expect([transaction.update(ids[0], { opacity: 0.2 }), transaction.update(ids[0], { opacity: 0.3 })]).toEqual([true, false]);
			expect(opacityOf(0)).toBe(0.2);
			await expect(transaction.commit()).resolves.toEqual({ status: "success" });
			expect(phases).toEqual(["preview", "preview", "commit"]);
		});

		it("refuses a preview whose plugin throws, putting the clip back with a warning", () => {
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			edit.use(
				watching("broken", {
					veto: change => {
						if (change.clips[0]?.after?.clip.opacity === 0.3) throw new Error("boom");
					}
				})
			);
			const transaction = edit.beginTransaction();

			expect([transaction.update(ids[0], { opacity: 0.2 }), transaction.update(ids[0], { opacity: 0.3 })]).toEqual([true, false]);
			expect([opacityOf(0), warn.mock.calls[0]?.[1]?.message]).toEqual([0.2, 'Plugin "broken" failed in veto: boom']);
		});

		it("snaps back when a plugin refuses the commit, telling views the clip moved", async () => {
			edit.use(watching("final", { veto: change => (change.phase === "commit" ? "not now" : undefined) }));
			const changed = jest.fn();
			edit.events.on("edit:changed", changed);
			const transaction = edit.beginTransaction();
			transaction.update(ids[0], { opacity: 0.2 });

			await expect(transaction.commit()).resolves.toEqual({ status: "noop", message: "not now" });
			expect([opacityOf(0), edit.canUndo]).toEqual([1, false]);
			expect(changed).toHaveBeenCalledWith(expect.objectContaining({ source: "rollback:setUpdatedClip" }));
		});

		it("snaps back with a warning when it leaves a clip that would fail the schema, telling views the clip moved", async () => {
			const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
			const changed = jest.fn();
			edit.events.on("edit:changed", changed);
			const transaction = edit.beginTransaction();
			transaction.update(ids[0], sideways);

			await expect(transaction.commit()).resolves.toEqual({ status: "noop", message: expect.stringContaining("timeline.tracks.0.clips.0.fit") });
			expect([edit.getEdit().timeline.tracks[0].clips[0].fit, edit.canUndo, warn.mock.calls.length]).toEqual([undefined, false, 1]);
			expect(changed).toHaveBeenCalledWith(expect.objectContaining({ source: "rollback:setUpdatedClip" }));
		});

		it("records a commit as it stood when committed, while the queue is still busy", async () => {
			const first = edit.beginTransaction();
			first.update(ids[0], { opacity: 0.2 });
			const busy = edit.updateClip(0, 1, { opacity: 0.9 });
			const committed = first.commit();
			const second = edit.beginTransaction();
			second.update(ids[0], { scale: 2 });
			await Promise.all([busy, committed, second.commit()]);
			const clip = () => {
				const { opacity, scale } = edit.getEdit().timeline.tracks[0].clips[0];
				return { opacity, scale };
			};

			await edit.undo();
			await edit.undo();
			expect(clip()).toEqual({ opacity: 1, scale: undefined });
			await edit.redo();
			expect(clip()).toEqual({ opacity: 0.2, scale: undefined });
		});

		it.each([
			["over the clip as it shows", true, [0, 1]],
			["by itself", false, [1, 0]]
		])("keeps the latest of two that take turns on one field, each written %s", async (_how, spread, order) => {
			const transform = () => edit.getEdit().timeline.tracks[0].clips[0].transform;
			const [turning, flipping] = [edit.beginTransaction(), edit.beginTransaction()];
			[90, 180].forEach(angle => {
				turning.update(ids[0], { transform: { ...(spread && transform()), rotate: { angle } } });
				flipping.update(ids[0], { transform: { ...(spread && transform()), flip: { horizontal: angle === 90, vertical: true } } });
			});
			const shown = transform();
			await Promise.all(order.map(index => [turning, flipping][index].commit()));

			const both = { rotate: { angle: 180 }, flip: { horizontal: false, vertical: true } };
			expect([shown, transform()]).toEqual([both, both]);

			await edit.undo();
			expect(transform()).toEqual(spread ? { rotate: both.rotate } : { flip: both.flip });
		});

		it.each(["cancelled", "committed"])("leaves another's preview to it in a clip spread whole, then %s", async end => {
			const clip = () => edit.getEdit().timeline.tracks[0].clips[0];
			const [fading, scaling] = [edit.beginTransaction(), edit.beginTransaction()];
			fading.update(ids[0], { ...clip(), opacity: 0.3 } as Partial<ResolvedClip>);
			scaling.update(ids[0], { scale: 0.4 });
			fading.update(ids[0], { ...clip(), opacity: 0.2 } as Partial<ResolvedClip>);

			const [kept, dropped] = end === "cancelled" ? [scaling, fading] : [fading, scaling];
			const committed = kept.commit();
			dropped.cancel();
			await committed;

			const { opacity, scale } = clip();
			expect({ opacity, scale }).toEqual(end === "cancelled" ? { opacity: 1, scale: 0.4 } : { opacity: 0.2, scale: undefined });
		});

		it("adds no history when every clip ends where it started", async () => {
			const transaction = edit.beginTransaction();
			transaction.update(ids[0], { opacity: 0.2 });
			transaction.update(ids[0], { opacity: 1 });

			await expect(transaction.commit()).resolves.toEqual({ status: "noop", message: "Nothing changed" });
			expect(edit.canUndo).toBe(false);
		});

		it("commits with a plugin's reason when it refused every step, until a step it takes", async () => {
			edit.use(watching("lock", { veto: ({ clips }) => (clips.length ? "Locked by the brand" : undefined) }));
			const [refused, returned] = [edit.beginTransaction(), edit.beginTransaction()];
			refused.update(ids[0], { opacity: 0.2 });
			returned.update(ids[0], { opacity: 0.2 });
			returned.update(ids[0], { opacity: 1 });

			await expect(refused.commit()).resolves.toEqual({ status: "noop", message: "Locked by the brand" });
			await expect(returned.commit()).resolves.toEqual({ status: "noop", message: "Nothing changed" });
		});

		it("cancels every touched clip back to where it started", async () => {
			const transaction = edit.beginTransaction();
			transaction.update(ids[0], { opacity: 0.2 });
			transaction.update(ids[1], { opacity: 0.4 });
			transaction.cancel();

			expect([opacityOf(0), opacityOf(1), transaction.update(ids[0], { opacity: 0.3 })]).toEqual([1, 1, false]);
			await expect(transaction.commit()).resolves.toEqual({ status: "noop", message: "The transaction has ended" });
		});

		describe("when something else changes the clip meanwhile", () => {
			const generated = image("https://example.com/generated.jpg");
			const assetOf = (index: number) => edit.getEdit().timeline.tracks[0].clips[index].asset;
			let transaction: ReturnType<Edit["beginTransaction"]>;

			beforeEach(async () => {
				transaction = edit.beginTransaction();
				transaction.update(ids[0], { opacity: 0.2 });
				await edit.updateClip(0, 0, { asset: generated });
			});

			it("cancels only what it wrote", () => {
				transaction.cancel();

				expect([opacityOf(0), assetOf(0)]).toEqual([1, generated]);
			});

			it("undoes only what it wrote", async () => {
				await transaction.commit();
				await edit.undo();

				expect([opacityOf(0), assetOf(0)]).toEqual([1, generated]);
			});
		});
	});

	describe("while a clip's asset generates", () => {
		const generated = "https://example.com/generated.jpg";
		let made: Edit;
		let clipId: string;
		let request: { signal: AbortSignal; finish: (result: { url: string }) => void };
		let generation: Promise<void>;
		const deleted = (change: TransactionChange) => change.clips.some(({ id, after }) => id === clipId && !after);
		const keep = { veto: (change: TransactionChange) => (deleted(change) ? "keep it" : undefined) };
		const generating = () => [request.signal.aborted, made.getClipGenerationState(clipId)?.status];
		const srcOf = () => (made.getClipById(clipId)?.asset as { src?: string } | undefined)?.src;

		beforeEach(async () => {
			made = new Edit({
				timeline: {
					tracks: [
						{
							clips: [
								{ asset: { type: "image", prompt: "A harbour at {{ TIME }}" }, start: 0, length: 1 },
								{ asset: image("https://example.com/a.jpg"), start: 1, length: 1 }
							]
						},
						{ clips: [{ asset: image("https://example.com/b.jpg"), start: 0, length: 1 }] }
					]
				},
				output: { size: { width: 1920, height: 1080 }, format: "mp4" },
				merge: [{ find: "TIME", replace: "dusk" }]
			});
			await made.load();
			clipId = made.getClipId(0, 0)!;
			installGenerator(
				made,
				({ signal }) =>
					new Promise(finish => {
						request = { signal, finish };
					})
			);
			generation = made.generateClip(clipId);
		});

		afterEach(() => made.dispose());

		it.each<[string, TransactionHooks, () => Promise<unknown>]>([
			["a plugin refuses it", keep, () => made.actions.run("clip.delete", { clipId })],
			["a plugin refuses its track's", keep, () => made.deleteTrack(0)],
			[
				"it would fail the clip schema",
				{ append: change => (deleted(change) ? [{ id: made.getClipId(0, 0)!, updates: sideways }] : []) },
				() => expect(made.deleteClipById(clipId)).rejects.toThrow("would fail the schema")
			],
			[
				"a plugin refuses it, with a merge value set while it awaits",
				keep,
				() => {
					const refused = made.deleteClipById(clipId);
					made.updateMergeFieldValueLive("TIME", "dawn");
					return refused;
				}
			]
		])("goes on generating through a delete when %s", async (_, hooks, attempt) => {
			made.use(watching("acme-rules", hooks));
			await attempt();
			const after = generating();
			request.finish({ url: generated });
			await generation;

			expect([after, srcOf()]).toEqual([[false, "generating"], generated]);
		});

		it("stops generating once plugins accept its delete, before edit:changed", async () => {
			made.use(watching("acme-rules", { veto: () => undefined }));
			const heard: unknown[] = [];
			made.events.on("edit:changed", () => heard.push(generating()));
			await made.deleteClipById(clipId);

			expect(heard).toEqual([[true, undefined]]);
		});

		it("stops generating a clip that a hook began on, once its add is refused", async () => {
			let added: string | undefined;
			made.use(
				watching("acme-auto", {
					append: change => {
						added = change.clips.find(({ before }) => !before)?.id;
						if (!added) return [];
						made.generateClip(added);
						return [{ id: clipId, updates: sideways }];
					}
				})
			);

			await expect(made.addClip(1, { asset: { type: "image", prompt: "A lighthouse" }, start: 1, length: 1 })).rejects.toThrow(
				"would fail the schema"
			);
			expect([request.signal.aborted, made.getClipGenerationState(added!)]).toEqual([true, undefined]);
		});
	});
});
