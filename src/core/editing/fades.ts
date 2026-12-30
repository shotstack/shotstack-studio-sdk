import type { AudioAsset } from "@schemas";

export type Volume = NonNullable<AudioAsset["volume"]>;
type Tween = Exclude<Volume, number>[number];

export interface Fades {
	/** The volume between them */
	level: number;
	/** In seconds, 0 for none */
	in: number;
	out: number;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/** The volume of a sound this long that fades. It has no gaps, as keyframes need. */
export function faded({ level, in: enters, out: leaves }: Fades, length: number): Volume {
	if (!level || enters + leaves <= 0) return level;
	const by = Math.min(1, length / (enters + leaves));
	const [first, last] = [round(enters * by), round(leaves * by)];
	const parts: Tween[] = [
		{ from: 0, to: level, start: 0, length: first },
		{ from: level, to: level, start: first, length: round(length - first - last) },
		{ from: level, to: 0, start: round(length - last), length: last }
	];
	return parts.filter(part => part.length! > 0).map(part => ({ ...part, interpolation: "linear" }));
}

/** When a volume's last change ends */
const ends = (volume: Tween[]) => (volume.at(-1)?.start ?? 0) + (volume.at(-1)?.length ?? 0);

/** The fades in a volume, whatever length they were made for, or undefined when it moves in another way */
export function fades(volume: Volume): Fades | undefined {
	if (typeof volume === "number") return { level: volume, in: 0, out: 0 };
	const [first, last] = [volume[0], volume.at(-1)];
	if (!first || !last) return undefined;
	const level = Number(first.from) || Number(first.to);
	const found = { level, in: first.from === 0 ? first.length! : 0, out: last.to === 0 ? last.length! : 0 };
	// A split before the fade out leaves one part that stays at its level
	const made = found.in + found.out > 0 ? faded(found, ends(volume)) : [{ ...first, from: level, to: level }];
	const same =
		typeof made !== "number" &&
		made.length === volume.length &&
		made.every((part, index) => {
			const { from, to, start, length: lasts, interpolation = "linear", easing } = volume[index];
			const linear = interpolation === "linear" && !easing;
			return linear && part.from === from && part.to === to && Math.abs(part.start! - start!) < 0.01 && Math.abs(part.length! - lasts!) < 0.01;
		});
	return same ? found : undefined;
}

/** The volume with its fades at the ends of a clip that was one length and is another, or undefined where nothing has to change */
export function refaded(volume: Volume, was: number, length: number): Volume | undefined {
	if (typeof volume === "number" || Math.abs(length - was) <= 0.001 || Math.abs(ends(volume) - was) > 0.01) return undefined;
	const found = fades(volume);
	return found && found.in + found.out > 0 ? faded(found, length) : undefined;
}
