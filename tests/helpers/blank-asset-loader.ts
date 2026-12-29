const { AssetLoadTracker } = jest.requireActual("@core/events/asset-load-tracker");
const { Texture, ImageSource } = jest.requireActual("pixi.js");

/** `@loaders/asset-loader` where every image loads as a blank texture, so the edit needs no network */
module.exports = {
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest
			.fn()
			.mockImplementation(async () => new Texture({ source: new ImageSource({ resource: { width: 100, height: 100 }, width: 100, height: 100 }) })),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		rejectAsset: jest.fn(),
		loadTracker: new AssetLoadTracker()
	}))
};
