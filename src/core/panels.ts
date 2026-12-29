export interface StudioPanel {
	/** Unique within its plugin */
	id: string;
	title: string;
	/** SVG markup */
	icon: string;
	for: "clip" | "project";
	/** `showVideo` closes the panel where it covers the video, as on a phone. */
	mount(container: HTMLElement, panel: { signal: AbortSignal; showVideo(): void }): void | Promise<void>;
}

export interface OfferedPanel extends Omit<StudioPanel, "mount"> {
	plugin: string;
	/** Draws it until the returned call, or until its plugin or the caller's goes */
	open(container: HTMLElement, options?: { showVideo?(): void }): () => void;
}

/** @internal */
export function offeredPanel(plugin: string, panel: StudioPanel, signal: AbortSignal): OfferedPanel {
	return {
		plugin,
		id: panel.id,
		title: panel.title,
		icon: panel.icon,
		for: panel.for,
		open: (container, options) => {
			if (signal.aborted) return () => {};
			const controller = new AbortController();
			const element = container.appendChild(document.createElement("div"));
			const close = (): void => {
				signal.removeEventListener("abort", close);
				controller.abort();
				element.remove();
			};
			signal.addEventListener("abort", close);
			const failed = (error: unknown): void => {
				console.error(`[${plugin}]`, error);
				close();
			};
			try {
				Promise.resolve(panel.mount(element, { signal: controller.signal, showVideo: () => options?.showVideo?.() })).catch(failed);
			} catch (error) {
				failed(error);
			}
			return close;
		}
	};
}
