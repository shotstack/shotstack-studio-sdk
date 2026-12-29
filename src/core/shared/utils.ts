/** How long a media element may take to load before it is treated as stalled. @internal */
export const MEDIA_LOAD_DEADLINE_MS = 30_000;

/** @internal */
function isObject(item: unknown): item is Record<string, unknown> {
	return Boolean(item && typeof item === "object" && !Array.isArray(item));
}

/** @internal */
export function deepMerge<T extends Record<string, unknown>, U extends Record<string, unknown>>(target: T, source: U): T & U {
	const output = { ...target } as T & U;

	if (isObject(target) && isObject(source)) {
		Object.keys(source).forEach(key => {
			// Prevent prototype pollution
			if (key === "__proto__" || key === "constructor" || key === "prototype") {
				return;
			}

			const sourceValue = source[key];
			const targetValue = target[key];

			if (isObject(sourceValue)) {
				if (key in target && isObject(targetValue)) {
					// Both are objects, merge recursively
					(output as Record<string, unknown>)[key] = deepMerge(targetValue, sourceValue);
				} else {
					// Target is not an object or key doesn't exist
					// Clone the source object to prevent shared references
					(output as Record<string, unknown>)[key] = deepMerge({}, sourceValue);
				}
			} else {
				// Source is not an object (primitive or array), overwrite
				// Arrays and primitives are copied directly (arrays are replaced, not merged)
				(output as Record<string, unknown>)[key] = sourceValue;
			}
		});
	}

	return output;
}

/**
 * Set a nested value on an object using dot notation.
 * e.g., setNestedValue(obj, "asset.src", "value") sets obj.asset.src = "value"
 * @internal
 */
export function setNestedValue(obj: unknown, path: string, value: unknown): void {
	const parts = path.split(".");
	let current: unknown = obj;
	for (let i = 0; i < parts.length - 1; i += 1) {
		if (current === null || current === undefined || typeof current !== "object") return;
		const key = parts[i];
		const next = (current as Record<string, unknown>)[key];
		if (next == null || typeof next !== "object") (current as Record<string, unknown>)[key] = {};
		current = (current as Record<string, unknown>)[key];
	}
	if (current !== null && current !== undefined && typeof current === "object") {
		(current as Record<string, unknown>)[parts[parts.length - 1]] = value;
	}
}

/**
 * Get a nested value from an object using dot notation.
 * e.g., getNestedValue(obj, "asset.src") returns obj.asset.src
 * @internal
 */
export function getNestedValue(obj: unknown, path: string): unknown {
	const parts = path.split(".");
	let current: unknown = obj;
	for (const part of parts) {
		if (current === null || current === undefined || typeof current !== "object") return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

/**
 * RFC 4122 v4 id. `crypto.randomUUID` exists only in secure contexts, so a host on plain http would throw;
 * `getRandomValues` is available everywhere.
 * @internal
 */
export function generateUuid(): string {
	if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

	const bytes = crypto.getRandomValues(new Uint8Array(16));
	// RFC 4122 section 4.4: version nibble 4, variant bits 10.
	bytes[6] = (bytes[6] % 16) + 0x40;
	bytes[8] = (bytes[8] % 64) + 0x80;
	const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Creates a throttled version of a function that limits how often it can be called.
 * The function will be called at most once per interval, with the most recent arguments.
 *
 * Unlike debounce, throttle provides immediate feedback during continuous interaction
 * (like slider drags) while still limiting update frequency.
 *
 * @param fn - The function to throttle
 * @param intervalMs - Minimum time between calls (default: 50ms = ~20 updates/sec)
 * @returns Object with throttled function and cleanup method
 * @internal
 */
export function createThrottle<TArgs extends unknown[]>(
	fn: (...args: TArgs) => void,
	intervalMs: number = 50
): {
	/** Call the throttled function */
	call: (...args: TArgs) => void;
	/** Force execution of any pending call and clear timer */
	flush: () => void;
	/** Clear timer without executing pending call */
	cancel: () => void;
} {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let lastArgs: TArgs | null = null;
	let lastCallTime = 0;

	const call = (...args: TArgs): void => {
		const now = Date.now();
		const elapsed = now - lastCallTime;

		lastArgs = args;

		if (elapsed >= intervalMs) {
			// Enough time has passed, call immediately
			lastCallTime = now;
			fn(...args);
		} else if (!timer) {
			// Schedule call for remaining time
			timer = setTimeout(() => {
				timer = null;
				lastCallTime = Date.now();
				if (lastArgs) {
					fn(...lastArgs);
					lastArgs = null;
				}
			}, intervalMs - elapsed);
		}
		// If timer exists, lastArgs is updated and will be used when timer fires
	};

	const flush = (): void => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		if (lastArgs) {
			lastCallTime = Date.now();
			fn(...lastArgs);
			lastArgs = null;
		}
	};

	const cancel = (): void => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		lastArgs = null;
	};

	return { call, flush, cancel };
}

/**
 * Resolve on the next task. A hidden page holds timers back for a second or more, but not messages.
 * @internal
 */
export function nextTask(): Promise<void> {
	return new Promise<void>(resolve => {
		if (typeof document === "undefined" || !document.hidden) {
			setTimeout(resolve, 0);
			return;
		}
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			resolve();
		};
		port2.postMessage(null);
	});
}

