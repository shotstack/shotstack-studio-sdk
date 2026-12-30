import { decodeSound } from "@core/audio/loudness";
import { inferAssetTypeFromUrl } from "@core/shared/asset-utils";
import { MEDIA_LOAD_DEADLINE_MS, toLoadUrl } from "@core/shared/utils";
import { probeMedia } from "@core/timing/resolver";
import type { TimingManager } from "@core/timing-manager";
import type { Size } from "@layouts/geometry";
import { ThumbnailGenerator } from "@timeline/thumbnail-generator";

interface Wave {
	/** An SVG path, in a box `points` wide and 2 high */
	path: string;
	points: number;
	/** In seconds */
	length: number;
}

/** Each gives undefined for a file that can't be read */
export interface StudioFiles {
	/** In seconds */
	length(src: string): Promise<number | undefined>;
	/** A picture's or a video's own, whatever a clip crops. A sound has none. */
	size(src: string): Promise<Size | undefined>;
	/** A video's picture at `time`, `height` pixels high, as a data URL */
	frame(src: string, options: { time: number; height: number }): Promise<string | undefined>;
	/** A sound's shape */
	wave(src: string): Promise<Wave | undefined>;
}

/** Reads each file once, and tries one that couldn't be read again */
function once<Found>(read: (src: string) => Promise<Found | undefined>): typeof read {
	const reads = new Map<string, Promise<Found | undefined>>();
	return src => {
		const begun = reads.get(src);
		if (begun) return begun;
		const reading = read(src).then(found => {
			if (found === undefined) reads.delete(src);
			return found;
		});
		reads.set(src, reading);
		return reading;
	};
}

const pictureSize = (src: string): Promise<Size | undefined> =>
	new Promise(resolve => {
		const picture = new Image();
		picture.crossOrigin = "anonymous";
		picture.onload = () => resolve({ width: picture.naturalWidth, height: picture.naturalHeight });
		picture.onerror = () => resolve(undefined);
		picture.src = toLoadUrl(src);
	});

async function readSize(src: string): Promise<Size | undefined> {
	// A URL without a video's extension can still be a video's
	const picture = inferAssetTypeFromUrl(src) === "image" ? await pictureSize(src) : undefined;
	const found = picture ?? (await probeMedia(src, ({ videoWidth, videoHeight }) => ({ width: videoWidth, height: videoHeight })));
	return found && found !== "timeout" && found.width ? found : undefined;
}

/** Aborts with `signal`, or at the deadline before that. `AbortSignal.any` needs Chrome 116, Safari 17.4 or Firefox 124. */
function orDeadline(signal: AbortSignal): AbortSignal {
	const either = new AbortController();
	[signal, AbortSignal.timeout(MEDIA_LOAD_DEADLINE_MS)].forEach(each => {
		if (each.aborted) either.abort(each.reason);
		else each.addEventListener("abort", () => either.abort(each.reason));
	});
	return either.signal;
}

async function readWave(src: string, signal: AbortSignal): Promise<Wave | undefined> {
	try {
		const sound = await decodeSound(await fetch(toLoadUrl(src), { signal: orDeadline(signal) }), 8000);
		if (!sound) return undefined;
		const { channels, duration } = sound;
		const points = Math.min(4000, Math.ceil(duration * 20));
		const step = channels[0].length / points;
		const peaks = Array.from({ length: points }, (_, at) => {
			let peak = 0;
			for (const samples of channels) {
				for (let i = Math.floor(at * step); i < (at + 1) * step; i += 1) peak = Math.max(peak, Math.abs(samples[i] ?? 0));
			}
			return Math.max(0.04, peak * 0.8);
		});
		const top = peaks.map((peak, at) => `${at} ${(1 - peak).toFixed(2)}`);
		const bottom = peaks.map((peak, at) => `${at} ${(1 + peak).toFixed(2)}`).reverse();
		return { path: `M${[...top, ...bottom].join("L")}z`, points, length: duration };
	} catch (error) {
		if (!signal.aborted) console.warn("Files: no decodable audio for", src, error);
		return undefined;
	}
}

/** @internal */
export class EditFiles implements StudioFiles {
	readonly size = once(readSize);
	private readonly gone = new AbortController();
	readonly wave = once(src => readWave(src, this.gone.signal));
	private readonly frames = new ThumbnailGenerator();

	constructor(private readonly timing: TimingManager) {}

	length(src: string): Promise<number | undefined> {
		return this.timing.measure(src);
	}

	/** As `length`, once something has measured the file */
	knownLength(src: string): number | undefined {
		return this.timing.mediaDurations.get(src);
	}

	async frame(src: string, { time, height }: { time: number; height: number }): Promise<string | undefined> {
		return (await this.frames.generateThumbnail(src, time, height))?.dataUrl;
	}

	dispose(): void {
		this.gone.abort();
		this.frames.dispose();
	}
}
