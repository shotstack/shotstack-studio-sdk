import * as howler from "howler";
import * as pixi from "pixi.js";

import { MEDIA_LOAD_DEADLINE_MS } from "./asset-loader";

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
			const deadline = setTimeout(() => resolve(null), MEDIA_LOAD_DEADLINE_MS);
			const settle = (audio: Howl | null) => {
				clearTimeout(deadline);
				resolve(audio);
			};

			howl.on("load", () => settle(howl));
			howl.on("loaderror", () => settle(null));
		});
	}

	public unload(asset: Howl | null): void {
		asset?.unload();
	}
}
