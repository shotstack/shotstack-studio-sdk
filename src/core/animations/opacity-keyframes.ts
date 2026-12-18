import type { Clip, Tween } from "@schemas";

import { type Keyframe, decodeKeyframes, encodeKeyframes, evaluateKeyframes } from "./keyframes";

function isOpacityValue(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function decodeOpacityPoints(value: Tween[], clipLength: number): Keyframe[] | null {
	return decodeKeyframes(value, clipLength, isOpacityValue);
}

export function encodeOpacityPoints(points: readonly Keyframe[], clipLength: number): Tween[] | null {
	return encodeKeyframes(points, clipLength, isOpacityValue);
}

export function evaluateOpacity(value: Clip["opacity"], localTime: number, clipLength: number): number | null {
	const evaluated = evaluateKeyframes(value ?? 1, localTime, clipLength);
	return evaluated === null ? null : Math.max(0, Math.min(1, evaluated));
}
