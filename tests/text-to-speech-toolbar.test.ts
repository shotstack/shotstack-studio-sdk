/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first -- toolbar imports must follow the Pixi and edit-session mocks in this jsdom test. */

import type { Edit } from "@core/edit-session";
import type { ResolvedClip } from "@schemas";

if (typeof structuredClone === "undefined") {
	global.structuredClone = (value: unknown) => JSON.parse(JSON.stringify(value));
}

jest.mock("pixi.js", () => ({}));
jest.mock("../src/components/canvas/players/player", () => ({ Player: class MockPlayer {}, PlayerType: {} }));
jest.mock("../src/core/edit-session", () => ({}));
jest.mock("@styles/inject", () => ({ injectShotstackStyles: jest.fn() }));

import { TextToSpeechToolbar } from "@core/ui/text-to-speech-toolbar";
import contextOf from "./helpers/plugin-context";

function createMockEdit(clip: ResolvedClip) {
	const transaction = { update: jest.fn(), commit: jest.fn(async () => ({ status: "success" })), cancel: jest.fn() };
	return {
		actions: { can: () => undefined, run: jest.fn(async () => true) },
		getClipId: jest.fn(() => "clip-tts-1"),
		getResolvedClipById: jest.fn(() => clip),
		getClipById: jest.fn(() => undefined),
		getDocument: () => ({ getTemplateClip: () => clip }),
		updateClip: jest.fn(),
		transaction,
		beginTransaction: jest.fn(() => transaction),
		deleteClip: jest.fn(),
		canDeleteClip: jest.fn(() => true),
		getInternalEvents: () => ({ on: jest.fn() }),
		events: { on: jest.fn(), off: jest.fn() }
	};
}

describe("TextToSpeechToolbar", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("keeps keyframed volume read-only", () => {
		const clip = {
			id: "clip-tts-1",
			asset: {
				type: "text-to-speech",
				text: "Hello",
				voice: "Matthew",
				volume: [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" }]
			},
			start: 0,
			length: 5
		} as unknown as ResolvedClip;
		const edit = createMockEdit(clip);
		const toolbar = new TextToSpeechToolbar(edit as unknown as Edit, contextOf(edit));
		const parent = document.createElement("div");
		document.body.appendChild(parent);
		toolbar.mount(parent);
		toolbar.show(0, 0);

		const button = parent.querySelector<HTMLButtonElement>('[data-action="volume"]')!;
		const range = parent.querySelector<HTMLInputElement>("[data-volume-slider]")!;
		const value = parent.querySelector<HTMLInputElement>("[data-volume-display]")!;
		expect(button.disabled).toBe(true);
		expect(button.title).toBe("Keyframed values cannot be edited with this control");
		expect(range.disabled).toBe(true);
		expect(value.disabled).toBe(true);

		range.value = "50";
		range.dispatchEvent(new Event("input", { bubbles: true }));

		expect(edit.updateClip).not.toHaveBeenCalled();
		expect(edit.transaction.update).not.toHaveBeenCalled();
		toolbar.dispose();
	});

	it("opens nothing for a cancelled volume gesture, and commits a drag once at its release", () => {
		const clip = {
			id: "clip-tts-1",
			asset: { type: "text-to-speech", text: "Hello", voice: "Matthew", volume: 1 },
			start: 0,
			length: 5
		} as unknown as ResolvedClip;
		const edit = createMockEdit(clip);
		const toolbar = new TextToSpeechToolbar(edit as unknown as Edit, contextOf(edit));
		const parent = document.createElement("div");
		document.body.appendChild(parent);
		toolbar.mount(parent);
		toolbar.show(0, 0);
		const range = parent.querySelector<HTMLInputElement>("[data-volume-slider]")!;
		const fire = (...types: string[]) => types.forEach(type => range.dispatchEvent(new Event(type)));

		fire("pointerdown", "pointercancel");
		range.value = "50";
		fire("pointerdown", "input", "pointerup");
		expect([edit.updateClip.mock.calls.length, edit.transaction.commit.mock.calls.length]).toEqual([0, 1]);
		toolbar.dispose();
	});

	it("keeps text still waiting to apply as a drag that changed nothing settles, and shows another clip's own", async () => {
		const clip = { asset: { type: "text-to-speech", text: "Hello", voice: "Matthew", volume: 1 }, start: 0, length: 5 } as unknown as ResolvedClip;
		const edit = createMockEdit(clip);
		edit.transaction.commit.mockResolvedValue({ status: "noop" });
		const toolbar = new TextToSpeechToolbar(edit as unknown as Edit, contextOf(edit));
		toolbar.mount(document.body);
		toolbar.show(0, 0);
		const range = document.querySelector<HTMLInputElement>("[data-volume-slider]")!;
		const text = document.querySelector<HTMLTextAreaElement>("[data-tts-textarea]")!;

		["pointerdown", "input", "pointerup"].forEach(type => range.dispatchEvent(new Event(type)));
		text.value = "Typed";
		text.dispatchEvent(new Event("input"));
		await Promise.resolve();
		const settled = text.value;
		edit.getClipId.mockReturnValue("clip-tts-2");
		toolbar.show(0, 1);

		expect([settled, text.value]).toEqual(["Typed", "Hello"]);
		toolbar.dispose();
	});
});
