/**
 * @jest-environment jsdom
 */
import { Edit } from "@core/edit-session";
import type { Clip } from "@schemas";
import { Howl } from "howler";
import * as pixi from "pixi.js";

// jsdom plays no sound. As with howler's, what is set on one goes for all it plays, a file is decoded once while
// a sound of it lives, and one that finds it decoded says so before anyone can listen.
jest.mock("howler", () => ({
	Howler: { ctx: { state: "running" }, usingWebAudio: true },
	Howl: class FakeHowl {
		static made: FakeHowl[] = [];

		src: string;

		status = "loading";

		playing: () => boolean;

		sounds: number[] = [];

		level = 1;

		constructor({ src }: { src: string }) {
			this.src = src;
			this.playing = () => this.sounds.length > 0;
			if (FakeHowl.made.some(howl => howl.src === src && howl.status === "loaded")) this.status = "loaded";
			Object.assign(this, { off: () => {}, rate: () => 1, seek: () => 0, duration: () => 10 });
			FakeHowl.made.push(this);
		}

		on = (event: string, tell: () => void) => {
			if (event !== "load" || this.status === "loaded") return;
			const land = () => {
				this.status = "loaded";
				tell();
			};
			setTimeout(land, this.src.includes("slow") ? 50 : 0);
		};

		state = () => this.status;

		volume = (level = this.level) => {
			this.level = level;
			return level;
		};

		play = () => {
			if (this.status !== "loaded") return null;
			this.sounds.push(this.sounds.length + 1000);
			return this.sounds.at(-1);
		};

		stop = (id?: number) => {
			this.sounds = this.sounds.filter(sound => id !== undefined && sound !== id);
		};

		pause = () => this.stop();

		unload = () => {
			this.status = "unloaded";
			this.sounds = [];
		};
	}
}));

type FakeHowl = { src: string; status: string; sounds: number[]; level: number };
const made = () => (Howl as unknown as { made: FakeHowl[] }).made;
const nameOf = ({ src }: FakeHowl) => src.replace(/.*\/|\.mp3/g, "");

describe("a clip's sound", () => {
	let edit: Edit;
	const file = (name: string, more = {}) => ({ asset: { type: "audio", src: `https://example.com/${name}.mp3`, ...more } }) as Partial<Clip>;
	/** What sounds, once for each clip that plays */
	const playing = () => {
		edit.update(1, 16 as Parameters<Edit["update"]>[1]);
		return made().flatMap(howl => howl.sounds.map(() => howl));
	};
	const heard = () => playing().map(nameOf);
	const landed = () =>
		new Promise<void>(resolve => {
			setTimeout(resolve, 80);
		});

	async function open(...clips: Partial<Clip>[]): Promise<void> {
		edit = new Edit({
			timeline: { tracks: clips.map(clip => ({ clips: [{ start: 0, length: 5, ...clip } as Clip] })) },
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

	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("plays again when a change of file is undone", async () => {
		await open(file("a"));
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
	])("plays on as another clip of the same file %s", async (_, change, expected) => {
		await open(file("a"), file("a"));
		expect(heard()).toEqual(["a", "a"]);

		await change();
		await edit.whenSettled();
		expect(heard()).toEqual(expected);
	});

	it("has its own volume beside another clip of the same file, and plays on as that one ends", async () => {
		await open({ ...file("a", { volume: 0.2 }), length: 1 }, file("a", { volume: 0.8 }));
		expect(playing().map(({ level }) => level)).toEqual([0.2, 0.8]);

		const later = performance.now() + 2000;
		jest.spyOn(performance, "now").mockReturnValue(later);
		// One frame moves the playhead, and the next plays there
		playing();
		expect(playing().map(({ level }) => level)).toEqual([0.8]);
	});

	it("is the latest file, whatever lands after it", async () => {
		await open(file("a"));

		await edit.updateClip(0, 0, file("slow"));
		await edit.updateClip(0, 0, file("quick"));
		await landed();

		expect(heard()).toEqual(["quick"]);
		const alive = made().filter(({ status }) => status !== "unloaded");
		expect([...new Set(alive.map(nameOf))]).toEqual(["quick"]);
	});

	it.each<[string, () => unknown]>([
		["its clip changes file", () => edit.updateClip(0, 0, file("b"))],
		["the edit closes", () => edit.dispose()]
	])("is fetched once, and told as no failure, when %s as it loads", async (_, drop) => {
		await open(file("a"));
		const warned = jest.spyOn(console, "warn").mockImplementation();
		await edit.updateClip(0, 0, file("slow"));
		await drop();
		await landed();

		expect(
			made()
				.map(nameOf)
				.filter(name => name === "slow")
		).toEqual(["slow"]);
		const { status } = edit.assetLoader.loadTracker.registry["https://example.com/slow.mp3"];
		expect([status === "failed", warned.mock.calls]).toEqual([false, []]);
	});
});
