import type { ResolvedClip } from "@schemas";
import { BlendModeFilter } from "pixi.js";

export type BlendMode = Exclude<NonNullable<ResolvedClip["blendMode"]>, "normal">;

/**
 * Each mode's CSS formula for the colour beneath (b) and the clip's own (s), both unpremultiplied. GLSL and WGSL both
 * compile this syntax. `plus-lighter` passes 1 here because its limit applies once the clip's opacity is in the sum.
 */
export const BLEND_FORMULAS: Record<BlendMode, string> = {
	multiply: "b * s",
	screen: "b + s - b * s",
	overlay: "mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(vec3(0.5), b))",
	darken: "min(b, s)",
	lighten: "max(b, s)",
	"color-dodge": "min(vec3(1.0), b / max(1.0 - s, vec3(0.0001)))",
	"color-burn": "1.0 - min(vec3(1.0), (1.0 - b) / max(s, vec3(0.0001)))",
	"hard-light": "mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(vec3(0.5), s))",
	"soft-light":
		"b + (2.0 * s - 1.0) * mix(b * (1.0 - b), mix(((16.0 * b - 12.0) * b + 4.0) * b, sqrt(b), step(vec3(0.25), b)) - b, step(vec3(0.5), s))",
	difference: "abs(b - s)",
	exclusion: "b + s - 2.0 * b * s",
	"plus-lighter": "b + s"
};

// The blended colour counts only where there is something beneath to blend with. pixi draws this over what is beneath,
// so the output carries the clip's own alpha.
const MIX = "vec4(mix(front.rgb, front.a * blend(back.rgb / max(back.a, 0.0001), front.rgb / max(front.a, 0.0001)), back.a), front.a)";

/** Mixes a clip with everything drawn beneath it. The renderer needs `useBackBuffer` on WebGL. */
export class BlendFilter extends BlendModeFilter {
	constructor(mode: BlendMode) {
		const formula = BLEND_FORMULAS[mode];
		super({
			gl: { functions: `vec3 blend(vec3 b, vec3 s) { return ${formula}; }`, main: `finalColor = ${MIX} * uBlend;` },
			gpu: {
				functions: `fn blend(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> { return ${formula}; }`,
				main: `out = ${MIX} * blendUniforms.uBlend;`
			}
		});
		// A filter otherwise draws its clip at one pixel per point, which softens it on high-density screens.
		this.resolution = "inherit";
		this.antialias = "inherit";
	}
}
