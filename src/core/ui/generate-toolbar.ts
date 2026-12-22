import { EditEvent } from "@core/events/edit-events";
import { missingGenerationOptions, reconcileGenerationOptions, type GenerationModelDefinition } from "@core/generation/model-catalogue";
import { canCarryPrompt, GENERATION_TYPE, promptProperty } from "@core/shared/ai-asset-utils";
import { same } from "@core/transactions";
import { AssetSchema } from "@schemas";
import { injectShotstackStyles } from "@styles/inject";

import { BaseToolbar, TOOLBAR_ICONS } from "./base-toolbar";

const PROMPT_DEBOUNCE_MS = 300;

const record = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const canCarryModel = (type: string): boolean =>
	AssetSchema.options.some(schema => "model" in schema.shape && schema.shape.type.safeParse(type).success);

const modelLabelText = (
	models: readonly GenerationModelDefinition[] | undefined,
	selected: string | undefined,
	selectedModel: GenerationModelDefinition | undefined
): string => {
	if (models === undefined) return "";
	if (selectedModel) return selectedModel.name || selectedModel.model;
	if (selected) return `${selected} (Unavailable)`;
	return models.length === 0 ? "No models available" : "Select model";
};

export class GenerateToolbar extends BaseToolbar {
	private promptInput: HTMLInputElement | null = null;
	private generateBtn: HTMLButtonElement | null = null;
	private generateError: HTMLElement | null = null;
	private generateNote: HTMLElement | null = null;
	private generateNoteAction: HTMLButtonElement | null = null;
	private generateGroup: HTMLElement | null = null;
	private modelBtn: HTMLButtonElement | null = null;
	private modelLabel: HTMLElement | null = null;
	private modelPopup: HTMLElement | null = null;
	private optionsBtn: HTMLButtonElement | null = null;
	private generationUnsubscribers: (() => void)[] = [];
	private abortController: AbortController | null = null;
	/** The prompt sent last, until its write is over */
	private sending: { clipId: string; prompt: string } | null = null;

	override mount(parent: HTMLElement): void {
		injectShotstackStyles();

		this.container = document.createElement("div");
		this.container.className = "ss-generate-toolbar";

		this.container.innerHTML = `
			<div class="ss-toolbar-mode-toggle" data-mode="generate" data-generative>
				<button class="ss-toolbar-mode-btn" data-mode="asset" title="Asset properties (\`)">
					<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
						<rect x="2" y="2" width="12" height="12" rx="1.5"/>
						<path d="M2 6h12M6 6v8"/>
					</svg>
				</button>
				<button class="ss-toolbar-mode-btn" data-mode="clip" title="Clip timing (\`)">
					<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
						<circle cx="8" cy="8" r="6"/>
						<path d="M8 5v3l2 2"/>
					</svg>
				</button>
				<button class="ss-toolbar-mode-btn active" data-mode="generate" title="Generate (\`)">
					<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
						<path d="M8 2.5l1.3 3.2 3.2 1.3-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z"/>
					</svg>
				</button>
				<span class="ss-toolbar-mode-indicator"></span>
			</div>
			<div class="ss-toolbar-mode-divider"></div>

			<input class="ss-ai-prompt-input" data-prompt-input type="text" spellcheck="false"
				placeholder="Describe what to generate…"
				title="Describe what to generate. Use {{ FIELD_NAME }} for merge fields." />
			<div class="ss-ai-picker-wrap">
				<button class="ss-media-toolbar-btn ss-ai-picker" data-model-picker type="button" aria-haspopup="menu">
					<span data-model-label>Select model</span>
					<svg class="chevron" viewBox="0 0 12 12">${TOOLBAR_ICONS.chevron}</svg>
				</button>
				<div class="ss-media-toolbar-popup ss-ai-model-popup" data-model-popup role="menu"></div>
			</div>
			<button class="ss-media-toolbar-btn ss-ai-picker" data-options-picker type="button">Options</button>
			<div class="ss-ai-generate-group" data-generate-group>
				<button class="ss-media-toolbar-btn ss-ai-generate-btn" data-action="generate">
					<span data-generate-label>Generate</span>
				</button>
				<span class="ss-ai-note" data-generate-note hidden>Generates on render</span>
				<button type="button" class="ss-ai-note ss-ai-note--action" data-generate-note-action hidden></button>
			</div>
			<span class="ss-ai-error" data-generate-error hidden></span>
		`;

		parent.insertBefore(this.container, parent.firstChild);

		this.promptInput = this.container.querySelector("[data-prompt-input]");
		this.generateBtn = this.container.querySelector("[data-action='generate']");
		this.generateError = this.container.querySelector("[data-generate-error]");
		this.generateNote = this.container.querySelector("[data-generate-note]");
		this.generateNoteAction = this.container.querySelector("[data-generate-note-action]");
		this.generateGroup = this.container.querySelector("[data-generate-group]");
		this.modelBtn = this.container.querySelector("[data-model-picker]");
		this.modelLabel = this.container.querySelector("[data-model-label]");
		this.modelPopup = this.container.querySelector("[data-model-popup]");
		this.optionsBtn = this.container.querySelector("[data-options-picker]");

		this.setupEventListeners();
		this.subscribeToEditState();
		this.setupOutsideClickHandler();
		this.enableDrag();
		this.appendDeleteButton();
	}

