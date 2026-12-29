import type { ClipFilterEntry } from "./clip-filters";
import { clamp01, type Rgb, UniformFilter } from "./uniform-filter";

/** Each list holds a row for red, green and blue. */
interface Look {
	/** Six evenly spaced points, joined by straight lines. */
	before: number[][];
	/** How much of red, green, blue, the largest of the three and the smallest goes into the channel. */
	mix: number[][];
	after: number[][];
}

export type LookName = Extract<ClipFilterEntry["type"], "dusk" | "faded" | "mono" | "noir" | "sepia" | "silver">;

/** Edits already use these looks, so a released one keeps its numbers. */
export const LOOKS: Record<LookName, Look> = {
	dusk: {
		before: [
			[0.127, 0.236, 0.389, 0.559, 0.686, 0.804],
			[-0.085, 0.088, 0.248, 0.361, 0.446, 0.512],
			[0.088, 0.151, 0.302, 0.526, 0.714, 0.871]
		],
		mix: [
			[0.673, -0.131, -0.166, 0.511, 0.44],
			[0.259, 0.793, 0.051, 0.183, 0.127],
			[0.202, -0.029, 0.431, 0.211, 0.405]
		],
		after: [
			[-0.053, 0.051, 0.18, 0.376, 0.607, 0.853],
			[0.005, 0.104, 0.232, 0.477, 0.73, 1.039],
			[-0.031, 0.09, 0.267, 0.498, 0.701, 0.976]
		]
	},
	faded: {
		before: [
			[0.078, 0.097, 0.212, 0.355, 0.52, 0.664],
			[0.14, 0.149, 0.281, 0.441, 0.633, 0.805],
			[0.045, 0.057, 0.129, 0.209, 0.307, 0.421]
		],
		mix: [
			[0.876, 0.434, 0.272, 0.087, -0.226],
			[0.308, 0.845, 0.238, 0.11, -0.145],
			[0.318, 0.379, 1.169, 0.057, -0.064]
		],
		after: [
			[-0.34, 0.129, 0.388, 0.594, 0.79, 0.984],
			[-0.487, 0.11, 0.381, 0.591, 0.797, 0.985],
			[-0.285, 0.129, 0.401, 0.6, 0.81, 0.984]
		]
	},
	mono: {
		before: [
			[-0.815, -0.608, -0.337, 0.017, 0.469, 0.666],
			[0.358, 0.384, 0.417, 0.466, 0.521, 0.587],
			[-0.81, -0.573, -0.303, 0.022, 0.319, 0.408]
		],
		mix: [
			[0.155, 1.006, 0.043, 0.292, 0.231],
			[0.155, 1.006, 0.043, 0.292, 0.231],
			[0.155, 1.006, 0.043, 0.292, 0.231]
		],
		after: [
			[-0.134, 0.104, 0.433, 0.686, 0.845, 0.999],
			[-0.134, 0.104, 0.433, 0.686, 0.845, 0.999],
			[-0.134, 0.104, 0.433, 0.686, 0.845, 0.999]
		]
	},
	noir: {
		before: [
			[-0.394, -0.113, 0.167, 0.48, 0.719, 0.964],
			[-0.106, 0.131, 0.351, 0.565, 0.757, 0.931],
			[0.307, 0.316, 0.316, 0.313, 0.303, 0.31]
		],
		mix: [
			[0.276, 0.604, 0.309, 0.108, 0.051],
			[0.276, 0.604, 0.309, 0.108, 0.051],
			[0.276, 0.604, 0.309, 0.108, 0.051]
		],
		after: [
			[0.003, 0.119, 0.441, 0.747, 0.885, 0.973],
			[0.003, 0.119, 0.441, 0.747, 0.885, 0.973],
			[0.003, 0.119, 0.441, 0.747, 0.885, 0.973]
		]
	},
	sepia: {
		before: [
			[-0.679, -0.06, 0.252, 0.554, 1.24, 1.948],
			[0.06, 0.08, 0.111, 0.154, 0.201, 0.251],
			[0.039, 0.197, 0.37, 0.541, 0.701, 0.823]
		],
		mix: [
			[0.357, 1.828, 0.545, -0.26, -0.214],
			[0.357, 1.826, 0.55, -0.259, -0.211],
			[0.354, 1.814, 0.55, -0.257, -0.208]
		],
		after: [
			[0.152, 0.204, 0.44, 0.712, 0.85, 0.962],
			[0.146, 0.182, 0.391, 0.681, 0.835, 0.962],
			[0.142, 0.178, 0.361, 0.636, 0.791, 0.915]
		]
	},
	silver: {
		before: [
			[0.098, 0.152, 0.295, 0.586, 1.071, 1.528],
			[0.069, 0.082, 0.101, 0.139, 0.2, 0.258],
			[0.054, 0.106, 0.299, 0.631, 1.109, 1.86]
		],
		mix: [
			[0.424, 1.105, 0.384, -0.405, 0.881],
			[0.424, 1.105, 0.384, -0.405, 0.881],
			[0.424, 1.105, 0.384, -0.405, 0.881]
		],
		after: [
			[0.113, 0.221, 0.664, 0.822, 0.869, 0.924],
			[0.113, 0.221, 0.664, 0.822, 0.869, 0.924],
			[0.113, 0.221, 0.664, 0.822, 0.869, 0.924]
		]
	}
};

const curveAt = (points: number[], value: number) =>
	points.slice(1).reduce((sum, point, index) => sum + (point - points[index]) * clamp01(clamp01(value) * 5 - index), points[0]);

/** The look shader's maths on one unpremultiplied pixel. */
export function lookPixel(rgb: Rgb, { before, mix, after }: Look): number[] {
	const channels = rgb.map((channel, index) => curveAt(before[index], channel));
	const inputs = [...channels, Math.max(...channels), Math.min(...channels)];
	return after.map((points, index) =>
		clamp01(
			curveAt(
				points,
				mix[index].reduce((sum, weight, input) => sum + weight * inputs[input], 0)
			)
		)
	);
}

// GLSL and WGSL both compile the text these three return.
const column = (rows: number[][], read: (row: number[]) => number) => `vec3(${rows.map(row => read(row).toFixed(3)).join(", ")})`;

const curve = (rows: number[][], x: string) =>
	[0, 1, 2, 3, 4].reduce(
		(sum, step) => `${sum} + ${column(rows, row => row[step + 1] - row[step])} * clamp(${x} * 5.0 - ${step}.0, vec3(0.0), vec3(1.0))`,
		column(rows, row => row[0])
	);

const lookShader = ({ before, mix, after }: Look, vector: string, number: string) => `
    if (color.a > 0.0) {
        ${vector} rgb = ${curve(before, "(color.rgb / color.a)")};
        ${number} largest = max(rgb.r, max(rgb.g, rgb.b));
        ${number} smallest = min(rgb.r, min(rgb.g, rgb.b));
        ${vector} mixed = ${["rgb.r", "rgb.g", "rgb.b", "largest", "smallest"].map((input, index) => `${column(mix, row => row[index])} * ${input}`).join(" + ")};
        color = vec4(clamp(${curve(after, "mixed")}, vec3(0.0), vec3(1.0)) * color.a, color.a);
    }`;

export class LookFilter extends UniformFilter<never> {
	constructor(name: LookName) {
		super(
			"look-filter",
			`
    vec4 color = texture(uTexture, vTextureCoord);${lookShader(LOOKS[name], "vec3", "float")}
    finalColor = color;
`,
			`
    var color = textureSample(uTexture, uSampler, uv);${lookShader(LOOKS[name], "let", "let")}
    return color;
`,
			{}
		);
	}
}
