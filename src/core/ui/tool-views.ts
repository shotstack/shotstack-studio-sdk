import { type AreaItem, type Areas, appliesTo, type ToolItem, type ViewItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import type { PluginContext } from "@core/plugins";

import { type BaseToolbar, TOOLBAR_ICONS } from "./base-toolbar";
import { ClipToolbar } from "./clip-toolbar";
import { GenerateToolbar } from "./generate-toolbar";
import { blurWithin, type LayoutTier } from "./layout-tier";
import { MediaToolbar } from "./media-toolbar";
import { RichCaptionToolbar } from "./rich-caption-toolbar";
import { RichTextToolbar } from "./rich-text-toolbar";
import { SvgToolbar } from "./svg-toolbar";
import { TextToImageToolbar } from "./text-to-image-toolbar";
import { TextToSpeechToolbar } from "./text-to-speech-toolbar";
import { TextToolbar } from "./text-toolbar";

export type PropertiesTool = "prompt" | "edit" | "style" | "volume" | "fade" | "duck" | "fit" | "animate" | "source" | "position" | "timing";

/** The Prompt tool's id in `properties.tools`, where the `generation` plugin adds it */
export const PROMPT_TOOL = "generation:prompt";

export const toolIcon = (body: string, box = 24, stroke = box === 24 ? 2 : 1.5): string =>
	`<svg viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

type ClipTool = Exclude<PropertiesTool, "prompt">;

const TOOLS: Record<ClipTool, [label: string, icon: string]> = {
	edit: ["Edit text", toolIcon(TOOLBAR_ICONS.edit)],
	style: [
		"Style",
		toolIcon(
			`<path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.5-.8 1.5-1.5 0-.9-.7-1.2-.7-2.1 0-1 .8-1.4 1.7-1.4H17a4 4 0 0 0 4-4c0-5-4-9-9-9z"/><circle cx="7.5" cy="11" r=".6"/><circle cx="10" cy="7" r=".6"/><circle cx="15" cy="7.5" r=".6"/>`
		)
	],
	volume: [
		"Volume",
		toolIcon(
			`<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`
		)
	],
	fade: ["Fade", toolIcon(`<path d="M1.5 16.5 7.5 9h9l6 7.5"/>`, 24, 1.5)],
	duck: ["Duck", toolIcon(`<path d="M1.5 9h6.75l2.25 6h3l2.25-6h6.75"/>`, 24, 1.5)],
	fit: ["Fit", toolIcon(`<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>`)],
	animate: ["Animate", toolIcon(TOOLBAR_ICONS.effect)],
	source: [
		"Source",
		toolIcon(`<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>`)
	],
	position: ["Position", toolIcon(`<path d="M12 2v20M2 12h20"/><path d="m9 5 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/>`)],
	timing: ["Timing", toolIcon(`<circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 2"/>`, 16)]
};

const IMAGE_TOOLS: ClipTool[] = ["fit", "animate", "position", "timing"];
const TEXT_TOOLS: ClipTool[] = ["edit", "style", "animate", "position", "timing"];

/** Each asset type's own tools, in order */
const TOOL_ROWS: Record<string, ClipTool[]> = {
	video: ["volume", "fit", "animate", "position", "timing"],
	image: IMAGE_TOOLS,
	"image-to-video": IMAGE_TOOLS,
	"text-to-image": IMAGE_TOOLS,
	audio: ["volume", "fade", "duck", "timing"],
	"text-to-speech": ["volume", "fade", "timing"],
	text: TEXT_TOOLS,
	"rich-text": TEXT_TOOLS,
	"rich-caption": ["style", "animate", "source", "position", "timing"],
	svg: ["style", "animate", "position", "timing"]
};

type Bar = new (edit: Edit, context: PluginContext) => BaseToolbar;

type Bars = ReadonlyArray<[types: string[], Bar: Bar]>;

/** The canvas bars of the `clip-toolbars` plugin, with the clip types each serves */
export const BARS: Bars = [
	[["text"], TextToolbar],
	[["rich-text"], RichTextToolbar],
	[["rich-caption"], RichCaptionToolbar],
	[["svg"], SvgToolbar],
	[["video", "image"], MediaToolbar],
	[["audio"], MediaToolbar],
	[["image-to-video"], MediaToolbar]
];

/** Those of the `generation` plugin, whose tools other than Prompt are among ours */
export const GENERATION_BARS: Bars = [
	[["text-to-image"], TextToImageToolbar],
	[["text-to-speech"], TextToSpeechToolbar]
];

/** The bars a tool shows for a clip type, in order */
function barsFor(tool: PropertiesTool, type: string): Bar[] {
	const generated = GENERATION_BARS.find(([types]) => types.includes(type))?.[1];
	if (tool === "prompt") return generated ? [GenerateToolbar, generated] : [GenerateToolbar];
	const own = generated ?? BARS.find(([types]) => types.includes(type))?.[1];
	if (tool === "position") return [ClipToolbar];
	if (tool === "timing") return own === MediaToolbar ? [ClipToolbar, MediaToolbar] : [ClipToolbar];
	return own ? [own] : [];
}

