// jsdom lacks all three; a mounted component needs them to exist, and a test that cares replaces them
if (typeof window !== "undefined") {
	window.matchMedia ??= media => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
	window.HTMLElement.prototype.scrollIntoView ??= () => {};
	globalThis.ResizeObserver ??= class {
		observe() {}

		unobserve() {}

		disconnect() {}
	};
}
