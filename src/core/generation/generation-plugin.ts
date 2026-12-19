import type { StudioPlugin } from "@core/plugins";

/** Our generate bar, its segment in each toolbar's mode switch, and the Prompt tool, which our UI shows while this is installed */
export function generation(): StudioPlugin {
	return { name: "generation", setup: () => {} };
}
