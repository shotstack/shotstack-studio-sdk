import { Canvas, type CanvasOptions } from "@canvas/shotstack-canvas";
import { Timeline, type TimelineOptions } from "@timeline/index";

import { Edit } from "./edit-session";
import { type ExportBlobOptions, ExportCoordinator } from "./export/export-coordinator";
import { ExportError } from "./export/export-utils";
import { Controls } from "./inputs/controls";
import type { Studio, StudioPlugin } from "./plugins";

export interface LayoutStudio extends Studio {
	/** Once the edit has loaded, with the canvas and timeline mounted by then. It stays pending if the editor closes first. */
	whenOpen(): Promise<void>;
	readonly canvas: Studio["canvas"] & {
		/** Follows the container's size. Mounting it again moves it, and the returned call removes it. */
		mount(container: HTMLElement, options?: CanvasOptions): () => void;
	};
	readonly timeline: Studio["timeline"] & {
		/** Follows the container's size. Mounting it again moves it, and the returned call removes it. */
		mount(container: HTMLElement, options?: TimelineOptions): () => void;
	};
}

export interface Layout {
	name: string;
	/** Installed before `mount`, until the editor closes. One is left out when the host brings its name too, or has installed it with `edit.use()`. */
	plugins?: readonly StudioPlugin<unknown>[];
	/** Opening doesn't wait for a promise it returns. */
	mount(root: HTMLElement, studio: LayoutStudio): void | Promise<void>;
}

export interface OpenStudioOptions {
	edit: Edit;
	layout: Layout;
	/** Installed until the editor closes, which cancels a generation under way, so a generator goes in `edit.use()`. One that fails to set up is logged, and the editor opens without it. */
	plugins?: readonly StudioPlugin<unknown>[];
	/** Closes the editor, or gives up opening it */
	signal?: AbortSignal;
}

export interface OpenEditor {
	/** An MP4 of the edit as it is once files have loaded and plugins are ready. A change after that rejects it. */
	exportBlob(options?: ExportBlobOptions): Promise<Blob>;
	/** Clears the page at once, and resolves once an export under way has ended. The edit stays loaded, to open again or dispose. */
	close(): Promise<void>;
}

interface Part {
	load(container: HTMLElement): Promise<void>;
	resize(): void;
	dispose(): void;
}

interface Mounted {
	container: HTMLElement;
	loading: Promise<void>;
	remove(): void;
}

const editors = new WeakMap<Edit, { closing: AbortSignal; closed: Promise<void> }>();