	private setupEventListeners(): void {
		this.abortController?.abort();
		this.abortController = new AbortController();
		const { signal } = this.abortController;

		this.promptInput?.addEventListener(
			"input",
			() => {
				const prompt = this.promptInput?.value ?? "";
				this.debounceTextEdit(prompt, clipId => this.writePrompt(clipId, prompt), PROMPT_DEBOUNCE_MS);
				this.syncState();
			},
			{ signal }
		);

		// Whoever takes the focus away reads the edit next, or takes the bar down
		this.promptInput?.addEventListener("blur", () => this.flushTextEdit(), { signal });

		// Enter is the only way to generate without leaving the keyboard, so the pending
		// prompt has to land on the clip first or the run would use the previous value.
		this.promptInput?.addEventListener(
			"keydown",
			e => {
				if (e.key !== "Enter") return;
				e.preventDefault();
				const written = this.commitPrompt();
				// In the sheet Return is how a phone's keyboard is put away, and Generate has its own button
				if (this.inPanel) this.promptInput?.blur();
				else if (written) this.requestGeneration();
			},
			{ signal }
		);

		this.generateBtn?.addEventListener(
			"click",
			e => {
				e.stopPropagation();
				if (this.commitPrompt()) this.requestGeneration();
			},
			{ signal }
		);

		this.modelBtn?.addEventListener(
			"click",
			e => {
				e.stopPropagation();
				if (this.inPanel) this.showModels(!this.isPopupOpen(this.modelPopup));
				else this.togglePopup(this.modelPopup);
			},
			{ signal }
		);
		this.optionsBtn?.addEventListener(
			"click",
			e => {
				e.stopPropagation();
				const clipId = this.getSelectedClipId();
				if (!clipId) return;
				this.closeAllPopups();
				this.context.unstable_generation.openSettings(clipId);
			},
			{ signal }
		);
		this.generateNoteAction?.addEventListener(
			"click",
			e => {
				e.stopPropagation();
				const clipId = this.getSelectedClipId();
				if (clipId) this.context.unstable_generation.status(clipId)?.onActivate?.();
			},
			{ signal }
		);
	}

	private requestGeneration(): void {
		const asset = record(this.getSelectedClip()?.asset);
		const type = GENERATION_TYPE[String(asset["type"])];
		const model = type ? this.context.unstable_generation.models(type)?.find(entry => entry.model === asset["model"]) : undefined;
		if (model && missingGenerationOptions(model, record(asset["options"])).length > 0) return;
		const clipId = this.getSelectedClipId();
		if (!clipId) return;
		if ((this.promptInput?.value ?? "").trim() === "") return;
		if (this.context.unstable_generation.clipState(clipId)?.status === "generating") return;
		const status = this.context.unstable_generation.status(clipId);
		if (status?.pending || status?.tone === "error") return;
		// A generation failure surfaces as clip state; a rejection means the clip could not be
		// generated at all — no handler registered, or nothing on the asset to generate from.
		this.edit.generateClip(clipId).catch((error: unknown) => {
			console.warn(`Generate: ${error instanceof Error ? error.message : String(error)}`);
		});
	}

