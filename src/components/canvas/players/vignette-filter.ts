import { clamp01, UniformFilter } from "./uniform-filter";

/** The share of its brightness a pixel keeps, `x` and `y` being fractions of the clip's frame. */
export function vignetteShade(x: number, y: number, value: number): number {
	const inner = 0.94 - 0.81 * value;
	const outer = 1.52 - 0.3 * value;
	const edge = clamp01((Math.hypot(x * 2 - 1, y * 2 - 1) - inner) / (outer - inner));
	return 1 - value * (1.61 - 0.61 * value) * edge * edge * (3 - 2 * edge);
}

// Edits already use this filter, so its numbers stay as released. A turned clip's texture is the upright box around it,
// with the clip in the middle.
const VIGNETTE_GL = `
    vec2 size = vec2(uFrameWidth, uFrameHeight) * uScale;
    vec2 turn = vec2(cos(uAngle), sin(uAngle));
    vec2 offset = vTextureCoord * uInputSize.xy - (abs(turn.x) * size + abs(turn.y) * size.yx) * 0.5;
    vec2 point = vec2(dot(offset, turn), dot(offset, vec2(-turn.y, turn.x))) / size * 2.0;
    float edge = smoothstep(0.94 - 0.81 * uValue, 1.52 - 0.3 * uValue, length(point));
    vec4 color = texture(uTexture, vTextureCoord);
    finalColor = vec4(color.rgb * (1.0 - uValue * (1.61 - 0.61 * uValue) * edge), color.a);
`;

const VIGNETTE_WGSL = `
    let size = vec2<f32>(u.uFrameWidth, u.uFrameHeight) * u.uScale;
    let turn = vec2<f32>(cos(u.uAngle), sin(u.uAngle));
    let offset = uv * gfu.uInputSize.xy - (abs(turn.x) * size + abs(turn.y) * size.yx) * 0.5;
    let point = vec2<f32>(dot(offset, turn), dot(offset, vec2<f32>(-turn.y, turn.x))) / size * 2.0;
    let edge = smoothstep(0.94 - 0.81 * u.uValue, 1.52 - 0.3 * u.uValue, length(point));
    let color = textureSampleLevel(uTexture, uSampler, uv, 0.0);
    return vec4<f32>(color.rgb * (1.0 - u.uValue * (1.61 - 0.61 * u.uValue) * edge), color.a);
`;

export class VignetteFilter extends UniformFilter<"uValue" | "uFrameWidth" | "uFrameHeight" | "uScale" | "uAngle"> {
	constructor() {
		super("vignette-filter", VIGNETTE_GL, VIGNETTE_WGSL, { uValue: 0, uFrameWidth: 0, uFrameHeight: 0, uScale: 1, uAngle: 0 });
		// The texture must hold the whole clip, so the frame starts at its origin wherever the clip sits on screen.
		this.clipToViewport = false;
	}
}
