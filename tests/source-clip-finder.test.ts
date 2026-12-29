import { findCaptionSource, generateAlias } from "../src/core/shared/source-clip-finder";

// ── Helpers ──────────────────────────────────────────────────────────

function makeClip(type: string, overrides: Record<string, unknown> = {}) {
	return { asset: { type }, start: 0, length: 5, ...overrides };
}

function createMockEdit(tracks: Array<Array<Record<string, unknown>>>) {
	let counter = 0;
	const identified = tracks.map(track =>
		track.map(clip => {
			counter += 1;
			return { ...clip, id: `clip-${String(counter).padStart(8, "0")}` };
		})
	);

	return {
		getEdit: () => ({ timeline: { tracks: identified.map(clips => ({ clips })) } }),
		getClipById: (id: string) => identified.flat().find(clip => clip.id === id) ?? null,
		updateClip: jest.fn()
	};
}

// ── Tests ────────────────────────────────────────────────────────────

describe("findCaptionSource", () => {
	it("finds the first clip with sound on the lowest track that has one", () => {
		const edit = createMockEdit([[makeClip("video")], [makeClip("image"), makeClip("audio"), makeClip("video")], [makeClip("rich-caption")]]);

		expect(findCaptionSource(edit as never)).toEqual({ trackIndex: 1, clipIndex: 1 });
	});

	it("finds none among images and text", () => {
		expect(findCaptionSource(createMockEdit([[makeClip("image"), makeClip("text")]]) as never)).toBeNull();
	});
});

describe("generateAlias", () => {
	it("produces valid alias from clip ID", () => {
		const alias = generateAlias("clip-00000001");
		expect(alias).toBe("source_00000001");
	});

	it("conforms to alias pattern ^[A-Za-z0-9_-]+$", () => {
		const ids = ["clip-abc12345", "abcdefghijklmnop", "a1b2c3d4e5f6g7h8"];
		ids.forEach(id => {
			const alias = generateAlias(id);
			expect(alias).toMatch(/^[A-Za-z0-9_-]+$/);
		});
	});

	it("uses last 8 characters of clip ID", () => {
		const alias = generateAlias("very-long-clip-id-ABCD1234");
		expect(alias).toBe("source_ABCD1234");
	});

	it("output matches auto-alias detection pattern", () => {
		const alias = generateAlias("clip-00000001");
		expect(alias).toMatch(/^source_[\da-f]{8}$/i);
	});
});
