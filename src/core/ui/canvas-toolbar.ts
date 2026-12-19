import type { ToolItem } from "@core/areas";
import type { Edit } from "@core/edit-session";
import { EditEvent } from "@core/events/edit-events";
import type { MergeField } from "@core/merge";
import { validateAssetUrl } from "@core/shared/utils";
import { ShotstackEdit } from "@core/shotstack-edit";
import { injectShotstackStyles } from "@styles/inject";
import { MoreMenu, type MoreMenuItem, type MoreMenuPlacement } from "@timeline/components/action-bar/more-menu";

import { iconButton } from "./base-toolbar";
import { makeToolbarDraggable, type ToolbarDragHandle, type ToolbarDragState } from "./toolbar-drag";

interface CanvasToolbarOptions {
	mergeFields?: boolean;
	/** Maximum total pixels allowed for custom resolution input. Omit for unlimited. */
	maxPixels?: number;
}

/** `strip` and `strip-vertical` are the touch layouts; `sidebar` is the desktop one */
export type CanvasToolbarLayout = "sidebar" | "strip" | "strip-vertical";

type ResolutionChangeCallback = (width: number, height: number) => void;
type FpsChangeCallback = (fps: number) => void;
type BackgroundChangeCallback = (color: string) => void;

interface ResolutionPreset {
	label: string;
	sublabel: string;
	width: number;
	height: number;
}

export const RESOLUTION_PRESETS: ResolutionPreset[] = [
	{ label: "1920 × 1080", sublabel: "16:9 • 1080p", width: 1920, height: 1080 },
	{ label: "1280 × 720", sublabel: "16:9 • 720p", width: 1280, height: 720 },
	{ label: "1080 × 1920", sublabel: "9:16 • Vertical", width: 1080, height: 1920 },
	{ label: "1080 × 1080", sublabel: "1:1 • Square", width: 1080, height: 1080 },
	{ label: "1080 × 1350", sublabel: "4:5 • Portrait", width: 1080, height: 1350 }
];

export const FPS_OPTIONS = [24, 25, 30, 60];

/** The strip popup's offset from the strip (mirrors the stylesheet) and the margin it keeps from the stage's edge */
const POPUP_GAP = 10;
const POPUP_MARGIN = 8;

const TOOLS = { resolution: "Resolution", background: "Background", fps: "Frame rate" } as const;
type Tool = keyof typeof TOOLS;
const SETTINGS = Object.keys(TOOLS) as Tool[];
// What the vertical strip folds into its one Canvas settings button
const SETTINGS_ITEMS = SETTINGS.map((name): MoreMenuItem => ({ name, label: TOOLS[name] }));

export const COLOR_SWATCHES = [
	"#000000",
	"#FFFFFF",
	"#1a1a1a",
	"#374151",
	"#6B7280",
	"#9CA3AF",
	"#EF4444",
	"#F97316",
	"#EAB308",
	"#22C55E",
	"#3B82F6",
	"#8B5CF6"
];

/** The edit events that can change its size, frame rate or background; a structural loadEdit fires only TimelineUpdated */
export const EDIT_SETTINGS_EVENTS = [
	EditEvent.OutputResized,
	EditEvent.OutputFpsChanged,
	EditEvent.TimelineBackgroundChanged,
	EditEvent.TimelineUpdated
] as const;

