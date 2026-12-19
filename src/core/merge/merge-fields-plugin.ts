import { EditEvent } from "@core/events/edit-events";
import { fromSerialized, MERGE_FIELD_PATTERN } from "@core/merge";
import type { StudioPlugin } from "@core/plugins";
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

interface Panel {
	list: HTMLElement;
	empty: HTMLElement;
	form: HTMLElement;
	name: HTMLInputElement;
	add: HTMLButtonElement;
}

/** Lists the edit's merge fields in the canvas toolbar, to add, change and remove */
export function mergeFields(): StudioPlugin {
	return {
		name: "merge-fields",
		setup: ({ edit, on, unstable_actions: actions, unstable_areas: areas }) => {
			let panel: Panel | null = null;
			let open = false;
			let listed = "";

			const fields = () => (edit.getEdit().merge ?? []).map(fromSerialized);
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
		}
	};
}
