import type { Layout } from "@shotstack/shotstack-studio";

const styles = `
	.small-layout {
		display: grid;
		grid-template: "stage panel rail" 1fr "bar bar bar" auto "tracks tracks tracks" auto / 1fr auto auto;
		height: 100%;
		background: var(--ss-timeline-bg);
		color: var(--ss-timeline-fg);
		font: 14px/1.4 system-ui, sans-serif;

		.stage { grid-area: stage; background: #f0f1f5; }
		.bar { grid-area: bar; display: flex; gap: 4px; padding: 6px 12px; overflow-x: auto; border-block: 1px solid var(--ss-timeline-line); }
		.tracks { grid-area: tracks; height: 240px; }
		.panel { grid-area: panel; box-sizing: border-box; width: 240px; padding: 16px; overflow-y: auto; border-left: 1px solid var(--ss-timeline-line); }
		.panel::before { content: attr(aria-label); display: block; margin-bottom: 12px; font-weight: 600; }
		.rail { grid-area: rail; padding: 8px; border-left: 1px solid var(--ss-timeline-line); }
		.notice { grid-area: stage; place-self: end center; z-index: 11; margin: 12px; pointer-events: none; color: var(--ss-notice-fg); }
		.notice:not(:empty) { padding: 8px 12px; border-radius: 8px; background: var(--ss-notice-bg); }

		/* The timeline has buttons of its own */
		:is(.bar, .panel, .rail) {
			button { display: flex; flex: none; align-items: center; gap: 8px; padding: 8px 12px; border: 0; border-radius: 8px; }
			button { background: none; color: inherit; font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
			button[aria-expanded="true"] { background: var(--ss-timeline-line-soft); }
			@media (hover: hover) { button:hover { background: var(--ss-timeline-line-soft); } }
			label { display: flex; align-items: center; justify-content: space-between; }
			input[type="color"] { padding: 0; border: 0; background: none; }
			svg { width: 20px; height: 20px; fill: currentColor; }
			@media (pointer: coarse) { :is(button, input) { min-width: 44px; min-height: 44px; } }
		}
		/* Pause is wider than Play */
		.bar > :first-child { min-width: 94px; }
		.rail button { flex-direction: column; gap: 4px; font-size: 12px; }
		:is(.panel, .rail):empty, &:not(.has-clip) .clip { display: none; }

		@media (max-width: 640px) {
			grid-template: "stage" 1fr "bar" auto "tracks" auto "rail" auto / 1fr;
			.rail { display: flex; justify-content: center; border: 0; border-top: 1px solid var(--ss-timeline-line); }
			/* Over the tracks, so the video stays in view */
			.panel { grid-area: tracks; z-index: 11; width: auto; border: 0; background: var(--ss-timeline-bg); }
		}
	}
`;

const icons = {
	play: `<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z" /></svg>`,
	pause: `<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>`,
	split: `<svg viewBox="0 0 24 24"><path d="M11 3h2v18h-2zM3 7h6v10H3zM15 7h6v10h-6z" /></svg>`
};

/** `icon` is SVG markup, and `label` is text. */
function draw(button: HTMLButtonElement, label: string, icon: string): void {
	const text = document.createElement("span");
	text.textContent = label;
	button.replaceChildren(text);
	button.insertAdjacentHTML("afterbegin", icon);
}

/** One for a clip shows while a clip is selected. */
function makeButton(label: string, icon: string, kind: "clip" | "project", press: () => void): HTMLButtonElement {
	const button = document.createElement("button");
	button.className = kind;
	button.addEventListener("click", press);
	draw(button, label, icon);
	return button;
}

const smallLayout: Layout = {
	name: "small-layout",
	mount(root, { actions, canvas, on, panels, state, timeline }) {
		root.insertAdjacentHTML(
			"beforeend",
			`<style>${styles}</style>
			<div class="small-layout">
				<div class="stage"></div>
				<output class="notice"></output>
				<div class="bar"></div>
				<div class="tracks"></div>
				<section class="panel"></section>
				<nav class="rail"></nav>
			</div>`
		);
		const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
		const [editor, notice, bar, panel, rail] = [".small-layout", ".notice", ".bar", ".panel", ".rail"].map(find);

		canvas.mount(find(".stage"));
		timeline.mount(find(".tracks"));

		const selected = () => state.get().selection;
		const follow = () => {
			editor.classList.toggle("has-clip", selected().length > 0);
			notice.textContent = "";
		};
		follow();
		state.on(follow);

		// `actions.run` resolves to why nothing changed, in words to show
		const run = async (name: string, payload?: unknown) => {
			notice.textContent = (await actions.run(name, payload).catch(String)) ?? "";
		};
		const play = makeButton("Play", icons.play, "project", () => run("playback.toggle"));
		on("playback:play", () => draw(play, "Pause", icons.pause));
		on("playback:pause", () => draw(play, "Play", icons.play));
		const split = makeButton("Split", icons.split, "clip", () => run("clip.split", { clipId: selected().at(-1) }));

		const drawBar = () => {
			const offered = actions.list().flatMap(({ name, button }) => {
				if (!button) return [];
				return makeButton(button.label, button.icon, button.for, () => run(name, button.for === "clip" ? { clipIds: selected() } : undefined));
			});
			bar.replaceChildren(play, split, ...offered);
		};
		drawBar();
		actions.on(drawBar);

		let closePanel = () => {};
		const drawRail = () => {
			const buttons = panels.list().map(offered => {
				const name = `${offered.plugin}:${offered.id}`;
				const drawn = rail.children.namedItem(name);
				if (drawn) return drawn;
				const button = makeButton(offered.title, offered.icon, offered.for, () => {
					const wasOpen = button.ariaExpanded === "true";
					closePanel();
					if (wasOpen) return;
					button.ariaExpanded = "true";
					panel.ariaLabel = offered.title;
					panel.classList.toggle("clip", offered.for === "clip");
					const remove = offered.open(panel);
					closePanel = () => {
						remove();
						button.ariaExpanded = "false";
					};
				});
				button.name = name;
				button.ariaExpanded = "false";
				return button;
			});
			rail.replaceChildren(...buttons);
		};
		drawRail();
		panels.on(drawRail);
	}
};

export default smallLayout;
