import type { Clip, Tween } from "@schemas";

import { type Keyframe, encodeKeyframes, evaluateKeyframes } from "./keyframes";

export function isOpacityValue(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function encodeOpacityPoints(points: readonly Keyframe[], clipLength: number): Tween[] | null {
	return encodeKeyframes(points, clipLength, isOpacityValue);
}

export function evaluateOpacity(value: Clip["opacity"], localTime: number, clipLength: number): number | null {
	const evaluated = evaluateKeyframes(value ?? 1, localTime, clipLength);
	return evaluated === null ? null : Math.max(0, Math.min(1, evaluated));
}
