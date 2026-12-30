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

export const round = (value: number) => Math.round(value * 1000) / 1000;

/** The volume of a sound this long that fades. It has no gaps, as keyframes need. */
export function faded({ level, in: enters, out: leaves }: Fades, length: number): Volume {
	const end = round(length);
	if (!level || !end || enters + leaves <= 0) return level;
	const by = Math.min(1, length / (enters + leaves));
	const risen = round(enters * by);
	// Both rounded up, the fades would cross
	const falls = Math.max(risen, round(end - leaves * by));
	const parts: Tween[] = [
		{ from: 0, to: level, start: 0, length: risen },
		{ from: level, to: level, start: risen, length: round(falls - risen) },
		{ from: level, to: 0, start: falls, length: round(end - falls) }
	];
	return parts.filter(part => part.length! > 0).map(part => ({ ...part, interpolation: "linear" }));
}

/** @internal When a volume's last change ends */
export const ends = (volume: Tween[]) => (volume.at(-1)?.start ?? 0) + (volume.at(-1)?.length ?? 0);

/** The fades in a volume, whatever length they were made for, or undefined when it moves in another way */
export function fades(volume: Volume): Fades | undefined {
	if (typeof volume === "number") return { level: volume, in: 0, out: 0 };
	const [first, last] = [volume[0], volume.at(-1)];
	const level = Number(first?.from) || Number(first?.to);
	const straight = volume.every(({ from, to, start, length: lasts, interpolation = "linear", easing }, index) => {
		const timed = typeof start === "number" && typeof lasts === "number" && lasts > 0;
		const follows = timed && Math.abs(start - ends(volume.slice(0, index))) < 0.01;
		const rises = from === 0 && index === 0;
		const drops = to === 0 && index === volume.length - 1;
		return follows && (rises || from === level) && (drops || to === level) && interpolation === "linear" && !easing;
	});
	return straight && level > 0 ? { level, in: first.from === 0 ? first.length! : 0, out: last!.to === 0 ? last!.length! : 0 } : undefined;
}

/** The volume with its fades at the ends of a clip that was one length and is another, or undefined where nothing has to change */
export function refaded(volume: Volume, was: number, length: number): Volume | undefined {
	if (typeof volume === "number" || Math.abs(length - was) <= 0.001 || Math.abs(ends(volume) - was) > 0.01) return undefined;
	const found = fades(volume);
	return found && found.in + found.out > 0 ? faded(found, length) : undefined;
}
