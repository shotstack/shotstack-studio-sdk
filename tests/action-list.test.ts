import { readFileSync, writeFileSync } from "node:fs";

import type { Action } from "@core/actions";
import { Edit } from "@core/edit-session";
import type { Studio } from "@core/plugins";
import type { Clip } from "@schemas";
import { z } from "zod";

jest.mock("@loaders/asset-loader", () => jest.requireActual("./helpers/blank-asset-loader"));
jest.mock("@shotstack/shotstack-canvas", () => jest.requireActual("./helpers/idle-text-engine"));

interface Schema {
	type?: string | string[];
	enum?: unknown[];
	anyOf?: Schema[];
	items?: Schema;
	properties?: Record<string, Schema>;
	required?: string[];
	examples?: unknown[];
}

const README = "readme.md";
const clip = (id: string, start: number, length: number, asset: object, more: object = {}) => ({ id, asset, start, length, ...more }) as Clip;
const file = (name: string) => `https://example.com/${name}`;

const FADED = [
	{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" },
	{ from: 1, to: 1, start: 1, length: 3, interpolation: "constant" }
];

/** What the examples name */
const TRACKS = [
	{ clips: [clip("title", 1, 4, { type: "rich-text", text: "Hi {{ NAME }}" })] },
	{
		clips: [
			clip("film", 0, 6, { type: "video", src: file("film.mp4"), trim: 2 }),
			clip("beach", 6, 1, { type: "image", src: file("beach.jpg") }),
			clip("photo", 8, 4, { type: "image", src: file("photo.jpg") }, { opacity: FADED })
		]
	},
	{ clips: [clip("music", 0, 12, { type: "audio", src: file("music.mp3"), volume: 0.8 })] },
	{ clips: [clip("voice", 1, 5, { type: "audio", src: file("voice.mp3") })] }
];

/** The payload as TypeScript has it, and just the type of what takes long to say */
function short({ type, enum: values, anyOf, items, properties, required = [] }: Schema, within = false): string {
	if (anyOf) return [...new Set(anyOf.map(form => short(form, within)))].join(" | ");
	if (values) return values.length > 6 ? typeof values[0] : values.map(value => JSON.stringify(value)).join(" | ");
	if (Array.isArray(type)) return type.map(one => short({ type: one, items }, within)).join(" | ");
	if (type === "array") return `${short(items!, true)}[]`;
	if (!properties || within) return type ?? "unknown";
	const fields = Object.entries(properties).map(([name, field]) => `${name}${required.includes(name) ? "" : "?"}: ${short(field, true)}`);
	return `{ ${fields.join(", ")} }`;
}

describe("the list of actions", () => {
	let edit: Edit;
	let studio: Studio;
	const listed = (name: string) => studio.actions.list().find(action => action.name === name);

	beforeEach(async () => {
		jest.spyOn(console, "warn").mockImplementation(); // No video loads here
		edit = new Edit({
			timeline: { tracks: TRACKS },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 25 },
			merge: [{ find: "NAME", replace: "Ann" }]
		});
		await edit.load();
		studio = edit.use<Studio>({ name: "acme", setup: given => given });
	});
	afterEach(() => {
		edit.dispose();
		jest.restoreAllMocks();
	});

	it("every action of ours has a description, and an input where it takes a payload", () => {
		const { actions } = edit.actions as unknown as { actions: Map<string, Action<unknown>> };
		const takesOne = ({ can, run }: Action<unknown>) => run.length > 0 || (can?.length ?? 0) > 0;
		const wrong = [...actions].filter(([name, action]) => !listed(name)?.description || takesOne(action) !== !!listed(name)?.input);
		expect(wrong.map(([name]) => name)).toEqual([]);
	});

	it("each action takes the example in its input", () => {
		jest.spyOn(edit, "getCanvas").mockReturnValue({ getFrame: () => ({}) } as never);
		edit.zoomTargets.add({ run: () => {}, clipAt: () => null, timeAt: () => null });
		edit.selectClips(["photo"]);

		const inputs = studio.actions.list().flatMap(({ name, input }) => (input ? [{ name, input: input as Schema }] : []));
		const wrong = inputs.flatMap(({ name, input }) =>
			// Of two forms, each has its own
			(input.examples ? [input] : (input.anyOf ?? [input])).flatMap(form => {
				const schema = z.fromJSONSchema(form as never);
				return (form.examples ?? ["No example"])
					.flatMap(example => studio.actions.can(name, example) ?? schema.safeParse(example).error ?? [])
					.map(reason => [name, reason]);
			})
		);
		expect(inputs).not.toEqual([]);
		expect(wrong).toEqual([]);
	});

	it("the readme's table is the list, and is written again by WRITE_README=1 npx jest tests/action-list.test.ts", () => {
		const code = (text: string) => `\`${text.replaceAll("|", "\\|")}\``;
		const rows = studio.actions
			.list()
			.map(({ name, input, keys }) => [code(name), input ? code(short(input as Schema)) : "", keys.map(code).join(", ")]);
		const heads = ["Action", "Payload", "Keys"];
		const widths = heads.map((head, column) => Math.max(head.length, ...rows.map(row => row[column].length)));
		const line = (cells: string[]) => `| ${cells.map((cell, column) => cell.padEnd(widths[column])).join(" | ")} |\n`;
		const table = [heads, widths.map(width => "-".repeat(width)), ...rows].map(line).join("");

		const readme = readFileSync(README, "utf8");
		const [written] = /^\| Action +\| Payload .*\n(?:\|.*\n)+/m.exec(readme) ?? [""];
		if (process.env["WRITE_README"])
			writeFileSync(
				README,
				readme.replace(written, () => table)
			);
		else expect(written).toBe(table);
	});

	it("a key a plugin binds shows on its action, and goes with the plugin", () => {
		const input = { type: "number", examples: [5] };
		edit.use({
			name: "acme-keys",
			setup: ({ actions }) => {
				actions.add<number>("acme.skip", { description: "Skips.", input, run: () => {} });
				actions.wrap<number>("acme.skip", ({ can, run }) => ({ can, run }));
				actions.bindKey("Shift+Mod+KeyM", "acme.skip", "playback.pause", "acme.skip");
				actions.bindKey("Space", "acme.skip");
			}
		});
		expect(listed("acme.skip")).toEqual({ name: "acme.skip", description: "Skips.", input, keys: ["Space", "Mod+Shift+KeyM"] });
		expect(listed("playback.toggle")?.keys).toEqual([]);

		// What is listed is a copy
		(listed("acme.skip")!.input as typeof input).examples.push(6);
		expect(input.examples).toEqual([5]);

		edit.removePlugin("acme-keys");
		expect(listed("acme.skip")).toBeUndefined();
		expect(listed("playback.toggle")?.keys).toEqual(["Space"]);
	});
});
