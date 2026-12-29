import { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";
import { getNestedValue } from "@core/shared/utils";
import type { Clip } from "@schemas";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

describe("merge field reads", () => {
	let edit: Edit;
	let context: PluginContext;
	let clipId: string;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{
								asset: { type: "image", src: "https://{{ HOST }}/{{ NAME }}.jpg" },
								opacity: "{{ FADE }}",
								scale: 2,
								start: 0,
								length: 3
							} as unknown as Clip,
							{ asset: { type: "image", src: "https://example.com/b.jpg" }, start: 3, length: 1 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" },
			merge: [
				{ find: "HOST", replace: "example.com" },
				{ find: "NAME", replace: "bo" },
				{ find: "FADE", replace: "0.5" }
			]
		});
		context = edit.use({ name: "acme-merge", setup: given => given });
		await edit.load();
		clipId = edit.getClipId(0, 0)!;
	});
	afterEach(() => edit.dispose());

	const forProperty = (path: string, id = clipId) => context.unstable_mergeFields.forProperty(id, path);

	it("name the field a property holds, the first where a text holds several", () => {
		expect([forProperty("opacity"), forProperty("asset.src")]).toEqual(["FADE", "HOST"]);
	});

	it("name none for a property that holds none, one the clip lacks, and a clip that is gone", async () => {
		const plain = [forProperty("scale"), forProperty("asset.volume"), forProperty("opacity", "nobody")];
		await edit.actions.run("clip.delete", { clipId });

		expect([...plain, forProperty("opacity")]).toEqual([null, null, null, null]);
	});

	it("say a property dragged off its field holds none, as `getEdit()` writes it, until an undo gives it back", async () => {
		const read = () => [forProperty("opacity"), getNestedValue(edit.getEdit().timeline.tracks[0].clips[0], "opacity")];
		const held = read();
		const drag = context.unstable_beginTransaction();
		drag.update(clipId, { opacity: 0.9 });
		const dragging = read();
		drag.cancel();
		const cancelled = read();
		const again = context.unstable_beginTransaction();
		again.update(clipId, { opacity: 0.9 });
		await again.commit();
		const dropped = read();
		await edit.undo();

		expect([held, dragging, cancelled, dropped, read()]).toEqual([
			["FADE", "{{ FADE }}"],
			[null, 0.9],
			["FADE", "{{ FADE }}"],
			[null, 0.9],
			["FADE", "{{ FADE }}"]
		]);
	});

	it("fill a text's placeholders, and leave one no field answers", () => {
		expect(context.unstable_mergeFields.resolve("{{ NAME }} at {{FADE}}, {{ NOBODY }}")).toBe("bo at 0.5, {{ NOBODY }}");
	});
});
