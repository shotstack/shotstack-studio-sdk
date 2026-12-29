/**
 * @jest-environment jsdom
 */
import type { Player } from "@canvas/players/player";
import type { Canvas } from "@canvas/shotstack-canvas";
import type { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import * as pixi from "pixi.js";

import { frames, mountStudio } from "./helpers/studio-canvas";

let edit: Edit;
let canvas: Canvas;

beforeEach(async () => {
	({ edit, canvas } = await mountStudio());
	canvas.setZoom(1);
});

afterEach(() => canvas.dispose());

/** A 100 by 60 clip in the middle of the page, once it has drawn */
async function add(clip: Partial<Clip>): Promise<Player> {
	const asset = { type: "shape", shape: "rectangle", width: 100, height: 60, rectangle: { width: 100, height: 60 } } as Clip["asset"];
	await edit.addTrack(0, { clips: [{ asset, start: 0, length: 2, fit: "none", ...clip }] });
	frames(canvas, 2);
	return edit.getPlayerByClipId(edit.getClipId(0, 0) as string) as Player;
}

/** Where a point of the clip's picture lands, from the clip's own top left before it turns */
function lands(player: Player, x: number, y: number): [number, number] {
	const point = player.getContainer().toLocal({ x, y }, player.getContentContainer());
	return [Math.round(point.x), Math.round(point.y)];
}

describe("transform.flip", () => {
	it.each([
		[{ horizontal: true }, [100, 0], [0, 60]],
		[{ vertical: true }, [0, 60], [100, 0]],
		[{ horizontal: true, vertical: true }, [100, 60], [0, 0]],
		[{ horizontal: false }, [0, 0], [100, 60]]
	])("mirrors the picture in place for %j", async (flip, topLeft, bottomRight) => {
		const player = await add({ transform: { flip } });

		expect(lands(player, 0, 0)).toEqual(topLeft);
		expect(lands(player, 100, 60)).toEqual(bottomRight);
	});

	it("leaves the clip's frame as it was, so each handle stays on its own side", async () => {
		const player = await add({ transform: { rotate: { angle: 30 } } });
		const before = player.getFrame();

		await edit.updateClip(0, 0, { transform: { rotate: { angle: 30 }, flip: { horizontal: true, vertical: true } } });
		frames(canvas, 2);

		expect(lands(player, 0, 0)).toEqual([100, 60]);
		expect(player.getFrame()).toEqual(before);
	});

	it("goes when the flip is taken off", async () => {
		const player = await add({ transform: { flip: { horizontal: true } } });

		await edit.updateClip(0, 0, { transform: { flip: { horizontal: false } } });
		frames(canvas, 2);

		expect(lands(player, 0, 0)).toEqual([0, 0]);
	});

	it.each([{ horizontal: true }, { vertical: true }])(
		"sweeps a wipe with the picture for %j",
		async (flip: { horizontal?: boolean; vertical?: boolean }) => {
			const sweep = async (clip: Partial<Clip>): Promise<unknown> => {
				const player = await add(clip);
				const [wipe] = player.getContentContainer().filters as pixi.Filter[];
				return wipe.resources["wipeUniforms"].uniforms.uRevealFromRight;
			};

			const [right, left] = [await sweep({ transition: { in: "wipeRight" } }), await sweep({ transition: { in: "wipeLeft" } })];
			expect(right).not.toBe(left);
			expect(await sweep({ transform: { flip }, transition: { in: "wipeRight" } })).toBe(flip.horizontal ? left : right);
		}
	);

	it("uncovers a reveal from the other side", async () => {
		const player = await add({ transform: { flip: { horizontal: true } }, transition: { in: "reveal" } });
		edit.seek(0.5);
		frames(canvas, 2);

		const mask = player.getContainer().mask as pixi.Graphics;
		const { x, width } = mask.getLocalBounds();
		expect(width).toBeLessThan(100);
		expect(x + width).toBeCloseTo(100);
	});
});