export async function openStudio(element: HTMLElement, { edit, layout, plugins = [], signal }: OpenStudioOptions): Promise<OpenEditor> {
	signal?.throwIfAborted();
	// Nothing checks this for a host in plain JavaScript
	if (!layout) throw new Error("openStudio needs a layout: your own, or one from a package such as @shotstack/studio-timeline-first.");
	for (let last = editors.get(edit); last; last = editors.get(edit)) {
		if (!last.closing.aborted) throw new Error("This edit is already open. Close that editor first.");
		const gaveUp = new Promise<void>(resolve => {
			signal?.addEventListener("abort", () => resolve(), { once: true });
		});
		await Promise.race([last.closed, gaveUp]);
		signal?.throwIfAborted();
	}
	const closing = new AbortController();
	let free!: () => void;
	const closed = new Promise<void>(resolve => {
		free = resolve;
	});
	editors.set(edit, { closing: closing.signal, closed });

	const root = document.createElement("div");
	root.style.cssText = "width: 100%; height: 100%";
	element.append(root);
	const controls = new Controls(edit);
	const parts = new Map<"canvas" | "timeline", Mounted>();
	let ownCanvas: Canvas | undefined;
	const brought: { name: string; signal: AbortSignal }[] = [];
	let installed = false;
	let isOpen = false;
	let exporting: Promise<unknown> = Promise.resolve();
	let open!: () => void;
	let refuse!: (reason: unknown) => void;
	const opened = new Promise<void>((resolve, reject) => {
		open = resolve;
		refuse = reject;
	});

	/** A step can reach a host's listener, and one that throws mustn't leave the editor half closed */
	const attempt = (step: () => void): void => {
		try {
			step();
		} catch (error) {
			console.error(`[${layout.name}]`, error);
		}
	};
	const pause = (): void => {
		if (!edit.isPlaying) return;
		attempt(() => edit.pause());
		// Media hears of a pause as a frame is drawn, and the canvas may draw no more
		attempt(() => edit.update(0, Edit.SEEK_ELAPSED_MARKER));
	};
	const close = async (): Promise<void> => {
		if (closing.signal.aborted) {
			await closed;
			return;
		}
		closing.abort();
		// Ahead of the layout's plugin, as each clip redraws when one of its drawings goes
		attempt(() => parts.get("timeline")?.remove());
		// A name that was taken is another plugin's
		if (installed) edit.removePlugin(layout.name);
		pause();
		controls.dispose();
		root.remove();
		// A layout can mount it outside the root, and an export still draws with it
		if (ownCanvas?.getFrame()) ownCanvas.application.canvas.remove();
		await edit.changesMade();
		await exporting;
		// An export plays on where it interrupted playback
		pause();
		// An aborted one has gone, and its name may be another plugin's
		for (const { name, signal: gone } of brought.reverse()) if (!gone.aborted) edit.removePlugin(name);
		attempt(() => parts.get("canvas")?.remove());
		// The canvas commits a drag under way as it goes
		await edit.changesMade();
		editors.delete(edit);
		free();
	};
	signal?.addEventListener(
		"abort",
		() => {
			refuse(signal.reason);
			close();
		},
		{ signal: closing.signal }
	);

	const failed = (error: unknown): void => {
		if (isOpen) console.error(`[${layout.name}]`, error);
		else refuse(error);
	};
	const mount = (name: "canvas" | "timeline", container: HTMLElement, make: () => Part): (() => void) => {
		if (closing.signal.aborted) return () => {};
		parts.get(name)?.remove();
		// Each part styles its container, so a container holds one
		[...parts.values()].find(other => other.container === container)?.remove();
		const part = make();
		const sizes = new ResizeObserver(() => part.resize());
		// The canvas follows its own
		if (name === "timeline") sizes.observe(container);
		const { style } = container;
		const { contain, containIntrinsicHeight, overflowX, overflowY, position } = style;
		const marked = container.hasAttribute("data-shotstack-studio");
		// What is drawn never sizes its container, but for the height of a timeline whose layout gives it none. A canvas with none is 200px high.
		// Hidden overflow lets a flex or grid timeline be shorter than its tracks, and would let a canvas shrink to nothing.
		Object.assign(style, name === "canvas" ? { contain: "size", containIntrinsicHeight: "200px" } : { contain: "inline-size", overflow: "hidden" });
		const mounted: Mounted = {
			container,
			loading: part.load(container),
			remove: () => {
				if (parts.get(name) !== mounted) return;
				parts.delete(name);
				sizes.disconnect();
				Object.assign(style, { contain }, name === "canvas" ? { containIntrinsicHeight } : { overflowX, overflowY });
				// The canvas makes a static container relative
				if (style.position === "relative") Object.assign(style, { position });
				mounted.container.toggleAttribute("data-shotstack-studio", marked);
				mounted.container.inert = false;
				part.dispose();
			}
		};
		parts.set(name, mounted);
		mounted.container.inert = !isOpen;
		mounted.loading.catch(failed);
		return () => {
			// A layout can take its canvas down as it closes, and an export still draws with it
			if (!closing.signal.aborted) mounted.remove();
		};
	};
	const install = async (plugin: StudioPlugin<unknown>): Promise<void> => {
		const { name } = plugin;
		try {
			await edit.use({
				name,
				setup: studio => {
					brought.push({ name, signal: studio.signal });
					return plugin.setup(studio);
				}
			});
		} catch (error) {
			// Closing aborts what a slow one waits for
			if (!closing.signal.aborted) console.error(`[${name}]`, error);
		}
	};
	const start = async (): Promise<void> => {
		plugins.forEach(install);
		layout.plugins?.filter(({ name }) => !plugins.some(plugin => plugin.name === name) && !edit.plugins.has(name)).forEach(install);
		// A plugin's setup can close the editor
		if (closing.signal.aborted) return;
		edit.use({
			name: layout.name,
			setup: studio => {
				installed = true;
				const mounting = layout.mount(root, {
					...studio,
					whenOpen: () => opened.catch(() => new Promise<void>(() => {})),
					canvas: {
						...studio.canvas,
						mount: (container, options) =>
							mount("canvas", container, () => {
								ownCanvas = new Canvas(edit, options);
								return ownCanvas;
							})
					},
					timeline: { ...studio.timeline, mount: (container, options) => mount("timeline", container, () => new Timeline(edit, container, options)) }
				});
				Promise.resolve(mounting).catch(failed);
			}
		});
		await edit.ensureLoaded();
		await Promise.all([...parts.values()].map(({ loading }) => loading));
		if (closing.signal.aborted) return;
		isOpen = true;
		controls.load();
		for (const { container } of parts.values()) container.inert = false;
		open();
	};

	start().catch(refuse);
	try {
		await opened;
	} catch (error) {
		await close();
		throw error;
	}
	return {
		close,
		exportBlob(options) {
			const canvas = closing.signal.aborted ? null : edit.getCanvas();
			if (!canvas) return Promise.reject(new ExportError("The layout shows no canvas to export from", "init"));
			const exporter = new ExportCoordinator(edit, canvas);
			const file = exporter.exportBlob(options).finally(() => exporter.dispose());
			exporting = Promise.allSettled([exporting, file]);
			return file;
		}
	};
}
