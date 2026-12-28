/** @jest-environment jsdom */
import "./helpers/text-encoding";
import { AdjustmentPlayer } from "@canvas/players/adjustment-player";
import { ColorFilter } from "@canvas/players/color-filter";
import type { Player } from "@canvas/players/player";
import { Canvas } from "@canvas/shotstack-canvas";
import { Edit } from "@core/edit-session";
import { InternalEvent } from "@core/events/edit-events";
import { sec } from "@core/timing/types";
import * as pixi from "pixi.js";

// The shape player nests its shape in a Graphics, which pixi reports as deprecated.
pixi.deprecation.quiet = true;

// Jest cannot load the ESM triangulator. Nothing drawn here renders a mesh.
jest.mock("earcut", () => ({ __esModule: true, default: () => [] }));

const picture = () => ({ clips: [{ asset: { type: "shape", shape: "rectangle", rectangle: { width: 100, height: 100 } }, start: 0, length: 4 }] });
const adjustment = (start: number, length: number) => ({
	clips: [{ asset: { type: "adjustment" }, start, length, filters: [{ type: "negative" }] }]
});

interface Draw {
	into: pixi.Texture;
	tracks: number[];
	/** Where the frame is drawn, then where the editor has it: horizontal and vertical scale, then position. */
	placed: number[][];
}

/** An edit whose renderer records the texture it draws into and which tracks it can see. */
async function load(tracks: ReadonlyArray<ReturnType<typeof adjustment> | ReturnType<typeof picture>>) {
	const edit = new Edit({ timeline: { tracks }, output: { size: { width: 1280, height: 720 }, format: "mp4" } } as never);
	const viewportContainer = new pixi.Container({ sortableChildren: true });
	viewportContainer.position.set(170, 40);
	viewportContainer.scale.set(0.5);
	const placing = ({ a, d, tx, ty }: pixi.Matrix): number[] => [a, d, tx, ty];
	const draws: Draw[] = [];
	const players = (): Player[] => edit.getTracks().map(([player]) => player);
	const shown = (): number[] => players().flatMap((player, track) => (player.getContainer().parent?.visible ? [track] : []));
	const render = ({ target, transform }: { target: pixi.RenderTarget; transform: pixi.Matrix }) =>
		draws.push({ into: target.colorTexture as never, tracks: shown(), placed: [transform, viewportContainer.localTransform].map(placing) });
	edit.setCanvas({
		viewportContainer,
		getViewportContainer: () => viewportContainer,
		application: { renderer: { render, view: { antialias: true } } }
	} as never);
	edit
		.getInternalEvents()
		.on(InternalEvent.PlayerAddedToTrack, ({ player, trackIndex }) =>
			Canvas.prototype.addPlayerToTrack.call({ viewportContainer } as never, player, trackIndex)
		);
	await edit.load();
	const drawAt = (time: number): Draw[] => {
		draws.length = 0;
		edit.playbackTime = sec(time);
		edit.drawBackdrops();
		return [...draws];
	};
	return { edit, players: players(), drawAt, shown };
}

const spriteOf = (player: Player) => player.getContentContainer().children.find(child => child instanceof pixi.Sprite) as pixi.Sprite;

describe("AdjustmentPlayer", () => {
	it("fills the frame with the tracks beneath it, through its filters", async () => {
		const { edit, players, drawAt, shown } = await load([picture(), adjustment(0, 4), picture(), picture()]);
		const [, player] = players;
		const [draw, ...others] = drawAt(1);

		expect(player).toBeInstanceOf(AdjustmentPlayer);
		expect(others).toEqual([]);
		expect(draw.tracks).toEqual([2, 3]);
		expect(shown()).toEqual([0, 1, 2, 3]);
		expect(spriteOf(player).texture.source).toBe(draw.into.source);
		expect(player.getSize()).toEqual({ width: 1280, height: 720 });
		player.applyPlayheadState();
		expect(player.getContentContainer().filters?.[0]).toBeInstanceOf(ColorFilter);
		edit.dispose();
	});

	it("draws the lowest first, so an adjustment sees those beneath it", async () => {
		const { edit, drawAt } = await load([adjustment(0, 4), adjustment(0, 4), picture()]);

		expect(drawAt(1).map(({ tracks }) => tracks)).toEqual([[2], [1, 2]]);
		edit.dispose();
	});

	it("draws in output pixels, after settling the editor's zoom and pan", async () => {
		const { edit, drawAt } = await load([adjustment(0, 4), picture()]);

		expect(drawAt(1).map(({ placed }) => placed)).toEqual([
			[
				[1, 1, 0, 0],
				[0.5, 0.5, 170, 40]
			]
		]);
		edit.dispose();
	});

	it("draws nothing while it isn't playing", async () => {
		const { edit, drawAt } = await load([adjustment(2, 1), picture()]);

		expect([0, 1.9, 3].flatMap(drawAt)).toEqual([]);
		expect(drawAt(2)).toHaveLength(1);
		edit.dispose();
	});

	it("lets clicks through to the clips beneath", async () => {
		const { edit, players } = await load([adjustment(0, 4), picture()]);

		expect(players.map(player => player.getContainer().eventMode)).toEqual(["none", "static"]);
		edit.dispose();
	});
});
