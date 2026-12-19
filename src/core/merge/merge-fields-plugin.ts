import { EditEvent } from "@core/events/edit-events";
import { fromSerialized, MERGE_FIELD_PATTERN } from "@core/merge";
import type { PluginContext, PluginEdit, StudioPlugin } from "@core/plugins";
import { getNestedValue, validateAssetUrl } from "@core/shared/utils";
import { MergeFieldLabel } from "@core/ui/primitives/MergeFieldLabel";

const ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 5H9a2 2 0 0 0-2 2v2c0 1-.6 3-3 3 1 0 3 .6 3 3v2a2 2 0 0 0 2 2h.5m5-14h.5a2 2 0 0 1 2 2v2c0 1 .6 3 3 3-1 0-3 .6-3 3v2a2 2 0 0 1-2 2h-.5"/></svg>`;

const PANEL = `
	<div class="ss-canvas-toolbar-popup-header ss-variables-header">
		<span>Merge Fields</span>
		<button class="ss-variables-add-btn" type="button" aria-label="Add merge field">+</button>
	</div>
	<div class="ss-variables-add-form" hidden>
		<input class="ss-variable-value ss-variables-add-input" type="text" placeholder="Variable name" autocomplete="off" spellcheck="false" />
		<div class="ss-variables-add-actions">
			<button type="button" class="ss-variables-add-confirm">Add</button>
			<button type="button" class="ss-variables-add-cancel">Cancel</button>
		</div>
	</div>
	<div class="ss-variables-list"></div>
	<div class="ss-variables-empty">No merge fields defined</div>
`;

const ROW = `
	<div class="ss-variable-item-header">
		<span class="ss-variable-name"></span>
		<button class="ss-variable-delete" type="button">×</button>
	</div>
	<input class="ss-variable-value" placeholder="Default value" />
`;

const MORE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>`;

const DYNAMIC_SOURCE = `
	<div class="ss-advanced-option">
		<span class="ss-advanced-label">Dynamic Source</span>
		<label class="ss-toggle">
			<input type="checkbox" aria-label="Dynamic Source" />
			<span class="ss-toggle-slider"></span>
		</label>
	</div>
	<div class="ss-dynamic-panel">
		<input type="text" class="ss-dynamic-input" placeholder="Enter default URL..." />
	</div>