	private subscribeToEditState(): void {
		// mount() can run more than once on an instance; never stack listeners.
		if (this.generationUnsubscribers.length > 0) return;
		this.generationUnsubscribers.push(
			this.context.unstable_generation.on(clipId => {
				if (clipId === undefined || clipId === this.getSelectedClipId()) this.syncState();
			})
		);

		const onEditChanged = ({ source }: { source: string }): void => {
			// Text still waiting would land after an undo or redo as a new edit, which clears the redo
			if (/^(undo|redo):/.test(source)) this.cancelTextEdit();
			this.syncState();
		};
		this.edit.events.on(EditEvent.EditChanged, onEditChanged);
		this.generationUnsubscribers.push(() => this.edit.events.off(EditEvent.EditChanged, onEditChanged));
	}

	/** Sends the prompt in the field ahead of a generation, which would read the old one. Returns false when the action refused it, which leaves out a transaction hook's veto. */
	private commitPrompt(): boolean {
		this.takeOverTextEdit();
		const clipId = this.getSelectedClipId();
		const asset = this.getSelectedClip()?.asset;
		if (!clipId || !asset) return false;
		const prompt = this.promptInput?.value ?? "";
		// A plugin can lock a prompt that is still there to generate from, or hold one sent as the field let go
		return prompt === this.getWrittenText(promptProperty(asset)) || same(this.sending, { clipId, prompt }) || this.writePrompt(clipId, prompt);
	}

	private writePrompt(clipId: string, template: string): boolean {
		const asset = this.context.edit.getClipById(clipId)?.asset;
		// Clearing the field isn't refused, as a new prompt usually follows. The clip can't be without one, so it keeps its own.
		if (!asset || template.trim() === "") return false;
		const sending = { clipId, prompt: template };
		this.sending = sending;
		return this.send("clip.template", { clipId, path: `asset.${promptProperty(asset)}`, template }, () => {
			if (this.sending === sending) this.sending = null;
		});
	}

	private selectModel(model: GenerationModelDefinition): void {
		const rawAsset = record(this.getSelectedDocumentClip()?.asset);
		const resolvedAsset = record(this.getSelectedClip()?.asset);
		const options = reconcileGenerationOptions(model, record(rawAsset["options"]), record(resolvedAsset["options"]));
		if (
			this.context.unstable_generation.hasSettings() &&
			model.optionNames.includes("imageUrls") &&
			rawAsset["type"] === "image" &&
			typeof rawAsset["src"] === "string" &&
			rawAsset["src"].trim() &&
			(options["imageUrls"] === undefined || (Array.isArray(options["imageUrls"]) && options["imageUrls"].length === 0))
		) {
			options["imageUrls"] = [rawAsset["src"]];
		}
		this.edit.updateClip(this.selectedTrackIdx, this.selectedClipIdx, { asset: { model: model.model, options } } as never);
		this.showModels(false);
	}

	showModels(open: boolean): void {
		this.modelPopup?.classList.toggle("visible", open);
		if (this.inPanel) this.modelBtn?.setAttribute("aria-expanded", String(open));
		else this.modelBtn?.removeAttribute("aria-expanded");
		// A landscape phone's short sheet would open the list below its fold
		if (open && this.inPanel) this.modelPopup?.scrollIntoView({ block: "nearest" });
	}

	private renderModelPopup(models: readonly GenerationModelDefinition[], selected: string | undefined): void {
		if (!this.modelPopup) return;
		this.modelPopup.replaceChildren();
		for (const model of models) {
			const button = document.createElement("button");
			button.type = "button";
			button.className = "ss-media-toolbar-popup-item";
			button.dataset["modelValue"] = model.model;
			button.textContent = model.name || model.model;
			button.classList.toggle("active", model.model === selected);
			button.addEventListener("click", () => this.selectModel(model));
			this.modelPopup.appendChild(button);
		}
	}

	private syncMissingOptions(model: GenerationModelDefinition | undefined, values: Record<string, unknown>): readonly string[] {
		const missing = model ? missingGenerationOptions(model, values) : [];
		this.optionsBtn?.classList.toggle("has-error", missing.length > 0);
		if (this.optionsBtn) this.optionsBtn.title = missing.length > 0 ? `Missing: ${missing.join(", ")}` : "Generation settings";
		return missing;
	}

