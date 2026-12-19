/** `@shotstack/shotstack-canvas` with text editing and schema validation real, and an engine that draws nothing, as drawing needs a GPU and fonts */
module.exports = {
	...jest.requireActual("@shotstack/shotstack-canvas"),
	createTextEngine: async () => ({
		validate: (value: unknown) => ({ value }),
		createRenderer: () => ({ render: async () => {} }),
		renderFrame: async () => [],
		destroy: () => {}
	})
};
