import { EditEvent } from "@core/events/edit-events";
import { fromSerialized, MERGE_FIELD_PATTERN } from "@core/merge";
import type { PluginContext, StudioPlugin } from "@core/plugins";
import { validateAssetUrl } from "@core/shared/utils";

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

interface Panel {
	list: HTMLElement;
	empty: HTMLElement;
	form: HTMLElement;
	name: HTMLInputElement;
	add: HTMLButtonElement;
}

const fieldsOf = (edit: PluginContext["edit"]) => (edit.getEdit().merge ?? []).map(fromSerialized);

/** On a video or image clip, a switch that puts the clip's source in a merge field, and the URL that fills the field */
function addDynamicSource({ edit, on, unstable_actions: actions, unstable_areas: areas }: PluginContext): void {
	let parts: { toggle: HTMLInputElement; panel: HTMLElement; url: HTMLInputElement } | null = null;
	let clip: { clipId: string; find?: string } | null = null;

	const read = (trackIndex: number, clipIndex: number) => {
		const found = edit.getEdit({ includeIds: true }).timeline.tracks[trackIndex]?.clips[clipIndex];
		const src = found && "src" in found.asset ? String(found.asset.src) : "";
		const [, find] = src.match(/^\{\{\s*([A-Z_0-9]+)\s*\}\}$/i) ?? [];
		return found?.id ? { clipId: found.id, find } : null;
	};
	const valueOf = (find?: string) => fieldsOf(edit).find(({ name }) => name === find)?.defaultValue;
	const unique = (prefix: string) => {
		const taken = new Set(fieldsOf(edit).map(({ name }) => name));
		let count = 1;
		while (taken.has(`${prefix}_${count}`)) count += 1;
		return `${prefix}_${count}`;
	};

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
			: ["merge.bind", { clipId: shown.clipId, path: "asset.src", find: unique("MEDIA"), replace }];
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

/** Lists the edit's merge fields in the canvas toolbar, to add, change and remove, and puts a video or image clip's source in a field */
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
		}
	};
}
