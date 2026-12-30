/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Howl } from "howler";
import * as pixi from "pixi.js";

// jsdom plays no sound. This one is dead once it's unloaded, as howler's is.
jest.mock("howler", () => ({
	Howler: { ctx: { state: "running" }, usingWebAudio: true },
	Howl: class FakeHowl {
		static made: FakeHowl[] = [];

		src: string;

		alive = true;

		sounds: number[] = [];

		constructor({ src }: { src: string }) {
			this.src = src;
			Object.assign(this, { off: () => {}, volume: () => 1, rate: () => 1, seek: () => 0, duration: () => 10 });
			FakeHowl.made.push(this);
		}

		on = (event: string, tell: () => void) => event === "load" && setTimeout(tell, this.src.includes("slow") ? 50 : 0);

		state = () => (this.alive ? "loaded" : "unloaded");

		play = () => {
			if (!this.alive) return null;
			this.sounds.push(this.sounds.length + 1000);
			return this.sounds.at(-1);
		};

		playing = () => this.sounds.length > 0;

		stop = (id?: number) => {
			this.sounds = this.sounds.filter(sound => id !== undefined && sound !== id);
		};

		pause = () => this.stop();

		unload = () => {
			this.alive = false;
			this.sounds = [];
		};
	}
}));

type FakeHowl = { src: string; alive: boolean; sounds: number[] };
const made = () => (Howl as unknown as { made: FakeHowl[] }).made;

describe("a sound whose file changes", () => {
	let edit: Edit;
	const file = (name: string) => ({ asset: { type: "audio", src: `https://example.com/${name}.mp3` } }) as Partial<Clip>;
	const tick = () => edit.update(1, 16 as Parameters<Edit["update"]>[1]);
	/** The files that sound, once for each clip that plays one */
	const heard = () => {
		tick();
		return made().flatMap(({ src, sounds }) => sounds.map(() => src.replace(/.*\/|\.mp3/g, "")));
	};
	const landed = () =>
		new Promise<void>(resolve => {
			setTimeout(resolve, 80);
		});

	async function open(...names: string[]): Promise<void> {
		edit = new Edit({
			timeline: { tracks: names.map(name => ({ clips: [{ ...file(name), start: 0, length: 5 } as Clip] })) },
			output: { format: "mp4", size: { width: 1280, height: 720 } }
		});
		await edit.load();
		edit.play();
	}

	beforeAll(async () => {
		globalThis.Howl = Howl;
		// Pixi tries out picture formats first, which jsdom never answers
		await pixi.Assets.init({ skipDetections: true });
	});

	beforeEach(() => {
		made().length = 0;
	});

	afterEach(() => edit.dispose());

	it("plays again when the change is undone", async () => {
		await open("a");
		await edit.updateClip(0, 0, file("b"));
		await edit.whenSettled();
		expect(heard()).toEqual(["b"]);

		await edit.undo();
		await edit.whenSettled();
		expect(heard()).toEqual(["a"]);
	});

	it.each<[string, () => Promise<unknown>, string[]]>([
		["changes its file", () => edit.updateClip(0, 0, file("b")), ["a", "b"]],
		["is deleted", () => edit.deleteClip(0, 0), ["a"]]
	])("plays on in one clip as another that shares it %s", async (_, change, expected) => {
		await open("a", "a");
		expect(heard()).toEqual(["a", "a"]);

		await change();
		await edit.whenSettled();
		expect(heard()).toEqual(expected);
	});

	it("is the latest file, whatever lands after it", async () => {
		await open("a");

		await edit.updateClip(0, 0, file("slow"));
		await edit.updateClip(0, 0, file("quick"));
		await landed();

		expect(heard()).toEqual(["quick"]);
		expect(made().map(({ src, alive }) => [src.split("/").pop(), alive])).toEqual([
			["a.mp3", false],
			["slow.mp3", false],
			["quick.mp3", true]
		]);
	});
});