// SVG Icons
const ICONS = {
	monitor: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`,
	check: `<svg class="checkmark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
	variables: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 5H9a2 2 0 0 0-2 2v2c0 1-.6 3-3 3 1 0 3 .6 3 3v2a2 2 0 0 0 2 2h.5m5-14h.5a2 2 0 0 1 2 2v2c0 1 .6 3 3 3-1 0-3 .6-3 3v2a2 2 0 0 1-2 2h-.5"/></svg>`,
	settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/></svg>`,
	more: `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`
};

/** Parts that exist only once a touch layout has been applied, so a mouse never sees them */
interface StripParts {
	divider: HTMLElement;
	zoom: HTMLElement;
	settings: HTMLButtonElement;
	more: HTMLButtonElement;
	/** The dividers between the settings, which a strip hides */
	rules: HTMLElement[];
}

/** A menu after the settings: Merge Fields, or a plugin's section */
interface Section {
	id: string;
	label: string;
	/** The divider before it */
	rule: HTMLElement;
	dropdown: HTMLElement;
	btn: HTMLButtonElement;
	popup: HTMLElement;
	view?: ToolItem["view"];
}

export class CanvasToolbar {
	private container: HTMLDivElement | null = null;
	private edit: Edit | null = null;

	// Current state
	private currentWidth: number = 1920;
	private currentHeight: number = 1080;
	private currentFps: number = 25;
	private currentBgColor: string = "#000000";

	// Popup elements
	private resolutionPopup: HTMLDivElement | null = null;
	private backgroundPopup: HTMLDivElement | null = null;
	private fpsPopup: HTMLDivElement | null = null;
	private variablesPopup: HTMLDivElement | null = null;

	// Button elements
	private resolutionBtn: HTMLButtonElement | null = null;
	private backgroundBtn: HTMLButtonElement | null = null;
	private fpsBtn: HTMLButtonElement | null = null;
	private variablesBtn: HTMLButtonElement | null = null;

	// Variables elements
	private variablesList: HTMLDivElement | null = null;
	private variablesEmpty: HTMLDivElement | null = null;
	private variablesAddForm: HTMLDivElement | null = null;
	private variablesAddInput: HTMLInputElement | null = null;

	// Label elements
	private resolutionLabel: HTMLSpanElement | null = null;
	private fpsLabel: HTMLSpanElement | null = null;
	private bgColorDot: HTMLSpanElement | null = null;

	// Custom size inputs
	private customWidthInput: HTMLInputElement | null = null;
	private customHeightInput: HTMLInputElement | null = null;

	// Color input
	private colorInput: HTMLInputElement | null = null;

	// Callbacks
	private resolutionChangeCallback: ResolutionChangeCallback | null = null;
	private fpsChangeCallback: FpsChangeCallback | null = null;
	private backgroundChangeCallback: BackgroundChangeCallback | null = null;

	// Click outside handler
	private clickOutsideHandler: ((e: MouseEvent) => void) | null = null;

	// Drag
	private dragResult: ToolbarDragHandle | null = null;

	// Touch layouts
	private layout: CanvasToolbarLayout = "sidebar";
	private strip: StripParts | null = null;
	private settingsMenu: MoreMenu | null = null;
	private moreMenu: MoreMenu | null = null;
	private moreItems: MoreMenuItem[] = [];
	private hostItems: MoreMenuItem[] = [];
	private onHostSelect: (id: string) => void = () => {};
	private settingsHidden = false;
	private sections: Section[] = [];

	// Feature flags
	private showMergeFields: boolean;

	// Constraint configuration
	private maxPixels?: number;

	constructor(edit?: Edit, options: CanvasToolbarOptions = {}) {
		this.edit = edit ?? null;
		this.showMergeFields = options.mergeFields ?? false;
		this.maxPixels = options.maxPixels;
		injectShotstackStyles();
	}

	/** Check if given dimensions exceed the configured pixel limit */
	private isOverLimit(width: number, height: number): boolean {
		if (!this.maxPixels) return false;
		return width * height > this.maxPixels;
	}

	/** Get the edit as ShotstackEdit if it has merge field capabilities */
	private getShotstackEdit(): ShotstackEdit | null {
		// Use duck typing instead of instanceof to avoid module resolution issues
		// when the SDK is consumed as an npm package
		if (this.edit && "mergeFields" in this.edit) {
			return this.edit as ShotstackEdit;
		}
		return null;
	}

	/** @internal */
	getDragState(): ToolbarDragState | null {
		return this.dragResult?.getState() ?? null;
	}

	/** @internal */
	setPosition(screenX: number, screenY: number): void {
		if (this.container) {
			this.container.style.left = `${screenX}px`;
			this.container.style.top = `${screenY}px`;
		}
	}

	/** @internal */
	getZoomMount(): HTMLElement | null {
		return this.layout === "sidebar" ? null : (this.strip?.zoom ?? null);
	}

	/** @internal */
	setLayout(layout: CanvasToolbarLayout): void {
		const { container } = this;
		if (!container || layout === this.layout) return;
		this.layout = layout;
		this.closeAllPopups();

		if (layout === "sidebar") {
			delete container.dataset["layout"];
			["role", "aria-label", "aria-orientation"].forEach(name => container.removeAttribute(name));
		} else {
			this.strip ??= this.createStrip(container);
			container.dataset["layout"] = layout;
			container.setAttribute("role", "toolbar");
			container.setAttribute("aria-label", "Canvas");
			container.setAttribute("aria-orientation", layout === "strip" ? "horizontal" : "vertical");
			// Inline left/top from setPosition would beat the strip's CSS
			container.style.removeProperty("left");
			container.style.removeProperty("top");
		}
		[this.settingsMenu, this.moreMenu].forEach(menu => menu?.setPlacement(this.menuPlacement));
		this.syncStrip();
	}

	/** @internal */
	setHostButtons(items: MoreMenuItem[], onSelect: (id: string) => void): void {
		this.hostItems = items;
		this.onHostSelect = onSelect;
		this.fitStrip();
	}

	/**
	 * Leaves resolution, background and frame rate out of the strip, and out of More, while a docked pane shows them.
	 * @internal
	 */
	setSettingsHidden(hidden: boolean): void {
		if (hidden === this.settingsHidden) return;
		this.settingsHidden = hidden;
		// A popup opened from the strip would outlive its button
		if (hidden) this.closeAllPopups();
		this.fitStrip();
	}

	/**
	 * Moves what the strip has no room for into More, the last tool first and the zoom pair only once nothing else is left.
	 * @internal
	 */
	fitStrip(): void {
		const { container, strip } = this;
		if (!container || !strip) return;
		const folded = new Set<string>();
		this.syncStrip(folded);
		if (this.layout !== "sidebar") {
			for (const step of this.foldSteps()) {
				if (!this.overflows(container)) break;
				step.forEach(name => folded.add(name));
				this.syncStrip(folded);
			}
		}
		// A menu left open would stay anchored to a button that is no longer there
		if (strip.settings.hidden) this.settingsMenu?.close();
		this.syncMore(folded);
	}

	private foldSteps(): string[][] {
		const zoom = this.strip?.zoom.querySelector(".ss-canvas-zoom-out") ? [["zoom"]] : [];
		// Vertically, the three settings share one button
		const settings = this.layout === "strip-vertical" ? [["fps", "background", "resolution"]] : [["fps"], ["background"], ["resolution"]];
		return [...this.sections.map(({ id }) => [id]).reverse(), ...(this.settingsHidden ? [] : settings), ...zoom];
	}

	private overflows(container: HTMLElement): boolean {
		const vertical = this.layout === "strip-vertical";
		const cap = vertical ? "max-height" : "max-width";
		const measure = () => container.getBoundingClientRect()[vertical ? "height" : "width"];
		const capped = measure();
		// Without the stylesheet's cap the strip is as long as everything in it
		container.style.setProperty(cap, "none");
		const natural = measure();
		container.style.removeProperty(cap);
		return natural > capped + 0.5;
	}

	private syncMore(folded: ReadonlySet<string>): void {
		const zoom = [...(this.strip?.zoom.querySelectorAll<HTMLElement>(".ss-canvas-zoom-out, .ss-canvas-zoom-in") ?? [])];
		const items: MoreMenuItem[] = [
			...[...SETTINGS_ITEMS, ...this.sections.map(({ id, label }) => ({ name: id, label }))]
				.filter(({ name }) => folded.has(name))
				.map(item => ({ ...item, name: `tool:${item.name}` })),
			...(folded.has("zoom")
				? zoom.map(button => ({
						name: `zoom:${button.classList.contains("ss-canvas-zoom-out") ? "out" : "in"}`,
						label: button.getAttribute("aria-label") ?? "",
						keepOpen: true
					}))
				: []),
			...this.hostItems.map(({ name, label }) => ({ name: `host:${name}`, label }))
		];
		if (JSON.stringify(items) === JSON.stringify(this.moreItems)) return;
		this.moreItems = items;
		this.moreMenu?.close(this.moreMenu.holdsFocus && !this.strip?.more.hidden);
		this.moreMenu = null;
	}

	private selectMore(name: string): void {
		const at = name.indexOf(":");
		const [kind, id] = [name.slice(0, at), name.slice(at + 1)];
		if (kind === "tool") this.togglePopup(id);
		else if (kind === "zoom") this.strip?.zoom.querySelector<HTMLElement>(`.ss-canvas-zoom-${id}`)?.click();
		else this.onHostSelect(id);
	}

	private get menuPlacement(): MoreMenuPlacement {
		return this.layout === "strip-vertical" ? "left" : "above";
	}

	private createMenu(trigger: HTMLButtonElement, items: MoreMenuItem[], onSelect: (name: string) => void): MoreMenu {
		const menu = new MoreMenu(trigger, items, onSelect);
		menu.setPlacement(this.menuPlacement);
		menu.setBounds(() => this.container?.parentElement?.getBoundingClientRect() ?? null);
		return menu;
	}

	private createStrip(container: HTMLElement): StripParts {
		const divider = document.createElement("div");
		divider.className = "ss-canvas-toolbar-divider";
		const zoom = document.createElement("div");
		zoom.className = "ss-canvas-toolbar-zoom-slot";
		const settings = iconButton("ss-canvas-toolbar-btn", "Canvas settings", ICONS.settings);
		const more = iconButton("ss-canvas-toolbar-btn", "More", ICONS.more);
		const rules = [...container.querySelectorAll<HTMLElement>(":scope > .ss-canvas-toolbar-divider")].slice(0, 2);

		this.resolutionBtn?.closest(".ss-canvas-toolbar-dropdown")?.before(settings);
		container.append(divider, zoom, more);
		this.settingsMenu = this.createMenu(settings, SETTINGS_ITEMS, name => this.togglePopup(name));
		settings.addEventListener("click", () => {
			this.closeAllPopups();
			this.settingsMenu?.toggle();
		});
		more.addEventListener("click", () => {
			this.closeAllPopups();
			this.moreMenu ??= this.createMenu(more, this.moreItems, name => this.selectMore(name));
			this.moreMenu.toggle();
		});
		return { divider, zoom, settings, more, rules };
	}

	/** Lays the strip out with the named tools, or `zoom`, moved into More */
	private syncStrip(folded: ReadonlySet<string> = new Set()): void {
		if (!this.strip) return;
		const { divider, zoom, settings, more, rules } = this.strip;
		const vertical = this.layout === "strip-vertical";
		const sidebar = this.layout === "sidebar";
		const tools: Record<Tool, HTMLElement | null> = {
			resolution: this.resolutionBtn,
			background: this.backgroundBtn,
			fps: this.fpsBtn
		};
		const zoomButtons = [...zoom.querySelectorAll<HTMLElement>(".ss-canvas-zoom-btn")];
		// Settings a docked pane shows are drawn nowhere here, but they aren't folded, so More doesn't list them
		const gone = this.settingsHidden ? new Set([...folded, ...SETTINGS]) : folded;
		SETTINGS.forEach(name => tools[name]?.toggleAttribute("hidden", !sidebar && (gone.has(name) || vertical)));
		this.sections.forEach(({ id, btn }) => btn.toggleAttribute("hidden", !sidebar && gone.has(id)));
		zoomButtons.forEach(button => button.toggleAttribute("hidden", folded.has("zoom") && !button.classList.contains("ss-canvas-zoom-fit")));
		settings.hidden = !vertical || gone.has("resolution");
		zoom.hidden = sidebar;
		more.hidden = sidebar || (this.hostItems.length === 0 && folded.size === 0);
		rules.forEach(rule => rule.toggleAttribute("hidden", !sidebar));
		this.sections.forEach(({ rule }) => rule.removeAttribute("hidden"));
		divider.hidden = sidebar;
		if (sidebar) return;

		// A divider is drawn only once something is drawn before it and after it
		const shown = (...parts: Array<HTMLElement | null>) => parts.some(part => part && !part.hidden);
		const groups: Array<[boolean, HTMLElement | undefined]> = [
			[shown(settings, tools.resolution, tools.background, tools.fps), undefined],
			...this.sections.map(({ btn, rule }): [boolean, HTMLElement] => [shown(btn), rule]),
			[shown(more, ...zoomButtons), divider]
		];
		let drawn = false;
		groups.forEach(([visible, rule]) => {
			rule?.toggleAttribute("hidden", !(drawn && visible));
			drawn ||= visible;
		});
	}

	mount(parent: HTMLElement, options?: { onDragReset?: () => void }): void {
		this.sections.forEach(({ view }) => view?.dispose());
		this.container?.remove();
		this.settingsMenu?.close();
		this.moreMenu?.close();
		this.layout = "sidebar";
		this.strip = null;
		this.settingsMenu = null;
		this.moreMenu = null;
		this.moreItems = [];

		this.container = document.createElement("div");
		this.container.className = "ss-canvas-toolbar";

		this.container.innerHTML = `
			<!-- Resolution -->
			<div class="ss-canvas-toolbar-dropdown">
				<button class="ss-canvas-toolbar-btn" data-action="resolution" data-tooltip-label data-tooltip="Resolution">
					${ICONS.monitor}
				</button>
				<div class="ss-canvas-toolbar-popup" data-popup="resolution">
					<div class="ss-canvas-toolbar-popup-header">Presets</div>
					${RESOLUTION_PRESETS.map(
						preset => `
						<div class="ss-canvas-toolbar-popup-item" data-width="${preset.width}" data-height="${preset.height}">
							<div class="ss-canvas-toolbar-popup-item-label">
								<span>${preset.label}</span>
								<span class="ss-canvas-toolbar-popup-item-sublabel">${preset.sublabel}</span>
							</div>
							${ICONS.check}
						</div>
					`
					).join("")}
					<div class="ss-canvas-toolbar-popup-divider"></div>
					<div class="ss-canvas-toolbar-popup-header">Custom</div>
					<div class="ss-canvas-toolbar-custom-size">
						<input type="number" class="ss-canvas-toolbar-custom-input" data-custom-width min="1" max="4096" />
						<span class="ss-canvas-toolbar-custom-separator">×</span>
						<input type="number" class="ss-canvas-toolbar-custom-input" data-custom-height min="1" max="4096" />
					</div>
				</div>
			</div>

			<div class="ss-canvas-toolbar-divider"></div>

			<!-- Background -->
			<div class="ss-canvas-toolbar-dropdown">
				<button class="ss-canvas-toolbar-btn" data-action="background" data-tooltip="Background">
					<span class="ss-canvas-toolbar-color-dot" data-bg-preview style="background: ${this.currentBgColor}"></span>
				</button>
				<div class="ss-canvas-toolbar-popup" data-popup="background">
					<div class="ss-canvas-toolbar-color-picker">
						<input type="color" class="ss-canvas-toolbar-color-input" data-color-input value="${this.currentBgColor}" />
					</div>
					<div class="ss-canvas-toolbar-color-swatches">
						${COLOR_SWATCHES.map(
							color => `
							<div class="ss-canvas-toolbar-color-swatch" data-swatch-color="${color}" style="background: ${color}"></div>
						`
						).join("")}
					</div>
				</div>
			</div>

			<div class="ss-canvas-toolbar-divider"></div>

			<!-- FPS -->
			<div class="ss-canvas-toolbar-dropdown">
				<button class="ss-canvas-toolbar-btn" data-action="fps" data-tooltip="Frame Rate">
					<span class="ss-canvas-toolbar-fps-label" data-fps-label>fps</span>
				</button>
				<div class="ss-canvas-toolbar-popup" data-popup="fps">
					${FPS_OPTIONS.map(
						fps => `
						<div class="ss-canvas-toolbar-popup-item" data-fps="${fps}">
							<span>${fps} fps</span>
							${ICONS.check}
						</div>
					`
					).join("")}
				</div>
			</div>

			${
				this.showMergeFields
					? `
			<div class="ss-canvas-toolbar-divider"></div>

			<!-- Variables -->
			<div class="ss-canvas-toolbar-dropdown">
				<button class="ss-canvas-toolbar-btn" data-action="variables" data-tooltip="Merge Fields">
					${ICONS.variables}
				</button>
				<div class="ss-canvas-toolbar-popup ss-canvas-toolbar-popup--variables" data-popup="variables">
					<div class="ss-canvas-toolbar-popup-header ss-variables-header">
						<span>Merge Fields</span>
						<button class="ss-variables-add-btn" data-action="add-variable" type="button" aria-label="Add merge field">+</button>
					</div>
					<div class="ss-variables-add-form" data-variables-add-form hidden>
						<input
							class="ss-variable-value ss-variables-add-input"
							type="text"
							data-variables-add-input
							placeholder="Variable name"
							autocomplete="off"
							spellcheck="false"
						/>
						<div class="ss-variables-add-actions">
							<button type="button" class="ss-variables-add-confirm" data-action="confirm-add-variable">Add</button>
							<button type="button" class="ss-variables-add-cancel" data-action="cancel-add-variable">Cancel</button>
						</div>
					</div>
					<div class="ss-variables-list" data-variables-list></div>
					<div class="ss-variables-empty" data-variables-empty>No merge fields defined</div>
				</div>
			</div>
			`
					: ""
			}
		`;

		parent.appendChild(this.container);

		// Query elements
		this.resolutionBtn = this.container.querySelector('[data-action="resolution"]');
		this.backgroundBtn = this.container.querySelector('[data-action="background"]');
		this.fpsBtn = this.container.querySelector('[data-action="fps"]');
		this.variablesBtn = this.container.querySelector('[data-action="variables"]');

		this.resolutionPopup = this.container.querySelector('[data-popup="resolution"]');
		this.backgroundPopup = this.container.querySelector('[data-popup="background"]');
		this.fpsPopup = this.container.querySelector('[data-popup="fps"]');
		this.variablesPopup = this.container.querySelector('[data-popup="variables"]');

		this.variablesList = this.container.querySelector("[data-variables-list]");
		this.variablesEmpty = this.container.querySelector("[data-variables-empty]");
		this.variablesAddForm = this.container.querySelector("[data-variables-add-form]");
		this.variablesAddInput = this.container.querySelector("[data-variables-add-input]");
		const dropdown = this.variablesBtn?.parentElement;
		const rule = dropdown?.previousElementSibling;
		this.sections =
			this.variablesBtn && this.variablesPopup && dropdown && rule instanceof HTMLElement
				? [{ id: "variables", label: "Merge Fields", rule, dropdown, btn: this.variablesBtn, popup: this.variablesPopup }]
				: [];

		this.resolutionLabel = this.container.querySelector("[data-resolution-label]");
		this.fpsLabel = this.container.querySelector("[data-fps-label]");
		this.bgColorDot = this.container.querySelector("[data-bg-preview]");

		this.customWidthInput = this.container.querySelector("[data-custom-width]");
		this.customHeightInput = this.container.querySelector("[data-custom-height]");
		this.colorInput = this.container.querySelector("[data-color-input]");

		// Setup event listeners
		this.setupEventListeners();

		if (this.edit) {
			this.syncFromEdit();
			EDIT_SETTINGS_EVENTS.forEach(name => this.edit?.events.on(name, this.syncFromEdit));
		}

		// Wire up drag (handle prepended automatically)
		if (options?.onDragReset) {
			this.dragResult = makeToolbarDraggable({
				container: this.container,
				onReset: options.onDragReset
			});
		}
	}

	private readonly syncFromEdit = (): void => {
		if (!this.edit) return;
		this.setResolution(this.edit.size.width, this.edit.size.height);
		this.setBackground(this.edit.getTimelineBackground());
		try {
			this.setFps(this.edit.getOutputFps());
		} catch {
			// Before edit.load(), an edit that cannot resolve throws here; load() throws the same error.
		}
	};

	private setupEventListeners(): void {
		// Toggle popups
		this.resolutionBtn?.addEventListener("click", e => {
			e.stopPropagation();
			this.togglePopup("resolution");
		});
		this.backgroundBtn?.addEventListener("click", e => {
			e.stopPropagation();
			this.togglePopup("background");
		});
		this.fpsBtn?.addEventListener("click", e => {
			e.stopPropagation();
			this.togglePopup("fps");
		});
		this.variablesBtn?.addEventListener("click", e => {
			e.stopPropagation();
			this.togglePopup("variables");
			this.renderVariablesList();
		});

		// Variables - Add button
		this.variablesPopup?.querySelector('[data-action="add-variable"]')?.addEventListener("click", e => {
			e.stopPropagation();
			this.showAddVariableForm();
		});
		this.variablesPopup?.querySelector('[data-action="confirm-add-variable"]')?.addEventListener("click", e => {
			e.stopPropagation();
			this.commitAddVariable();
		});
		this.variablesPopup?.querySelector('[data-action="cancel-add-variable"]')?.addEventListener("click", e => {
			e.stopPropagation();
			this.cancelAddVariable();
		});
		this.variablesAddInput?.addEventListener("keydown", e => {
			e.stopPropagation();
			if (e.isComposing) return;
			if (e.key === "Enter") {
				e.preventDefault();
				this.commitAddVariable();
			} else if (e.key === "Escape") {
				e.preventDefault();
				this.cancelAddVariable();
			}
		});
		this.variablesAddInput?.addEventListener("click", e => e.stopPropagation());

		// Resolution preset clicks
		this.resolutionPopup?.querySelectorAll("[data-width]").forEach(item => {
			item.addEventListener("click", e => {
				const el = e.currentTarget as HTMLElement;
				const width = parseInt(el.dataset["width"] || "1920", 10);
				const height = parseInt(el.dataset["height"] || "1080", 10);
				this.handleResolutionSelect(width, height);
			});
		});

		// Custom size inputs
		this.customWidthInput?.addEventListener("change", () => this.handleCustomSizeChange());
		this.customHeightInput?.addEventListener("change", () => this.handleCustomSizeChange());

		// FPS clicks
		this.fpsPopup?.querySelectorAll("[data-fps]").forEach(item => {
			item.addEventListener("click", e => {
				const el = e.currentTarget as HTMLElement;
				const fps = parseInt(el.dataset["fps"] || "30", 10);
				this.handleFpsSelect(fps);
			});
		});

		// Color input
		this.colorInput?.addEventListener("input", () => {
			if (this.colorInput) {
				this.handleColorChange(this.colorInput.value);
			}
		});

		// Color swatches
		this.backgroundPopup?.querySelectorAll("[data-swatch-color]").forEach(swatch => {
			swatch.addEventListener("click", e => {
				const el = e.currentTarget as HTMLElement;
				const color = el.dataset["swatchColor"] || "#000000";
				this.handleColorChange(color);
			});
		});

		// Click outside to close
		this.clickOutsideHandler = (e: MouseEvent) => {
			// A strip menu sits on the page body, and choosing its item opens a popup
			const inMenu = e.target instanceof Element && e.target.closest(".ss-action-menu");
			if (!inMenu && !this.container?.contains(e.target as Node)) {
				this.closeAllPopups();
			}
		};
		document.addEventListener("click", this.clickOutsideHandler);
	}

	private togglePopup(popup: string): void {
		const popupMap: Record<string, { popup: HTMLElement | null; btn: HTMLElement | null }> = {
			resolution: { popup: this.resolutionPopup, btn: this.resolutionBtn },
			background: { popup: this.backgroundPopup, btn: this.backgroundBtn },
			fps: { popup: this.fpsPopup, btn: this.fpsBtn }
		};
		const section = this.sections.find(({ id }) => id === popup);
		const target = section ?? popupMap[popup];
		if (!target) return;

		const isCurrentlyOpen = target.popup?.classList.contains("visible");

		// Close all popups
		this.closeAllPopups();

		// If it wasn't open, open it
		if (!isCurrentlyOpen) {
			target.popup?.classList.add("visible");
			target.btn?.classList.add("active");
			this.fitPopup(target.popup);
			const selected = this.edit?.getSelectedClipInfo();
			section?.view?.show?.(selected?.trackIndex ?? -1, selected?.clipIndex ?? -1);

			// Sync custom inputs when opening resolution popup
			if (popup === "resolution") {
				if (this.customWidthInput) this.customWidthInput.value = String(this.currentWidth);
				if (this.customHeightInput) this.customHeightInput.value = String(this.currentHeight);
			}
		}
	}

	/** A host that clips the stage hides whatever a popup overflows it by, with no way to scroll there */
	private fitPopup(popup: HTMLElement | null): void {
		const stage = this.container?.parentElement?.getBoundingClientRect();
		if (!popup || !this.container || !stage || this.layout === "sidebar") return;
		const room =
			this.layout === "strip-vertical"
				? stage.height - 2 * POPUP_MARGIN
				: this.container.getBoundingClientRect().top - stage.top - POPUP_GAP - POPUP_MARGIN;
		popup.style.setProperty("--ss-popup-room", `${Math.max(0, room)}px`);
	}

	private closeAllPopups(): void {
		this.resolutionPopup?.classList.remove("visible");
		this.backgroundPopup?.classList.remove("visible");
		this.fpsPopup?.classList.remove("visible");
		this.resolutionBtn?.classList.remove("active");
		this.backgroundBtn?.classList.remove("active");
		this.fpsBtn?.classList.remove("active");
		for (const { popup, btn, view } of this.sections) {
			if (popup.classList.contains("visible")) view?.hide?.();
			popup.classList.remove("visible");
			btn.classList.remove("active");
		}
	}

	/** @internal Plugins' sections in order after Merge Fields. Each view mounts in its menu once, and is disposed when it leaves. */
	setSections(items: readonly ToolItem[]): void {
		const { container } = this;
		if (!container) return;
		this.sections.forEach(({ view, popup, rule, dropdown }) => {
			if (!view || items.some(item => item.view === view)) return;
			if (popup.classList.contains("visible")) view.hide?.();
			view.dispose();
			rule.remove();
			dropdown.remove();
		});
		const ours = this.sections.filter(({ view }) => !view);
		const theirs = items.map(item => this.sections.find(({ view }) => view === item.view) ?? this.createSection(container, item));
		let next: Element | null = this.strip?.divider ?? null;
		[...theirs].reverse().forEach(({ rule, dropdown }) => {
			if (dropdown.nextElementSibling !== next) container.insertBefore(dropdown, next);
			if (rule.nextElementSibling !== dropdown) container.insertBefore(rule, dropdown);
			next = rule;
		});
		this.sections = [...ours, ...theirs];
	}

	private createSection(container: HTMLElement, { id, label, icon, view }: ToolItem): Section {
		const rule = document.createElement("div");
		rule.className = "ss-canvas-toolbar-divider";
		const dropdown = document.createElement("div");
		dropdown.className = "ss-canvas-toolbar-dropdown";
		const btn = iconButton("ss-canvas-toolbar-btn", label, icon);
		btn.dataset["section"] = id;
		btn.dataset["tooltip"] = label;
		const popup = document.createElement("div");
		popup.className = "ss-canvas-toolbar-popup";
		btn.addEventListener("click", e => {
			e.stopPropagation();
			this.togglePopup(id);
		});
		dropdown.append(btn, popup);
		container.insertBefore(dropdown, this.strip?.divider ?? null);
		view.mount(popup);
		return { id, label, rule, dropdown, btn, popup, view };
	}

	private handleResolutionSelect(width: number, height: number): void {
		this.currentWidth = width;
		this.currentHeight = height;
		this.updateResolutionLabel();
		this.updateActiveStates();
		this.updateConstraintWarning();
		this.closeAllPopups();

		if (this.resolutionChangeCallback) {
			this.resolutionChangeCallback(width, height);
		}
	}

	/**
	 * Commits a typed size within the pixel limit, marking both fields when it's over. The side pane's fields come here too.
	 * @internal
	 */
	handleCustomSizeChange(widthInput = this.customWidthInput, heightInput = this.customHeightInput): void {
		if (widthInput && heightInput) {
			const width = parseInt(widthInput.value, 10);
			const height = parseInt(heightInput.value, 10);

			if (!Number.isNaN(width) && !Number.isNaN(height) && width > 0 && height > 0) {
				// Check pixel limit before applying (only if configured)
				if (this.isOverLimit(width, height)) {
					widthInput.classList.add("error");
					heightInput.classList.add("error");
					const errorMsg = `Exceeds limit (${this.maxPixels!.toLocaleString()} pixels)`;
					widthInput.setAttribute("title", errorMsg);
					heightInput.setAttribute("title", errorMsg);
					return;
				}

				// Clear error/warning state
				widthInput.classList.remove("error", "warning");
				heightInput.classList.remove("error", "warning");
				widthInput.setAttribute("title", "");
				heightInput.setAttribute("title", "");

				this.currentWidth = width;
				this.currentHeight = height;
				this.updateResolutionLabel();
				this.updateActiveStates();

				if (this.resolutionChangeCallback) {
					this.resolutionChangeCallback(width, height);
				}
			}
		}
	}

	private handleFpsSelect(fps: number): void {
		this.currentFps = fps;
		this.updateFpsLabel();
		this.updateActiveStates();
		this.closeAllPopups();

		if (this.fpsChangeCallback) {
			this.fpsChangeCallback(fps);
		}
	}

	private handleColorChange(color: string): void {
		this.currentBgColor = color;
		this.updateColorPreview();
		this.updateActiveStates();

		if (this.colorInput) {
			this.colorInput.value = color;
		}

		if (this.backgroundChangeCallback) {
			this.backgroundChangeCallback(color);
		}
	}

	private updateResolutionLabel(): void {
		if (this.resolutionLabel) {
			this.resolutionLabel.textContent = `${this.currentWidth} × ${this.currentHeight}`;
		}
	}

	private updateFpsLabel(): void {
		if (this.fpsLabel) {
			this.fpsLabel.textContent = `${this.currentFps} fps`;
		}
	}

	private updateColorPreview(): void {
		if (this.bgColorDot) {
			this.bgColorDot.style.background = this.currentBgColor;
		}
	}

	private updateActiveStates(): void {
		// Update resolution presets
		this.resolutionPopup?.querySelectorAll("[data-width]").forEach(item => {
			const el = item as HTMLElement;
			const width = parseInt(el.dataset["width"] || "0", 10);
			const height = parseInt(el.dataset["height"] || "0", 10);
			el.classList.toggle("active", width === this.currentWidth && height === this.currentHeight);
		});

		// Update FPS options
		this.fpsPopup?.querySelectorAll("[data-fps]").forEach(item => {
			const el = item as HTMLElement;
			const fps = parseInt(el.dataset["fps"] || "0", 10);
			el.classList.toggle("active", fps === this.currentFps);
		});

		// Update color swatches
		this.backgroundPopup?.querySelectorAll("[data-swatch-color]").forEach(swatch => {
			const el = swatch as HTMLElement;
			const color = el.dataset["swatchColor"] || "";
			el.classList.toggle("active", color.toLowerCase() === this.currentBgColor.toLowerCase());
		});
	}

	private renderVariablesList(): void {
		if (!this.variablesList || !this.variablesEmpty || !this.edit) return;

		const shotstackEdit = this.getShotstackEdit();
		if (!shotstackEdit) return;

		const fields = shotstackEdit.mergeFields.getAll();

		if (fields.length === 0) {
			this.variablesList.innerHTML = "";
			this.variablesList.style.display = "none";
			this.variablesEmpty.style.display = "block";
			return;
		}

		this.variablesEmpty.style.display = "none";
		this.variablesList.style.display = "block";
		this.variablesList.innerHTML = fields
			.map(
				(f: MergeField) => `
			<div class="ss-variable-item" data-var-name="${f.name}">
				<div class="ss-variable-item-header">
					<span class="ss-variable-name">{{ ${f.name} }}</span>
					<button class="ss-variable-delete" data-delete-var="${f.name}">×</button>
				</div>
				<input class="ss-variable-value" value="${f.defaultValue}" placeholder="Default value" data-var-input="${f.name}" />
			</div>
		`
			)
			.join("");

		// Add event listeners for value changes and delete buttons
		this.variablesList.querySelectorAll("[data-var-input]").forEach(input => {
			input.addEventListener("change", async e => {
				const el = e.target as HTMLInputElement;
				const name = el.dataset["varInput"];
				const ssEdit = this.getShotstackEdit();
				if (name && ssEdit) {
					// Validate URL if this is a src-type merge field
					if (ssEdit.isSrcMergeField(name)) {
						const validation = await validateAssetUrl(el.value);
						if (!validation.valid) {
							el.classList.add("error");
							el.title = validation.error || "Invalid URL";
							return;
						}
					}

					// Validate type compatibility against all bound properties
					const typeError = ssEdit.validateMergeFieldValue(name, el.value);
					if (typeError) {
						el.classList.add("error");
						el.title = typeError;
						return;
					}

					el.classList.remove("error");
					el.title = "";

					// Update the merge field value (resolve() handles canvas refresh)
					ssEdit.updateMergeFieldValueLive(name, el.value);
				}
			});
		});

		this.variablesList.querySelectorAll("[data-delete-var]").forEach(btn => {
			btn.addEventListener("click", async e => {
				e.stopPropagation();
				const el = e.target as HTMLElement;
				const name = el.dataset["deleteVar"];
				const ssEdit = this.getShotstackEdit();
				if (name && ssEdit) {
					await ssEdit.deleteMergeFieldGlobally(name);
					this.renderVariablesList();
				}
			});
		});
	}

	private showAddVariableForm(): void {
		if (!this.variablesAddForm || !this.variablesAddInput) return;

		this.variablesAddForm.hidden = false;
		if (this.variablesEmpty) {
			this.variablesEmpty.style.display = "none";
		}
		this.variablesAddInput.value = "";
		this.variablesAddInput.focus();
		this.variablesAddInput.select();
	}

	/** Dismiss the add-variable form without registering a field. */
	private cancelAddVariable(): void {
		if (!this.variablesAddForm || !this.variablesAddInput) return;

		this.variablesAddInput.value = "";
		this.variablesAddForm.hidden = true;
		// Restore empty-state visibility from current field list
		this.renderVariablesList();
		this.variablesPopup?.querySelector<HTMLButtonElement>('[data-action="add-variable"]')?.focus();
	}

	/** Register a new merge field from the in-app form; empty/whitespace is a no-op. */
	private commitAddVariable(): void {
		const ssEdit = this.getShotstackEdit();
		if (!ssEdit || !this.variablesAddInput) return;

		const name = this.variablesAddInput.value;
		if (!name || !name.trim()) {
			this.cancelAddVariable();
			return;
		}

		const sanitizedName = name.trim().toUpperCase().replace(/\s+/g, "_");
		ssEdit.mergeFields.register({ name: sanitizedName, defaultValue: "" });
		this.variablesAddInput.value = "";
		if (this.variablesAddForm) {
			this.variablesAddForm.hidden = true;
		}
		this.renderVariablesList();
		this.variablesPopup?.querySelector<HTMLButtonElement>('[data-action="add-variable"]')?.focus();
	}

	setResolution(width: number, height: number): void {
		this.currentWidth = Math.round(width);
		this.currentHeight = Math.round(height);
		this.updateResolutionLabel();
		this.updateActiveStates();
		this.updateConstraintWarning();

		if (this.customWidthInput) this.customWidthInput.value = String(this.currentWidth);
		if (this.customHeightInput) this.customHeightInput.value = String(this.currentHeight);
	}

	/** Update warning state for inputs when loaded resolution exceeds configured limit */
	private updateConstraintWarning(): void {
		const isOver = this.isOverLimit(this.currentWidth, this.currentHeight);

		if (isOver) {
			// Template loaded with over-limit resolution - show visual warning
			// Inputs remain editable so users can reduce to valid values
			this.customWidthInput?.classList.add("warning");
			this.customHeightInput?.classList.add("warning");
		} else {
			this.customWidthInput?.classList.remove("warning");
			this.customHeightInput?.classList.remove("warning");
		}
	}

	setFps(fps: number): void {
		this.currentFps = fps;
		this.updateFpsLabel();
		this.updateActiveStates();
	}

	setBackground(color: string): void {
		const hexColor = color.startsWith("#") ? color : `#${color}`;
		this.currentBgColor = hexColor;
		this.updateColorPreview();
		this.updateActiveStates();

		if (this.colorInput) {
			this.colorInput.value = hexColor;
		}
	}

	onResolutionChange(callback: ResolutionChangeCallback): void {
		this.resolutionChangeCallback = callback;
	}

	onFpsChange(callback: FpsChangeCallback): void {
		this.fpsChangeCallback = callback;
	}

	onBackgroundChange(callback: BackgroundChangeCallback): void {
		this.backgroundChangeCallback = callback;
	}

	dispose(): void {
		this.dragResult?.dispose();
		this.dragResult = null;

		if (this.clickOutsideHandler) {
			document.removeEventListener("click", this.clickOutsideHandler);
			this.clickOutsideHandler = null;
		}

		EDIT_SETTINGS_EVENTS.forEach(name => this.edit?.events.off(name, this.syncFromEdit));

		this.settingsMenu?.close();
		this.moreMenu?.close();
		this.settingsMenu = null;
		this.moreMenu = null;
		this.strip = null;
		this.sections.forEach(({ view }) => view?.dispose());
		this.sections = [];

		this.container?.remove();
		this.container = null;

		this.resolutionPopup = null;
		this.backgroundPopup = null;
		this.fpsPopup = null;
		this.variablesPopup = null;
		this.resolutionBtn = null;
		this.backgroundBtn = null;
		this.fpsBtn = null;
		this.variablesBtn = null;
		this.variablesList = null;
		this.variablesEmpty = null;
		this.resolutionLabel = null;
		this.fpsLabel = null;
		this.bgColorDot = null;
		this.customWidthInput = null;
		this.customHeightInput = null;
		this.colorInput = null;

		this.resolutionChangeCallback = null;
		this.fpsChangeCallback = null;
		this.backgroundChangeCallback = null;
	}
}
