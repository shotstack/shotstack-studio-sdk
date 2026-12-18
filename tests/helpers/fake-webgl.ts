type GlAnswer = (...args: number[]) => unknown;

/** Answers the queries pixi branches on and accepts every other call as a no-op, as jsdom has no WebGL. */
const makeGl = (canvas: HTMLCanvasElement, loseContext: () => void): unknown => {
	const names: string[] = [];
	const constant = (name: string): number => (names.includes(name) ? names.indexOf(name) : names.push(name) - 1) + 1;
	const nameOf = (id: number): string => names[id - 1] ?? "";

	const answers: Record<string, GlAnswer> = {
		getContextAttributes: () => ({ stencil: true, alpha: true, antialias: true, premultipliedAlpha: true }),
		getParameter: id => (nameOf(id) === "MAX_TEXTURE_SIZE" ? 4096 : 16),
		getShaderPrecisionFormat: () => ({ precision: 23 }),
		getShaderParameter: () => true,
		getProgramParameter: (_program, id) => (nameOf(id).startsWith("ACTIVE") ? 0 : true),
		checkFramebufferStatus: () => constant("FRAMEBUFFER_COMPLETE"),
		isContextLost: () => false
	};

	return new Proxy(
		{},
		{
			get: (_target, prop) => {
				if (typeof prop !== "string") return undefined;
				if (prop === "canvas") return canvas;
				if (prop === "getExtension") return (name: string) => (name === "WEBGL_lose_context" ? { loseContext } : null);
				if (/^[A-Z][A-Z0-9_]*$/.test(prop)) return constant(prop);
				return answers[prop] ?? (prop.startsWith("create") ? () => ({}) : () => undefined);
			}
		}
	);
};

/** A real pixi canvas then loads and draws, and `onLoseContext` hears each canvas pixi lets go of */
export default function installFakeWebGL(onLoseContext: (canvas: HTMLCanvasElement) => void = () => {}): void {
	Object.assign(globalThis, { WebGLRenderingContext: class {} });
	jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function getContext(this: HTMLCanvasElement, type: string) {
		return (type.startsWith("webgl") ? makeGl(this, () => onLoseContext(this)) : null) as RenderingContext | null;
	} as HTMLCanvasElement["getContext"]);
}
