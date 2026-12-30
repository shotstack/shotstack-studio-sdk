import { MEDIA_LOAD_DEADLINE_MS } from "@core/shared/utils";
import * as howler from "howler";
import * as pixi from "pixi.js";

export class AudioLoadParser implements pixi.LoaderParser<Howl | null> {
	public static readonly Name = "AudioLoadParser";

	public id: string;
	public name: string;
	public extension: pixi.ExtensionFormat;
	private validAudioExtensions: string[];

	constructor() {
		this.id = AudioLoadParser.Name;
		this.name = AudioLoadParser.Name;
		this.extension = {
			type: [pixi.ExtensionType.LoadParser],
			priority: pixi.LoaderParserPriority.Normal,
			ref: null
		};
		this.validAudioExtensions = ["mp3", "mpeg", "ogg", "wav"];
	}

	public test(url: string): boolean {
		const extension = url.split("?")[0]?.split(".").pop() ?? "";
		return this.validAudioExtensions.includes(extension);
	}

	public async load(url: string, _?: pixi.ResolvedAsset<Howl>, __?: pixi.Loader): Promise<Howl | null> {
		return new Promise(resolve => {
			const loadOptions: howler.HowlOptions = { src: url };
			const howl = new Howl(loadOptions);
			let deadline: ReturnType<typeof setTimeout>;
			let onLoad: () => void;
			let onError: () => void;
			const cleanup = () => {
				clearTimeout(deadline);
				howl.off("load", onLoad);
				howl.off("loaderror", onError);
			};
			const settle = (audio: Howl | null) => {
				cleanup();
				resolve(audio);
			};
			onLoad = () => settle(howl);
			onError = () => settle(null);
			deadline = setTimeout(() => {
				cleanup();
				howl.unload();
				resolve(null);
			}, MEDIA_LOAD_DEADLINE_MS);

			howl.on("load", onLoad);
			howl.on("loaderror", onError);
			// Of a file it has decoded before, howler tells ahead of any listener
			if (howl.state() === "loaded") settle(howl);
		});
	}

	public unload(asset: Howl | null): void {
		asset?.unload();
	}
}