`;

/** The fields a label binds, by property: the prefix of a field the label makes, and the value the property renders at unset */
const LABELLED: Record<string, [prefix: string, unset: string]> = {
	start: ["START", "0"],
	length: ["LENGTH", "0"],
	scale: ["SCALE", "1"],
	opacity: ["MEDIA_OPACITY", "1"],
	"asset.volume": ["MEDIA_VOLUME", "1"],
	"asset.font.color": ["TEXT_FONT_COLOR", "#ffffff"],
	"asset.font.opacity": ["TEXT_FONT_OPACITY", "1"],
	"asset.font.background": ["TEXT_HIGHLIGHT", "#FFFF00"],
	"asset.border.width": ["TEXT_BORDER_WIDTH", "0"],
	"asset.border.color": ["TEXT_BORDER_COLOR", "#000000"],
	"asset.border.radius": ["TEXT_BORDER_RADIUS", "0"],
	"asset.padding.top": ["TEXT_PADDING_TOP", "0"],
	"asset.padding.right": ["TEXT_PADDING_RIGHT", "0"],
	"asset.padding.bottom": ["TEXT_PADDING_BOTTOM", "0"],
	"asset.padding.left": ["TEXT_PADDING_LEFT", "0"],
	"asset.shadow.offsetX": ["TEXT_SHADOW_X", "0"],
	"asset.shadow.offsetY": ["TEXT_SHADOW_Y", "0"],
	"asset.shadow.color": ["TEXT_SHADOW_COLOR", "#000000"],
	"asset.style.letterSpacing": ["TEXT_LETTER_SPACING", "0"],
	"asset.style.wordSpacing": ["TEXT_WORD_SPACING", "0"],
	"asset.style.lineHeight": ["TEXT_LINE_HEIGHT", "1.2"]
};

interface Panel {
	list: HTMLElement;
	empty: HTMLElement;
	form: HTMLElement;
	name: HTMLInputElement;
	add: HTMLButtonElement;
}

const fieldsOf = (edit: PluginEdit) => (edit.getEdit().merge ?? []).map(fromSerialized);
/** The clip as the edit saves it, with its id and the placeholders of the fields it holds */
const savedClip = (edit: PluginEdit, trackIndex: number, clipIndex: number) =>
	edit.getEdit({ includeIds: true }).timeline.tracks[trackIndex]?.clips[clipIndex];
/** The field a property holds whole */
const heldField = (value: unknown) => (typeof value === "string" ? /^\{\{\s*([A-Z_0-9]+)\s*\}\}$/i.exec(value)?.[1] : undefined);
const uniqueName = (edit: PluginEdit, prefix: string) => {
	const taken = new Set(fieldsOf(edit).map(({ name }) => name));
	let count = 1;
	while (taken.has(`${prefix}_${count}`)) count += 1;
	return `${prefix}_${count}`;
};

/** On a video or image clip, a switch that puts the clip's source in a merge field, and the URL that fills the field */
function addDynamicSource({ edit, on, unstable_actions: actions, unstable_areas: areas }: PluginContext): void {
	let parts: { toggle: HTMLInputElement; panel: HTMLElement; url: HTMLInputElement } | null = null;
	let clip: { clipId: string; find?: string } | null = null;

	const read = (trackIndex: number, clipIndex: number) => {
		const found = savedClip(edit, trackIndex, clipIndex);
		return found?.id ? { clipId: found.id, find: heldField("src" in found.asset ? found.asset.src : undefined) } : null;
	};
	const valueOf = (find?: string) => fieldsOf(edit).find(({ name }) => name === find)?.defaultValue;

	const sync = () => {
		if (!parts) return;
		const { toggle, panel, url } = parts;
		toggle.checked = Boolean(clip?.find);
		panel.style.display = toggle.checked ? "block" : "none";
		if (url === document.activeElement) return;
		url.value = valueOf(clip?.find) ?? "";
		url.classList.remove("error");
		url.title = "";
	};
	const byId = (clipId?: string) => {
		const at = clipId && edit.getClipPositionById(clipId);
		return at ? read(at.trackIndex, at.clipIndex) : null;
	};

	// A click on another clip selects it before the input's blur, which applies the URL typed for this one
	const leave = () => parts?.url.blur();

	const apply = async () => {
		const shown = clip;
		const url = parts?.url;
		const replace = url?.value.trim();
		if (!shown || !url || !replace || valueOf(shown.find) === replace) return;
		const check = await validateAssetUrl(replace);
		const [name, payload] = shown.find
			? ["merge.set", { find: shown.find, replace }]
			: ["merge.bind", { clipId: shown.clipId, path: "asset.src", find: uniqueName(edit, "MEDIA"), replace }];
		const reason = check.valid ? actions.can(name, payload) : (check.error ?? "Invalid URL");
		if (clip?.clipId === shown.clipId) {
			url.classList.toggle("error", Boolean(reason));
			url.title = reason || "";
		}
		if (!reason) await actions.run(name, payload);
	};

	areas.add("sections", {
		id: "advanced",
		label: "Advanced",
		icon: MORE,
		types: ["video", "image"],
		mount: parent => {
			parent.insertAdjacentHTML("beforeend", DYNAMIC_SOURCE);
			const toggle = parent.querySelector<HTMLInputElement>(".ss-toggle input")!;
			const panel = parent.querySelector<HTMLElement>(".ss-dynamic-panel")!;
			const url = parent.querySelector<HTMLInputElement>(".ss-dynamic-input")!;
			toggle.addEventListener("change", () => {
				panel.style.display = toggle.checked ? "block" : "none";
				if (toggle.checked) url.focus();
				else if (clip?.find) actions.run("merge.unbind", { clipId: clip.clipId, path: "asset.src" });
			});
			url.addEventListener("keydown", ({ key }) => {
				// Enter applies through the blur, which runs once however the field is left
				if (key === "Enter" || key === "Escape") url.blur();
			});
			url.addEventListener("blur", apply);
			parts = { toggle, panel, url };
		},
		show: (trackIndex, clipIndex) => {
			const next = read(trackIndex, clipIndex);
			if (next?.clipId !== clip?.clipId) leave();
			clip = next;
			sync();
		},
		hide: () => {
			leave();
			clip = null;
		},
		dispose: () => {
			parts = null;
			clip = null;
		}
	});
	on(EditEvent.EditChanged, () => {
		if (!clip) return;
		clip = byId(clip.clipId);
		sync();
	});
}

/** On each of our fields a merge field can hold, a label that binds the property to a field, makes a field at its value, or clears it */
function addFieldLabels({ edit, on, unstable_actions: actions, unstable_areas: areas }: PluginContext): void {
	const shown = new Set<() => void>();
	areas.add("fields", {
		id: "labels",
		paths: Object.keys(LABELLED),
		decorate: path => {
			const [prefix, unset] = LABELLED[path]!;
			const label = new MergeFieldLabel({ label: "", propertyPath: path, namePrefix: prefix });
			let clipId = "";
			const at = () => edit.getClipPositionById(clipId);
			const value = () => {
				const where = at();
				return where ? getNestedValue(edit.getClip(where.trackIndex, where.clipIndex), path) : undefined;
			};
			const sync = () => {
				const where = at();
				const held = where ? heldField(getNestedValue(savedClip(edit, where.trackIndex, where.clipIndex), path)) : undefined;
				const all = fieldsOf(edit);
				const takes = all.filter(({ name }) => !actions.can("merge.bind", { clipId, path, find: name }));
				label.setEnabled(!Array.isArray(value()), "Remove keyframes before using a merge field");
				label.setFields(all, new Set(takes.map(({ name }) => name)));
				label.setState(Boolean(held), held);
			};
			label.onBind(name =>
				actions.run(
					"merge.bind",
					fieldsOf(edit).some(field => field.name === name)
						? { clipId, path, find: name }
						: { clipId, path, find: uniqueName(edit, prefix), replace: String(value() ?? unset) }
				)
			);
			label.onClear(() => actions.run("merge.unbind", { clipId, path }));
			return {
				mount: slot => label.mount(slot),
				show: (trackIndex, clipIndex) => {
					clipId = savedClip(edit, trackIndex, clipIndex)?.id ?? "";
					shown.add(sync);
					sync();
				},
				hide: () => shown.delete(sync),
				dispose: () => {
					shown.delete(sync);
					label.dispose();
				}
			};
		}
	});
	on(EditEvent.EditChanged, () => shown.forEach(sync => sync()));
}

/**
 * Lists the edit's merge fields in the canvas toolbar, to add, change and remove. Labels each of our fields a field can hold,
 * suggests fields while typing `{{` in a text, and puts a video or image clip's source in a field.
 */
export function mergeFields(): StudioPlugin {
	return {
		name: "merge-fields",
		setup: context => {
			const { edit, on, unstable_actions: actions, unstable_areas: areas } = context;
			let panel: Panel | null = null;
			let open = false;
			let listed = "";

			const fields = () => fieldsOf(edit);
			const isSource = (name: string) =>
				edit
					.getEdit()
					.timeline.tracks.flatMap(({ clips }) => clips)
					.some(({ asset }) => "src" in asset && [...String(asset.src).matchAll(MERGE_FIELD_PATTERN)].some(([, found]) => found === name));

			const row = (name: string): HTMLElement => {
				const item = document.createElement("div");
				item.className = "ss-variable-item";
				item.innerHTML = ROW;
				item.querySelector(".ss-variable-name")!.textContent = `{{ ${name} }}`;
				const remove = item.querySelector("button")!;
				remove.setAttribute("aria-label", `Remove {{ ${name} }}`);
				remove.addEventListener("click", () => actions.run("merge.remove", { find: name }));
				const input = item.querySelector("input")!;
				input.addEventListener("change", async () => {
					const replace = input.value;
					const url = isSource(name) ? await validateAssetUrl(replace) : undefined;
					const reason = url && !url.valid ? (url.error ?? "Invalid URL") : actions.can("merge.set", { find: name, replace });
					input.classList.toggle("error", Boolean(reason));
					input.title = reason || "";
					if (reason) return;
					await actions.run("merge.set", { find: name, replace });
					// A plugin can refuse the change
					input.value = fields().find(field => field.name === name)?.defaultValue ?? replace;
				});
				return item;
			};

			const render = () => {
				if (!panel) return;
				const { list, empty, form } = panel;
				const all = fields();
				const names = JSON.stringify(all.map(({ name }) => name));
				if (names !== listed) {
					listed = names;
					list.replaceChildren(...all.map(({ name }) => row(name)));
				}
				all.forEach(({ defaultValue }, at) => {
					const input = list.children[at]!.querySelector("input")!;
					if (input === document.activeElement) return;
					input.value = defaultValue;
					input.classList.remove("error");
					input.title = "";
				});
				list.style.display = all.length ? "block" : "none";
				empty.style.display = all.length || !form.hidden ? "none" : "block";
			};

			const closeForm = () => {
				if (!panel) return;
				panel.name.value = "";
				panel.form.hidden = true;
				render();
				panel.add.focus();
			};

			const addField = async () => {
				const name = panel?.name.value.trim().toUpperCase().replace(/\s+/g, "_");
				closeForm();
				if (name && !fields().some(field => field.name === name)) await actions.run("merge.set", { find: name, replace: "" });
			};

			areas.add("canvas.settings", {
				id: "variables",
				label: "Merge Fields",
				icon: ICON,
				mount: parent => {
					parent.classList.add("ss-canvas-toolbar-popup--variables");
					parent.insertAdjacentHTML("beforeend", PANEL);
					// A removed row can leave before its click reaches the toolbar, which reads a detached target as a click outside
					parent.addEventListener("click", event => event.stopPropagation());
					const part = <Element extends HTMLElement>(selector: string) => parent.querySelector<Element>(selector)!;
					const current: Panel = {
						list: part(".ss-variables-list"),
						empty: part(".ss-variables-empty"),
						form: part(".ss-variables-add-form"),
						name: part(".ss-variables-add-input"),
						add: part(".ss-variables-add-btn")
					};
					current.add.addEventListener("click", () => {
						current.form.hidden = false;
						current.empty.style.display = "none";
						current.name.focus();
					});
					part(".ss-variables-add-confirm").addEventListener("click", addField);
					part(".ss-variables-add-cancel").addEventListener("click", closeForm);
					current.name.addEventListener("keydown", event => {
						if (event.isComposing) return;
						if (event.key === "Enter") addField();
						if (event.key === "Escape") closeForm();
					});
					panel = current;
					listed = "";
				},
				show: () => {
					open = true;
					render();
				},
				hide: () => {
					open = false;
				},
				dispose: () => {
					panel = null;
					open = false;
				}
			});
			on(EditEvent.EditChanged, () => {
				if (open) render();
			});
			addDynamicSource(context);
			addFieldLabels(context);
			areas.add("completions", {
				id: "fields",
				trigger: /\{\{\s*([A-Z_0-9]*)$/i,
				suggest: query =>
					fields()
						.filter(({ name }) => name.toUpperCase().includes(query.toUpperCase()))
						.map(({ name, defaultValue }) => ({ text: `{{ ${name} }}`, detail: defaultValue }))
			});
		}
	};
}
