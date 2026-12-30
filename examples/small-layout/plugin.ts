import type { StudioPlugin } from "@shotstack/shotstack-studio";

/** Offers a button and a panel, and leaves it to the layout where they go. */
const colour: StudioPlugin = {
	name: "acme-colour",
	setup({ actions, edit, on, panels }) {
		actions.add<{ clipIds: string[] }>("acme-colour.greyscale", {
			button: {
				label: "Black and white",
				icon: `<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18z" /><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" /></svg>`,
				for: "clip"
			},
			run({ clipIds }) {
				// One undo step, however many clips are selected
				const change = actions.beginTransaction();
				clipIds.forEach(id => change.update(id, { filter: edit.getClipById(id)?.filter === "greyscale" ? "none" : "greyscale" }));
				return change.commit();
			}
		});

		panels.add({
			id: "background",
			title: "Background",
			icon: `<svg viewBox="0 0 24 24"><path d="M12 3s7 7.6 7 11.5a7 7 0 0 1-14 0C5 10.6 12 3 12 3z" /></svg>`,
			for: "project",
			mount(container, { signal }) {
				container.insertAdjacentHTML("beforeend", `<label>Colour <input type="color"></label>`);
				const input = container.querySelector("input")!;
				const show = () => {
					input.value = edit.getTimelineBackground();
				};
				show();
				// A plugin can refuse it, which puts the colour back
				input.addEventListener("change", () => edit.setTimelineBackground(input.value).then(show));
				// An undo changes the colour too
				signal.addEventListener("abort", on("timeline:backgroundChanged", show));
			}
		});
	}
};

export default colour;
