const { TextDecoder, TextEncoder } = require("node:util");
const { deserialize, serialize } = require("node:v8");

// jsdom lacks all of these; a real Edit or a mounted component needs them to exist, and a test that cares replaces them
if (typeof window !== "undefined") {
	class Observer {
		observe() {}

		unobserve() {}

		disconnect() {}
	}

	window.matchMedia ??= media => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLElement.prototype.scrollIntoView ??= () => {};
	globalThis.ResizeObserver ??= Observer;
	globalThis.IntersectionObserver ??= Observer;
	globalThis.CSS ??= { escape: value => value };
	globalThis.FontFace ??= class {
		load() {
			return Promise.resolve(this);
		}
	};
	document.fonts ??= { add() {} };
	globalThis.TextDecoder ??= TextDecoder;
	globalThis.TextEncoder ??= TextEncoder;
	globalThis.structuredClone ??= value => deserialize(serialize(value));
}