/** Escape text for HTML or XML element content and quoted attribute values. @internal */
export function escapeHtml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Resolve on the next animation frame, or a timer when rAF stalls. A hidden page paints nothing, so it waits a task. @internal */
export function nextFrame(): Promise<void> {
	if (typeof document !== "undefined" && document.hidden) return nextTask();
	return new Promise<void>(resolve => {
		let settled = false;
		const finish = (): void => {
			if (settled) return;
			settled = true;
			resolve();
		};
		setTimeout(finish, 32);
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(finish);
	});
}

export interface UrlValidationResult {
	valid: boolean;
	error?: string;
}

/**
 * Validate that a URL is accessible before attempting to load it as an asset.
 * Uses HEAD request to check CORS and availability without downloading the full asset.
 * @internal
 */
export async function validateAssetUrl(url: string): Promise<UrlValidationResult> {
	// Basic URL format validation
	try {
		// eslint-disable-next-line no-new -- URL constructor validates format
		new URL(url);
	} catch {
		return { valid: false, error: "Invalid URL format" };
	}

	// Check accessibility via HEAD request
	try {
		const response = await fetch(url, { method: "HEAD", mode: "cors" });
		if (!response.ok) {
			return { valid: false, error: `URL returned ${response.status} ${response.statusText}` };
		}
		return { valid: true };
	} catch (error) {
		const message = error instanceof Error ? error.message : "URL not accessible";
		return { valid: false, error: message };
	}
}

/**
 * Cache-busting URL for loading media cross-origin. A response cached from a
 * non-CORS fetch (e.g. the same URL in a plain <img> on the host page) is
 * served without CORS headers and fails crossorigin loads; a query parameter
 * forces a fresh fetch. URLs that already carry a query string pass through
 * untouched — signed URLs break if any parameter is added.
 * @internal
 */
export function toLoadUrl(src: string): string {
	if (!src.startsWith("http") || src.includes("?")) return src;
	return `${src}?x-cors=1`;
}

const webkitVideoSrcs = new Map<string, Promise<string>>();

function isCrossOriginWebmInWebKit(url: string): boolean {
	if (navigator.vendor !== "Apple Computer, Inc.") return false;
	try {
		const { protocol, origin, pathname } = new URL(url, window.location.href);
		return protocol.startsWith("http") && origin !== window.location.origin && pathname.toLowerCase().endsWith(".webm");
	} catch {
		return false;
	}
}

async function fetchAsBlobUrl(url: string): Promise<string> {
	try {
		const response = await fetch(url, { mode: "cors" });
		if (response.ok) return URL.createObjectURL(await response.blob());
	} catch {
		// No CORS or unreachable: the element loads the original URL and reports its own failure.
	}
	webkitVideoSrcs.delete(url);
	return url;
}

/**
 * WebKit's WebM player skips the CORS check, so frames from a cross-origin WebM
 * taint canvas and WebGL even when the server sends CORS headers
 * (https://bugs.webkit.org/show_bug.cgi?id=242869). A blob: URL is same-origin,
 * so the check never runs.
 * @internal
 */
export function toVideoElementSrc(url: string): Promise<string> {
	if (!isCrossOriginWebmInWebKit(url)) return Promise.resolve(url);
	let src = webkitVideoSrcs.get(url);
	if (!src) {
		// ponytail: each WebM stays in memory for the page's lifetime; stream through MediaSource if long WebM sources appear.
		src = fetchAsBlobUrl(url);
		webkitVideoSrcs.set(url, src);
	}
	return src;
}

/**
 * After a media load failure, detect whether the URL is reachable but blocked
 * by missing CORS headers, and warn with the fix. Distinguishes a CORS
 * misconfiguration (fixable on the asset host) from a dead URL.
 * @internal
 */
export async function warnIfCorsBlocked(url: string, onBlocked?: () => void): Promise<void> {
	if (!url.startsWith("http")) return;
	try {
		await fetch(url, { method: "HEAD", mode: "cors" });
	} catch {
		try {
			await fetch(url, { method: "HEAD", mode: "no-cors" });
			onBlocked?.();
			console.warn(
				`[AssetLoader] "${url}" is reachable but its server does not send CORS headers, so the browser blocks it. ` +
					`Add a CORS rule to the bucket/CDN allowing this origin, or ingest the file with the Shotstack Ingest API.`
			);
		} catch {
			// Unreachable (network/DNS) — the load failure itself is the whole story
		}
	}
}
