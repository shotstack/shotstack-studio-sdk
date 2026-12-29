const own = window.matchMedia;

afterEach(() => {
	window.matchMedia = own;
});

/** Answers each media query by `matches`, asked afresh each time it is read. Call `listeners` once the answer changes. */
export default function stubMatchMedia(matches: (media: string) => boolean, listeners = new Set<() => void>()): void {
	window.matchMedia = ((media: string) => ({
		media,
		get matches() {
			return matches(media);
		},
		addEventListener: (_: string, listener: () => void) => listeners.add(listener),
		removeEventListener: (_: string, listener: () => void) => listeners.delete(listener)
	})) as unknown as typeof window.matchMedia;
}
