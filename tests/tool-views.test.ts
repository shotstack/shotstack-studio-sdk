/**
 * @jest-environment jsdom
 */
/* eslint-disable import/first -- the mocks must be registered before the modules that use them */

jest.mock("pixi.js", () => ({
	Container: jest.fn().mockImplementation(() => ({ children: [], parent: null, addChild: jest.fn(), removeChild: jest.fn(), destroy: jest.fn() })),
	Sprite: jest.fn(),
	Texture: jest.fn()
}));
jest.mock("../src/components/canvas/players/player", () => ({ Player: jest.fn(), PlayerType: {} }));
jest.mock("../src/components/canvas/shotstack-canvas", () => ({ Canvas: Object.assign(jest.fn(), { CanvasSelector: "[data-shotstack-studio]" }) }));
jest.mock("../src/core/edit-session", () => ({}));

import { Actions } from "../src/core/actions";
import { Areas } from "../src/core/areas";
import { addEditActions } from "../src/core/edit-actions";
import { EditorStateStore } from "../src/core/editor-state";
import { EditEvent, InternalEvent } from "../src/core/events/edit-events";
import { EventEmitter } from "../src/core/events/event-emitter";
import { PluginHost, type RoomClaim, type StudioPlugin } from "../src/core/plugins";
import { Registry } from "../src/core/registry";
import { LayoutTierObserver } from "../src/core/ui/layout-tier";
import { UIController } from "../src/core/ui/ui-controller";

import stubMatchMedia from "./helpers/match-media";
import standInCanvas from "./helpers/stand-in-canvas";
import uncalled from "./helpers/uncalled";

const POINTER = "(pointer: coarse)";
const FONT = { family: "Brand Sans", weight: 700, size: 48, color: "#ff0000" };
const ASSETS: Record<string, object> = {
	text: { text: "Hello", font: FONT },
	"rich-text": { text: "Hello", font: FONT },
	"rich-caption": { text: "Hello", src: "alias://interview", font: FONT },
	svg: { src: `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#ff0000"/></svg>` },
	"text-to-image": { prompt: "A red fox", width: 1024, height: 768 },
	"text-to-speech": { text: "Hello", voice: "Hala" }
};
const TYPES = ["video", "image", "image-to-video", "text-to-image", "audio", "text-to-speech", "text", "rich-text", "rich-caption", "svg"];
// What the stylesheet hides, which jsdom matches but doesn't apply
const HIDDEN = "[hidden], .hidden, [style*='display: none'], .ss-toolbar-mode-toggle, .ss-toolbar-drag-handle, .ss-toolbar-delete-wrap";
const MOUNT = /^data-.+-mount$/;

