import type { Tween } from "@schemas";

import { KeyframeBuilder, TIME_EPSILON } from "./keyframe-builder";

export type Keyframe = {
	/** In seconds from the clip's start */
	time: number;
	value: number;
	/** The curve to the next keyframe, which is linear without one */
	easing?: NonNullable<Tween["easing"]>;
};

type ValueCheck = (value: unknown) => value is number;

const isFiniteNumber: ValueCheck = (value): value is number => typeof value === "number" && Number.isFinite(value);

function segmentEnd(tween: Tween): number {
	return (tween.start as number) + (tween.length as number);
}

/** Decode only the shape Studio writes: linear or eased segments between constant pads. Other shapes stay read-only. */
export function decodeKeyframes(value: Tween[], clipLength: number, accepts: ValueCheck = isFiniteNumber): Keyframe[] | null {
	if (value.length === 0 || !Number.isFinite(clipLength) || clipLength < 0) return null;

	for (let index = 0; index < value.length; index += 1) {
		const tween = value[index];
		const interpolation = tween.interpolation ?? "linear";
		// Studio eases with bezier, and writes linear and constant segments without an easing
		const written = tween.easing === undefined ? interpolation === "linear" || interpolation === "constant" : interpolation === "bezier";
		if (
			!accepts(tween.from) ||
			!accepts(tween.to) ||
			typeof tween.start !== "number" ||
			!Number.isFinite(tween.start) ||
			tween.start < 0 ||
			typeof tween.length !== "number" ||
			!Number.isFinite(tween.length) ||
			tween.length <= TIME_EPSILON ||
			!written
		) {
			return null;
		}

		if (index === 0 && Math.abs(tween.start) > TIME_EPSILON) return null;

		const next = value[index + 1];
		if (next) {
			if (typeof next.start !== "number" || Math.abs(segmentEnd(tween) - next.start) > TIME_EPSILON || tween.to !== next.from) return null;
		}
	}

	const moves = (tween: Tween) => tween.interpolation !== "constant";
	const firstMove = value.findIndex(moves);
	if (firstMove === -1) return null;
	const lastMove = value.findLastIndex(moves);

	// Constant segments only pad the head and tail, so everything between the first
	// and last moving segment moves and the slice below needs no further checks.
	for (let index = 0; index < value.length; index += 1) {
		const tween = value[index];
		const isPad = index === 0 || index === value.length - 1;
		if ((tween.interpolation ?? "linear") === "constant" && (!isPad || tween.from !== tween.to)) return null;
	}

	const segments = value.slice(firstMove, lastMove + 1);
	const last = segments[segments.length - 1];
	return [
		...segments.map(({ start, from, easing }) => ({ time: start as number, value: from as number, ...(easing && { easing }) })),
		{ time: segmentEnd(last), value: last.to as number }
	];
}

export function encodeKeyframes(points: readonly Keyframe[], clipLength: number, accepts: ValueCheck = isFiniteNumber): Tween[] | null {
	if (points.length < 2 || !Number.isFinite(clipLength) || clipLength < 0) return null;

	for (let index = 0; index < points.length; index += 1) {
		const point = points[index];
		if (!Number.isFinite(point.time) || point.time < 0 || !accepts(point.value)) return null;
		if (index > 0 && point.time - points[index - 1].time <= TIME_EPSILON) return null;
	}

	const tweens: Tween[] = [];
	const first = points[0];
	if (first.time > TIME_EPSILON) {
		tweens.push({ from: first.value, to: first.value, start: 0, length: first.time, interpolation: "constant" });
	}

	for (let index = 0; index < points.length - 1; index += 1) {
		const from = points[index];
		const to = points[index + 1];
		const curve = from.easing ? { interpolation: "bezier" as const, easing: from.easing } : { interpolation: "linear" as const };
		tweens.push({ from: from.value, to: to.value, start: from.time, length: to.time - from.time, ...curve });
	}

	const last = points[points.length - 1];
	const end = Math.max(clipLength, last.time);
	if (end - last.time > TIME_EPSILON) {
		tweens.push({ from: last.value, to: last.value, start: last.time, length: end - last.time, interpolation: "constant" });
	}

	return tweens;
}

export function evaluateKeyframes(value: Tween[] | number, localTime: number, clipLength: number): number | null {
	try {
		const evaluated = new KeyframeBuilder(value).getValue(Math.max(0, Math.min(localTime, clipLength)));
		return Number.isFinite(evaluated) ? evaluated : null;
	} catch {
		return null;
	}
}

export function snapKeyframeTime(localTime: number, clipLength: number, fps: number): number {
	const clamped = Math.max(0, Math.min(localTime, clipLength));
	if (clamped <= TIME_EPSILON) return 0;
	if (clipLength - clamped <= TIME_EPSILON) return clipLength;
	if (!Number.isFinite(fps) || fps <= 0) return clamped;
	return Math.max(0, Math.min(clipLength, Math.round(clamped * fps) / fps));
}

export function findKeyframe(points: readonly Keyframe[], localTime: number, fps: number, direction: -1 | 0 | 1 = 0): Keyframe | undefined {
	const tolerance = Number.isFinite(fps) && fps > 0 ? 0.5 / fps + TIME_EPSILON : TIME_EPSILON;
	if (direction !== 0) {
		const current = findKeyframe(points, localTime, fps);
		const referenceTime = current?.time ?? localTime;
		if (direction < 0) return points.findLast(point => point.time < referenceTime - TIME_EPSILON);
		return points.find(point => point.time > referenceTime + TIME_EPSILON);
	}

	let closest: Keyframe | undefined;
	let closestDistance = Number.POSITIVE_INFINITY;
	for (const point of points) {
		const distance = Math.abs(point.time - localTime);
		if (distance <= tolerance && distance < closestDistance) {
			closest = point;
			closestDistance = distance;
		}
	}
	return closest;
}

export function upsertKeyframe(points: readonly Keyframe[], localTime: number, value: number, clipLength: number, fps: number): Keyframe[] {
	const time = snapKeyframeTime(localTime, clipLength, fps);
	const existing = findKeyframe(points, time, fps);
	const next = existing ? points.map(point => (point === existing ? { ...point, value } : point)) : [...points, { time, value }];
	return next.sort((a, b) => a.time - b.time);
}

export function removeKeyframe(points: readonly Keyframe[], localTime: number, fps: number): Keyframe[] {
	const existing = findKeyframe(points, localTime, fps);
	return existing ? points.filter(point => point !== existing) : [...points];
}
