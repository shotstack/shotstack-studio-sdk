import type { Edit } from "@core/edit-session";
import { type PluginContext, PluginHost } from "@core/plugins";

type Listen = (...args: unknown[]) => unknown;

/** Gives back what stops a listener, as an edit's events do */
const stoppable = (events: { on: Listen; off: Listen }) => ({
	on: (...args: unknown[]) => {
		events.on(...args);
		return () => events.off(...args);
	}
});

/** Throws once a piece makes a call the stand-in lacks */
const strict = (standIn: object): object =>
	new Proxy(standIn, {
		get: (calls, asked) => {
			// The same clip, which the edit gives us uncopied
			const name = asked === "getDocumentClipById" && !(asked in calls) ? "getClipById" : asked;
			if (name === "events" && name in calls) return stoppable(calls.events as Parameters<typeof stoppable>[0]);
			if (name in calls) return Reflect.get(calls, name, calls);
			return () => {
				throw new Error(`The stand-in edit has no ${String(name)}`);
			};
		}
	});

/** The context a plugin gets on `edit`, an `Edit` or a plain object standing in for one */
export default function contextOf(edit: object): PluginContext {
	let context!: PluginContext;
	new PluginHost((Object.getPrototypeOf(edit) === Object.prototype ? strict(edit) : edit) as Edit).use({
		name: "acme-test",
		setup: given => {
			context = given;
		}
	});
	return context;
}
