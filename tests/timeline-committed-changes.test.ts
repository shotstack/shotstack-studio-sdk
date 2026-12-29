/** @jest-environment jsdom */
import mountTimeline, { shape } from "./helpers/mount-timeline";

it("draws what a clip has become once a transaction commits", async () => {
	const { edit } = await mountTimeline([{ clips: [shape(0)] }]);
	const bar = document.querySelector<HTMLElement>(".ss-clip")!;
	const transaction = edit.beginTransaction();
	transaction.update(edit.getClipId(0, 0)!, { asset: { type: "text", text: "Hello" } });

	expect(await transaction.commit()).toEqual({ status: "success" });

	expect([bar.dataset["assetType"], bar.querySelector(".ss-clip-label")!.textContent]).toEqual(["text", "Hello"]);
});
