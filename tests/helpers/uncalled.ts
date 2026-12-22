/** The public calls a plugin host binds as it is built, for a stand-in edit whose plugins never make them. A stub throws if one does, as undefined would pass for an empty edit. */
export default (): Record<string, jest.Mock> =>
	Object.fromEntries(
		[
			"play",
			"pause",
			"seek",
			"stop",
			"getEdit",
			"getClipById",
			"getClipPositionById",
			"getTrack",
			"getPendingCaptures",
			"addClip",
			"addClipFromJson",
			"addSvgClip",
			"addTrack",
			"addTracksFromJson",
			"updateClipById",
			"moveClipById",
			"splitClip",
			"generateClip",
			"undo",
			"redo",
			"canSplitClip",
			"deleteClipById",
			"deleteTrack",
			"addFont",
			"setFonts",
			"setOutput",
			"getOutputSize",
			"setOutputFormat",
			"getOutputFormat",
			"setOutputDestinations",
			"getOutputDestinations",
			"setOutputResolution",
			"getOutputResolution",
			"setOutputAspectRatio",
			"getOutputAspectRatio",
			"refreshMergeFields",
			"captureFrame",
			"captureViewport"
		].map(name => [
			name,
			jest.fn(() => {
				throw new Error(`The stand-in edit has no ${name}`);
			})
		])
	);