	private syncCatalogueControls(asset: Record<string, unknown>): readonly string[] {
		const type = typeof asset["type"] === "string" && canCarryModel(asset["type"]) ? GENERATION_TYPE[asset["type"]] : undefined;
		const models = type ? this.context.unstable_generation.models(type) : undefined;
		const selected = typeof asset["model"] === "string" ? asset["model"] : undefined;
		const selectedModel = models?.find(model => model.model === selected);

		if (this.modelBtn) {
			// The panel's list is a disclosure of plain buttons, not a menu with arrow keys
			if (this.inPanel) this.modelBtn.removeAttribute("aria-haspopup");
			else this.modelBtn.setAttribute("aria-haspopup", "menu");
			this.modelPopup?.setAttribute("role", this.inPanel ? "group" : "menu");
			this.modelBtn.hidden = models === undefined;
			this.modelBtn.disabled = models?.length === 0;
			this.modelBtn.classList.toggle("is-unavailable", selected !== undefined && selectedModel === undefined);
		}
		if (this.modelLabel) this.modelLabel.textContent = modelLabelText(models, selected, selectedModel);
		this.renderModelPopup(models ?? [], selected);

		if (this.optionsBtn) {
			this.optionsBtn.hidden = models === undefined || models.length === 0 || !this.context.unstable_generation.hasSettings();
			this.optionsBtn.disabled = selectedModel === undefined;
		}
		return this.syncMissingOptions(selectedModel, record(asset["options"]));
	}

	protected override syncState(): void {
		const clip = this.getSelectedClip();
		const asset = clip?.asset;
		if (!canCarryPrompt(asset) || !this.generateBtn) return;
		if (this.promptInput) this.promptInput.value = this.getWrittenText(promptProperty(asset));

		const missing = this.syncCatalogueControls(record(asset));
		const hasGenerator = this.context.unstable_generation.hasGenerator();
		this.generateBtn.hidden = !hasGenerator;
		const status = hasGenerator ? this.context.unstable_generation.status(this.getSelectedClipId() ?? "") : undefined;
		this.generateGroup?.classList.toggle("has-status", status !== undefined);
		if (this.generateNote && this.generateNoteAction) {
			const actionable = status?.onActivate !== undefined;
			if (!hasGenerator) {
				this.generateNote.textContent = "Generates on render";
				this.generateNote.title = "Rendering generates this from the prompt. Register an asset generator to preview it here.";
				delete this.generateNote.dataset["tone"];
			} else if (status) {
				const target = actionable ? this.generateNoteAction : this.generateNote;
				target.textContent = status.text;
				target.dataset["tone"] = status.tone ?? "neutral";
				target.removeAttribute("title");
			}
			for (const [element, shown] of [
				[this.generateNote, !hasGenerator || (status !== undefined && !actionable)],
				[this.generateNoteAction, actionable]
			] as const) {
				if (!shown) {
					element.textContent = "";
					delete element.dataset["tone"];
					element.removeAttribute("title");
				}
				element.hidden = !shown;
			}
		}
		if (!hasGenerator) {
			if (this.generateError) this.generateError.hidden = true;
			return;
		}

		const clipId = this.getSelectedClipId();
		const state = clipId ? this.context.unstable_generation.clipState(clipId) : undefined;
		const generating = state?.status === "generating";
		const hasPrompt = (this.promptInput?.value ?? "").trim() !== "";
		const label = this.generateBtn.querySelector("[data-generate-label]");
		const blocked = status?.pending || status?.tone === "error";
		this.generateBtn.disabled = generating || !hasPrompt || missing.length > 0 || blocked;
		this.generateBtn.classList.toggle("is-generating", generating);
		if (label) {
			if (generating) label.textContent = "Generating…";
			else if (state?.status === "failed") label.textContent = "Retry";
			else label.textContent = "Generate";
		}
		if (this.generateError) {
			const message = state?.status === "failed" ? (state.error ?? "Generation failed") : "";
			this.generateError.textContent = message;
			this.generateError.hidden = message === "";
		}
	}

	protected override getPopupList(): (HTMLElement | null)[] {
		return [this.modelPopup];
	}

	override hide(): void {
		super.hide();
		// Closing popups does nothing in the panel, so the list would still be open for the next clip
		this.showModels(false);
	}

	override dispose(): void {
		this.abortController?.abort();
		this.abortController = null;

		for (const off of this.generationUnsubscribers) off();
		this.generationUnsubscribers = [];

		super.dispose();

		this.promptInput = null;
		this.generateBtn = null;
		this.generateError = null;
		this.generateNote = null;
		this.generateNoteAction = null;
		this.generateGroup = null;
		this.modelBtn = null;
		this.modelLabel = null;
		this.modelPopup = null;
		this.optionsBtn = null;
	}
}
