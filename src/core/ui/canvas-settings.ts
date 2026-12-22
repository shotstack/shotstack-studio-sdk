import type { PluginContext } from "@core/plugins";

import { COLOR_SWATCHES, EDIT_SETTINGS_EVENTS, FPS_OPTIONS, RESOLUTION_PRESETS } from "./canvas-toolbar";

const option = (name: string, value: string, label: string, detail = ""): string =>
	`<label class="ss-canvas-settings-option"><input type="radio" name="${name}" value="${value}" /><span>${label}</span>${
		detail && `<span class="ss-canvas-settings-detail">${detail}</span>`
	}</label>`;

/** The edit's size, background and frame rate, as radio groups for a docked pane that holds nothing of the selection's */
export class CanvasSettings {
	/** A form, so each instance's radio names group on their own */
	readonly element = document.createElement("form");
	private readonly width: HTMLInputElement;
	private readonly height: HTMLInputElement;
	private readonly colour: HTMLInputElement;
	private readonly stops: ReadonlyArray<() => void>;

	constructor(
		private readonly context: PluginContext,
		commitSize: (width: HTMLInputElement, height: HTMLInputElement) => void
	) {
		this.element.className = "ss-canvas-settings";
		this.element.hidden = true;
		this.element.innerHTML = `
			<fieldset class="ss-canvas-settings-group">
				<legend>Size</legend>
				${RESOLUTION_PRESETS.map(preset => option("size", `${preset.width}x${preset.height}`, preset.label, preset.sublabel)).join("")}
				<div class="ss-canvas-settings-custom">
					<input type="number" class="ss-canvas-toolbar-custom-input" aria-label="Width" min="1" max="4096" />
					<span aria-hidden="true">×</span>
					<input type="number" class="ss-canvas-toolbar-custom-input" aria-label="Height" min="1" max="4096" />
				</div>
			</fieldset>
			<fieldset class="ss-canvas-settings-group">
				<legend>Background</legend>
				<div class="ss-canvas-settings-swatches">
					${COLOR_SWATCHES.map(color => `<input type="radio" class="ss-canvas-settings-swatch" name="background" value="${color}" aria-label="${color}" style="background: ${color}" />`).join("")}
					<input type="color" class="ss-canvas-settings-color" aria-label="Custom color" />
				</div>
			</fieldset>
			<fieldset class="ss-canvas-settings-group">
				<legend>Frame rate</legend>
				${FPS_OPTIONS.map(fps => option("fps", String(fps), `${fps} fps`)).join("")}
			</fieldset>`;
		[this.width, this.height] = this.element.querySelectorAll<HTMLInputElement>('input[type="number"]');
		this.colour = this.element.querySelector<HTMLInputElement>('input[type="color"]')!;

		// A radio changes only when it becomes checked, and the colour field only once a pick is made, so each choice is one history entry
		this.element.addEventListener("change", ({ target }) => {
			const input = target as HTMLInputElement;
			if (input.type === "number") commitSize(this.width, this.height);
			else if (input.name === "size") {
				const [width, height] = input.value.split("x").map(Number);
				context.edit.setOutputSize(width, height);
			} else if (input.name === "fps") context.edit.setOutputFps(Number(input.value));
			else context.edit.setTimelineBackground(input.value);
		});
		// A phone keyboard's Go submits the form, which would reload the page
		this.element.addEventListener("submit", e => e.preventDefault());
		this.stops = EDIT_SETTINGS_EVENTS.map(name => context.on(name, this.sync));
		this.sync();
	}

	dispose(): void {
		this.stops.forEach(stop => stop());
		this.element.remove();
	}

	private readonly sync = (): void => {
		const { edit } = this.context;
		const width = String(Math.round(edit.getOutputSize().width));
		const height = String(Math.round(edit.getOutputSize().height));
		this.check("size", `${width}x${height}`);
		this.width.value = width;
		this.height.value = height;
		const background = edit.getTimelineBackground();
		const hex = background.startsWith("#") ? background : `#${background}`;
		this.check("background", hex);
		this.colour.value = hex;
		try {
			this.check("fps", String(edit.getOutputFps()));
		} catch {
			// Before edit.load(), an edit that cannot resolve throws here; load() throws the same error.
		}
	};

	private check(name: string, value: string): void {
		for (const radio of this.element.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) {
			radio.checked = radio.value.toLowerCase() === value.toLowerCase();
		}
	}
}