/** One tool's controls, from the bars of the selected clip's type, each built the first time it shows */
export function toolView(edit: Edit, context: PluginContext, tool: PropertiesTool): ToolItem["view"] {
	let parent: HTMLElement | null = null;
	const bars = new Map<Bar, BaseToolbar>();
	// The clip and type each bar shows: showing a rich-text bar again fills its field and rebuilds its font list
	const shown = new Map<BaseToolbar, string>();
	const build = (Bar: Bar): BaseToolbar => {
		const bar = new Bar(edit, context);
		bar.mount(parent!);
		// A bar mounts first in its parent, and the tool's bars follow the order barsFor gives
		parent!.append(bar.getContainer()!);
		// The generate bar belongs to the prompt tool whole, and its model button is a disclosure that starts closed
		if (bar instanceof GenerateToolbar) bar.showModels(false);
		else bar.keepTool(tool);
		bars.set(Bar, bar);
		return bar;
	};
	return {
		mount(container) {
			parent = container;
		},
		show(trackIndex, clipIndex) {
			const type = edit.getResolvedClip(trackIndex, clipIndex)?.asset?.type ?? "";
			const key = `${edit.getClipId(trackIndex, clipIndex)}:${type}`;
			const wanted = barsFor(tool, type).map(Bar => bars.get(Bar) ?? build(Bar));
			bars.forEach(bar => {
				if (wanted.includes(bar)) return;
				bar.hide();
				shown.delete(bar);
			});
			wanted.forEach(bar => {
				if (shown.get(bar) === key) {
					bar.moveTo(trackIndex, clipIndex);
					return;
				}
				bar.show(trackIndex, clipIndex);
				shown.set(bar, key);
			});
		},
		// A tool switch leaves the bars on the selected clip, so text still waiting to apply and a font search outlast it
		hide() {
			const selected = edit.getSelectedClipInfo();
			const clipId = selected && edit.getClipId(selected.trackIndex, selected.clipIndex);
			bars.forEach(bar => {
				if (bar instanceof GenerateToolbar) bar.showModels(false);
				if (bar.getSelectedClipId() === clipId) return;
				bar.hide();
				shown.delete(bar);
			});
		},
		dispose() {
			bars.forEach(bar => bar.dispose());
			bars.clear();
			shown.clear();
		}
	};
}

/** The clip's own properties panel tools, each a view of its own */
export function toolItems(edit: Edit, context: PluginContext): ToolItem[] {
	return (Object.keys(TOOLS) as ClipTool[]).map(id => {
		const [label, icon] = TOOLS[id];
		const item: ToolItem = { id, label, icon, docked: true, view: toolView(edit, context, id) };
		const rows = Object.keys(TOOL_ROWS);
		// Position and timing are the row of a type without one of its own, which a plugin's clip renderer can bring
		if (id === "position" || id === "timing") item.except = rows.filter(type => !TOOL_ROWS[type]?.includes(id));
		else item.types = rows.filter(type => TOOL_ROWS[type]?.includes(id));
		return item;
	});
}

/** Our modes for a clip type, which `modes` starts from. Generate is one while a view for it applies, on a tier that docks the panel too, where Prompt stands for it. */
export function ownModes(areas: Areas, tier: LayoutTier | null, type: string): AreaItem[] {
	const generates = areas.brought<ToolItem>("modes").some(item => item.id === "generate" && appliesTo(item, tier, type));
	return ["asset", "clip", ...(generates ? ["generate"] : [])].map(id => ({ id }));
}

// Each view's host, so a view moving between the panel and the canvas leaves one before it mounts in the other, whichever hears the move first
const hosts = new WeakMap<ViewItem["view"], ToolViews>();

/** Tools', modes' and sections' views, each mounted in a wrapper of ours the first time it shows */
export class ToolViews {
	private readonly wrappers = new Map<ViewItem["view"], HTMLElement>();

	constructor(private readonly areas: Areas) {}

	/** Shows each view in its parent and hides the rest */
	show(shown: ReadonlyMap<ViewItem["view"], HTMLElement>, trackIndex: number, clipIndex: number): void {
		for (const [view, parent] of shown) {
			const host = hosts.get(view);
			if (host !== this) host?.release(view);
			const wrapper = this.wrappers.get(view) ?? document.createElement("div");
			if (wrapper.parentElement !== parent) parent.append(wrapper);
			if (!this.wrappers.has(view)) {
				wrapper.className = "ss-plugin-tool";
				this.wrappers.set(view, wrapper);
				hosts.set(view, this);
				view.mount(wrapper);
			}
		}
		for (const [view, wrapper] of this.wrappers) {
			const on = shown.has(view);
			wrapper.hidden = !on;
			if (on) view.show?.(trackIndex, clipIndex);
			else view.hide?.();
		}
	}

	/** Gives the views showing their clip's new place */
	move(trackIndex: number, clipIndex: number): void {
		this.wrappers.forEach((wrapper, view) => wrapper.hidden || view.show?.(trackIndex, clipIndex));
	}

	/** Disposes the views of tools that left their areas */
	keep(): void {
		const kept = (["properties.tools", "modes", "sections"] as const).flatMap(area => this.areas.brought<ToolItem>(area).map(({ view }) => view));
		[...this.wrappers].forEach(([view, wrapper]) => {
			if (kept.includes(view)) return;
			blurWithin(wrapper);
			this.release(view);
		});
	}

	dispose(): void {
		[...this.wrappers.keys()].forEach(view => this.release(view));
	}

	private release(view: ViewItem["view"]): void {
		const wrapper = this.wrappers.get(view);
		if (!wrapper) return;
		this.wrappers.delete(view);
		hosts.delete(view);
		view.dispose();
		wrapper.remove();
	}
}
