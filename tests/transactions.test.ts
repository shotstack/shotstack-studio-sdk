import { Edit } from "@core/edit-session";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));

const image = (src: string) => ({ type: "image" as const, src });

describe("transactions", () => {
	let edit: Edit;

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
	});

	it("sends event payloads as copies", async () => {
		edit.events.on("clip:updated", ({ current }) => {
			Object.assign(current.clip.asset, { src: "https://example.com/changed.jpg" });
		});

		await edit.updateClip(0, 0, { opacity: 0.5 });
		expect(edit.getEdit().timeline.tracks[0].clips[0].asset).toEqual(image("https://example.com/a.jpg"));
	});
});