describe("tool views", () => {
	let coarse: boolean;
	let root: HTMLDivElement;
	let observer: LayoutTierObserver | undefined;
	let events: EventEmitter;
	let ui: UIController | undefined;
	let assetType: string;
	let selected: number | null;

	const sheet = () => root.querySelector<HTMLElement>(".ss-properties")!;
	const nameOfTool = (button: HTMLElement) => button.dataset["tool"]!.replace(/^.*:/, "");
	const row = () => [...root.querySelectorAll<HTMLElement>(".ss-properties-tool")];
	const press = (name: string) =>
		row()
			.find(button => nameOfTool(button) === name)!
			.click();
	const select = (clipIndex: number) => {
		selected = clipIndex;
		events.emit(EditEvent.ClipSelected, { trackIndex: 0, clipIndex });
	};
	const current = () =>
		row()
			.filter(button => button.hasAttribute("aria-current"))
			.map(nameOfTool)[0];
	const inView = <T extends Element = HTMLElement>(selector: string) => sheet().querySelector<T>(`.ss-plugin-tool:not([hidden]) ${selector}`);
	const nameOf = (el: Element) =>
		el.getAttribute("data-action") ?? el.getAttribute("data-path") ?? [...el.attributes].find(({ name }) => MOUNT.test(name))?.name;
	/** The names of the controls showing in the sheet, in document order */
	const controls = () =>
		[...sheet().querySelectorAll(".ss-properties-body *")]
			.filter(el => nameOf(el) && el.closest(".ss-properties-body .visible") && !el.closest(HIDDEN))
			.map(nameOf)
			.join(" ");

	function start(): void {
		ui?.dispose();
		observer?.dispose();
		observer = new LayoutTierObserver(root, root);
		events = new EventEmitter();
		const clip = (id: string) => ({
			start: 0,
			length: 4,
			offset: { x: 0.1, y: 0 },
			asset: { type: assetType, src: "https://cdn.example/a.png", ...ASSETS[assetType] },
			id
		});
		const installed = new Set<string>();
		let host: PluginHost | undefined;
		const edit = {
			...uncalled(),
			actions: new Actions(),
			editorState: new EditorStateStore(),
			events,
			getInternalEvents: () => events,
			areas: new Areas(),
			size: { width: 1920, height: 1080 },
			getOutputFps: () => 25,
			getTimelineBackground: () => "#000000",
			keyframes: { get: () => [], on: () => () => {} },
			getSelectedClipInfo: () => (selected === null ? null : { trackIndex: 0, clipIndex: selected, player: {} }),
			canUndo: false,
			canRedo: false,
			undo: jest.fn(),
			redo: jest.fn(),
			playbackTime: 0,
			setOutputSize: jest.fn(),
			setOutputFps: jest.fn(),
			setTimelineBackground: jest.fn(),
			getResolvedClip: (_track: number, clipIndex: number) => clip(`clip-${clipIndex}`),
			getResolvedClipById: clip,
			getDocumentClip: (_track: number, clipIndex: number) => clip(`clip-${clipIndex}`),
			getClipId: (_track: number, clipIndex: number) => `clip-${clipIndex}`,
			getClipPositionById: (clipId: string) => ({ trackIndex: 0, clipIndex: Number(clipId.replace("clip-", "")) }),
			getClipGenerationState: () => undefined,
			getPlayerClip: () => null,
			getClip: () => null,
			getDocument: () => ({
				getFonts: () => [],
				getClipBinding: () => null,
				removeClipBinding: jest.fn(),
				getTrackCount: () => 2,
				getClipsInTrack: (track: number) =>
					track === 1 ? [{ alias: "interview", asset: { type: "video", src: "https://cdn.example/interview.mp4" } }] : [],
				getClipById: (id: string) => ({ clip: clip(id), trackIndex: 0, clipIndex: Number(id.slice("clip-".length)) })
			}),
			getTemplateClipText: () => undefined,
			getResolvedEdit: () => ({ timeline: { tracks: [] } }),
			getDuckLevels: () => ({ whenSettled: async () => {}, levelsFor: () => undefined }),
			getGenerationModels: () => undefined,
			getGenerationStatus: () => undefined,
			generationSettings: jest.fn(),
			generateClip: jest.fn(async () => {}),
			resolveMergeFields: (text: string) => text,
			updateClip: jest.fn(),
			updateClipTemplate: jest.fn(),
			resolveClip: jest.fn(),
			beginTransaction: () => ({ update: () => true, commit: async () => {}, cancel: () => {} }),
			isPlaying: false,
			getFontMetadata: () => new Map(),
			addGoogleFont: jest.fn(),
			pruneUnusedFonts: jest.fn(),
			getMergeFieldForProperty: () => null,
			hasAssetGenerator: () => true,
			roomClaims: new Registry<RoomClaim>(),
			// Our panels and their tools set up, as the sheet is theirs. Our other plugins install without setting up
			plugins: { has: (name: string) => installed.has(name), on: () => () => {} },
			use: (plugin: StudioPlugin) => {
				installed.add(plugin.name);
				if (["generation", "clip-toolbars", "properties-panel", "panel-dock"].includes(plugin.name)) host?.use(plugin);
			},
			removePlugin: jest.fn(),
			canDeleteClip: () => true,
			deleteClip: jest.fn()
		};
		addEditActions(edit as never);
		host = new PluginHost(edit as never);
		// Stands in for the canvas, which publishes its tier observer's tier and orientation: portrait here, as only the pointer query matches
		edit.editorState.set({ tier: observer.tier, orientation: observer.orientation });
		ui = UIController.create(edit as never, standInCanvas({ getLayoutTier: () => observer }), { selectionHandles: false });
	}

	beforeEach(() => {
		coarse = true;
		assetType = "image";
		selected = null;
		stubMatchMedia(media => media === POINTER && coarse);
		Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 844 });
		document.body.innerHTML = "<div data-shotstack-studio><canvas></canvas></div>";
		root = document.querySelector<HTMLDivElement>("[data-shotstack-studio]")!;
		root.getBoundingClientRect = () => ({ width: 390, height: 340 }) as DOMRect;
	});

	afterEach(() => {
		ui?.dispose();
		ui = undefined;
		observer?.dispose();
		observer = undefined;
		document.body.innerHTML = "";
	});

	it("keeps each tool's controls on phones", () => {
		const shown: Record<string, string> = {};
		TYPES.forEach(type => {
			assetType = type;
			start();
			select(0);
			row()
				.map(nameOfTool)
				.forEach(tool => {
					press(tool);
					shown[`${type} › ${tool}`] = controls();
				});
		});

		expect(shown).toMatchInlineSnapshot(`
		{
		  "audio › duck": "duck data-duck-panel-mount",
		  "audio › fade": "audio-fade",
		  "audio › prompt": "generate",
		  "audio › timing": "data-start-mount start data-length-mount length speed",
		  "audio › volume": "volume asset.volume",
		  "image › animate": "transition data-transition-panel-mount effect data-effect-panel-mount",
		  "image › fit": "fit opacity data-opacity-slider-mount opacity",
		  "image › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "image › prompt": "generate",
		  "image › timing": "data-start-mount start data-length-mount length",
		  "image-to-video › animate": "transition data-transition-panel-mount effect data-effect-panel-mount",
		  "image-to-video › fit": "fit opacity data-opacity-slider-mount opacity",
		  "image-to-video › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "image-to-video › prompt": "generate",
		  "image-to-video › timing": "data-start-mount start data-length-mount length",
		  "rich-caption › animate": "caption-word-anim-toggle active-word-toggle",
		  "rich-caption › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "rich-caption › source": "caption-source-toggle",
		  "rich-caption › style": "size-down size-up weight-toggle font-toggle font-color-toggle asset.font.color asset.font.opacity asset.font.background spacing-toggle asset.style.letterSpacing asset.style.lineHeight align-cycle vertical-align-cycle transform underline linethrough style-toggle",
		  "rich-caption › timing": "data-start-mount start data-length-mount length",
		  "rich-text › animate": "animation-toggle animation-clear transition-toggle effect-toggle",
		  "rich-text › edit": "text-edit-toggle",
		  "rich-text › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "rich-text › style": "size-down size-up weight-toggle font-toggle font-color-toggle asset.font.color asset.font.opacity asset.font.background spacing-toggle asset.style.letterSpacing asset.style.lineHeight align-cycle vertical-align-cycle transform underline linethrough style-toggle",
		  "rich-text › timing": "data-start-mount start data-length-mount length",
		  "svg › animate": "transition data-transition-panel-mount effect data-effect-panel-mount",
		  "svg › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "svg › style": "opacity data-opacity-slider-mount",
		  "svg › timing": "data-start-mount start data-length-mount length",
		  "text › animate": "transition-toggle effect-toggle",
		  "text › edit": "text-edit-toggle",
		  "text › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "text › style": "size-down size-up bold font-toggle font-color-toggle spacing-toggle asset.font.lineHeight anchor-top anchor-middle anchor-bottom align-cycle background-toggle stroke-toggle",
		  "text › timing": "data-start-mount start data-length-mount length",
		  "text-to-image › animate": "transition data-transition-panel-mount effect data-effect-panel-mount",
		  "text-to-image › fit": "fit opacity data-opacity-slider-mount",
		  "text-to-image › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "text-to-image › prompt": "generate width height",
		  "text-to-image › timing": "data-start-mount start data-length-mount length",
		  "text-to-speech › fade": "audio-fade",
		  "text-to-speech › prompt": "generate voice data-voice-list-mount",
		  "text-to-speech › timing": "data-start-mount start data-length-mount length",
		  "text-to-speech › volume": "volume",
		  "video › animate": "transition data-transition-panel-mount effect data-effect-panel-mount",
		  "video › fit": "fit opacity data-opacity-slider-mount opacity",
		  "video › position": "data-transform-mount offset.x offset.y scale transform.rotate.angle",
		  "video › prompt": "generate",
		  "video › timing": "data-start-mount start data-length-mount length speed",
		  "video › volume": "volume asset.volume",
		}
	`);
	});

	it("keeps the picked tool when the clip changes type", () => {
		assetType = "text";
		start();
		select(0);
		press("animate");

		assetType = "svg";
		select(1);

		expect([current(), !!inView('.ss-svg-toolbar [data-action="transition"]'), controls()]).toEqual([
			"animate",
			true,
			"transition data-transition-panel-mount effect data-effect-panel-mount"
		]);
	});

	it("opens a double-tapped text clip on its edit tool with the text field focused", () => {
		assetType = "video";
		start();
		select(0);
		press("timing");
		assetType = "text";
		select(1);

		events.emit(InternalEvent.CanvasClipDoubleClicked, { player: null } as never);

		const field = inView<HTMLTextAreaElement>("[data-text-edit-area]");
		expect([current(), sheet().hidden, !!field && document.activeElement === field, field?.value]).toEqual(["edit", false, true, "Hello"]);
	});

	it("keeps a font search across a switch to another tool and back", () => {
		assetType = "rich-text";
		start();
		select(0);
		press("style");
		const search = inView<HTMLInputElement>(".ss-font-picker-search-input")!;
		search.value = "Rob";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		const found = inView(".ss-font-picker-count")?.textContent;

		press("animate");
		press("style");

		expect([inView<HTMLInputElement>(".ss-font-picker-search-input")?.value, inView(".ss-font-picker-count")?.textContent]).toEqual(["Rob", found]);
	});
});
