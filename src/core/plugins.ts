import type { Edit } from "./edit-session";
import type { EditEventMap } from "./events/edit-events";
import type { Listener } from "./events/event-emitter";
import type { ButtonClickPayload, ToolbarButtonConfig } from "./ui/ui-controller";

export interface PluginButton extends ToolbarButtonConfig {
	onClick(payload: ButtonClickPayload): void;
}

export interface PluginContext {
	readonly edit: Edit;
	/** Aborted when the plugin is removed or the edit is disposed. */
	readonly signal: AbortSignal;
	on<K extends keyof EditEventMap>(event: K, listener: Listener<EditEventMap[K]>): void;
	registerButton(button: PluginButton): void;
}

export interface StudioPlugin<Api = void> {
	/** Unique per edit. Prefix it with your package name. */
	name: string;
	setup(context: PluginContext): Api;
}

/** @internal */
export class PluginHost {
	readonly buttons = new Map<string, PluginButton>();
	private readonly installed = new Map<string, AbortController>();
	private disposed = false;

	constructor(
		private readonly edit: Edit,
		private readonly onButtonsChanged: () => void
	) {}

	use<Api>(plugin: StudioPlugin<Api>): Api {
		const { name } = plugin;
		if (this.disposed) throw new Error(`Plugin "${name}" cannot be installed: the edit is disposed`);
		if (this.installed.has(name)) throw new Error(`Plugin "${name}" is already installed`);
		const controller = new AbortController();
		this.installed.set(name, controller);
		const undo = (error: unknown): never => {
			// An async setup can fail after the same name has been removed and installed again
			if (this.installed.get(name) === controller) this.installed.delete(name);
			controller.abort();
			throw error;
		};
		try {
			const api = plugin.setup(this.contextFor(name, controller.signal));
			return api instanceof Promise ? (api.catch(undo) as Api) : api;
		} catch (error) {
			return undo(error);
		}
	}

	remove(name: string): void {
		this.installed.get(name)?.abort();
		this.installed.delete(name);
	}

	dispose(): void {
		this.disposed = true;
		[...this.installed.keys()].reverse().forEach(name => this.remove(name));
	}

	private contextFor(name: string, signal: AbortSignal): PluginContext {
		const { edit, buttons, onButtonsChanged } = this;
		const whileInstalled = (register: () => () => void): void => {
			if (!signal.aborted) signal.addEventListener("abort", register());
		};
		const logged =
			<Payload>(handler: (payload: Payload) => unknown) =>
			async (payload: Payload): Promise<void> => {
				try {
					await handler(payload);
				} catch (error) {
					console.error(`[${name}]`, error);
				}
			};

		return {
			edit,
			signal,
			on: (event, listener) => whileInstalled(() => edit.events.on(event, logged(listener))),
			registerButton: button =>
				whileInstalled(() => {
					const id = `${name}:${button.id}`;
					buttons.set(id, { ...button, id, onClick: logged(payload => button.onClick(payload)) });
					onButtonsChanged();
					return () => {
						buttons.delete(id);
						onButtonsChanged();
					};
				})
		};
	}
}
