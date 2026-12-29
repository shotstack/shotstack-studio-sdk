const LOAD_TIMEOUT_MS = 10_000;
const REPLY_TIMEOUT_MS = 30_000;

/** A clip page's markup at one time. */
export interface PageFrame {
	styles: string;
	body: string;
}

type PageRequest = { type: "ready" } | { type: "draw"; ms: number; width: number; height: number };
type PageReply = { page?: number; styles?: string; body?: string; error?: string };

/**
 * The page's side of the player's private port. It runs ahead of the clip's own markup and script and listens in the
 * capture phase, so neither an unclosed tag nor a message listener in the clip can keep the port from it.
 */
export const html5PageScript = (page: number): string => `
(function () {
	document.currentScript.remove();
	var serializer = new XMLSerializer();
	var seekFailed = false;

	function draw(request) {
		try {
			if (typeof window.__shotstackSeek === "function") window.__shotstackSeek(request.ms);
		} catch (err) {
			if (!seekFailed) console.warn("[Html5Player] __shotstackSeek threw (further errors suppressed):", err);
			seekFailed = true;
		}
		document.body.getBoundingClientRect();
		var styles = Array.from(document.querySelectorAll("style"), function (el) { return serializer.serializeToString(el); }).join("");
		var body = document.body.cloneNode(true);
		// Scripts never run in an SVG image, and their source can hold characters XML forbids, which fail the frame.
		body.querySelectorAll("script").forEach(function (script) { script.remove(); });
		// A cloned canvas has no pixels. Painting them as its own background keeps every style that targets the canvas.
		// An SVG image runs without scripting, so it lays a canvas out as fallback content: an inline box with no
		// size of its own. Pinning display and the used size inline restores the layout of the live canvas.
		var sources = document.body.querySelectorAll("canvas");
		body.querySelectorAll("canvas").forEach(function (clone, i) {
			var used = window.getComputedStyle(sources[i]);
			clone.style.display = used.display === "inline" ? "inline-block" : used.display;
			clone.style.width = used.width;
			clone.style.height = used.height;
			try {
				clone.style.backgroundImage = 'url("' + sources[i].toDataURL() + '")';
				clone.style.backgroundSize = "100% 100%";
				clone.style.backgroundOrigin = "content-box";
				clone.style.backgroundRepeat = "no-repeat";
			} catch (err) {
				// a tainted canvas can't be read, so it stays blank
			}
		});
		var own = body.getAttribute("style") || "";
		body.setAttribute("style", "width:" + request.width + "px;height:" + request.height + "px;margin:0;overflow:hidden;" + own);
		return { styles: styles, body: serializer.serializeToString(body) };
	}

	window.addEventListener("message", function (event) {
		var port = event.ports[0];
		if (event.source !== window.parent || !port) return;
		event.stopImmediatePropagation();
		var sentStyles = null;
		port.onmessage = function (message) {
			if (message.data.type === "ready") {
				var reply = function () { port.postMessage({}); };
				Promise.resolve(document.fonts && document.fonts.ready).then(reply, reply);
				return;
			}
			try {
				var frame = draw(message.data);
				// Styles can carry megabytes of inlined fonts, so they cross only when they change.
				port.postMessage(frame.styles === sentStyles ? { body: frame.body } : frame);
				sentStyles = frame.styles;
			} catch (err) {
				port.postMessage({ error: String(err) });
			}
		};
		port.postMessage({ page: ${page} });
	}, true);
})();
`;

function createPageIframe(width: number, height: number): HTMLIFrameElement {
	const iframe = document.createElement("iframe");
	iframe.setAttribute("aria-hidden", "true");
	// Without allow-same-origin the page gets an origin of its own.
	iframe.setAttribute("sandbox", "allow-scripts");
	// Chrome stops requestAnimationFrame in a cross-origin iframe that is wholly out of view, so one transparent pixel stays in.
	iframe.style.cssText =
		`position:fixed;left:${1 - width}px;top:0;width:${width}px;height:${height}px;opacity:0;` +
		`border:0;margin:0;padding:0;pointer-events:none;background:transparent`;
	return iframe;
}

/** An html5 clip's page, in an iframe the player reaches only by message. */
export class Html5Page {
	public readonly iframe: HTMLIFrameElement;
	// Counts the pages opened. A page replaced before it finished loading can still fire its load event.
	private opened: number = 0;
	private port: MessagePort | null = null;
	private settle: ((reply: PageReply | null) => void) | null = null;
	private readonly loading = new Set<() => void>();
	private styles: string = "";

	constructor(
		private readonly width: number,
		private readonly height: number,
		mount: HTMLElement
	) {
		this.iframe = createPageIframe(width, height);
		this.iframe.addEventListener("load", () => this.connect());
		mount.appendChild(this.iframe);
	}

	/** Starts loading a page in place of the one before. */
	public open(srcdoc: string): void {
		this.disconnect();
		this.opened += 1;
		this.iframe.srcdoc = srcdoc.replace("<head>", () => `<head><script>${html5PageScript(this.opened)}</script>`);
	}

	/** Opens a page and resolves once it, or one that replaces it, has loaded. */
	public load(srcdoc: string): Promise<void> {
		this.open(srcdoc);
		return new Promise((resolve, reject) => {
			let timer: number = 0;
			const onLoad = (): void => {
				window.clearTimeout(timer);
				resolve();
			};
			timer = window.setTimeout(() => {
				this.loading.delete(onLoad);
				reject(new Error(`iframe load timed out after ${LOAD_TIMEOUT_MS}ms — user JS may have hung`));
			}, LOAD_TIMEOUT_MS);
			this.loading.add(onLoad);
		});
	}

	public async fontsReady(): Promise<void> {
		await this.request({ type: "ready" });
	}

	/** The page at a time, or null once another page replaces it. */
	public async draw(seconds: number): Promise<PageFrame | null> {
		const reply = await this.request({ type: "draw", ms: seconds * 1000, width: this.width, height: this.height });
		if (!reply) return null;
		if (reply.error !== undefined) throw new Error(`The clip's page couldn't be drawn: ${reply.error}`);
		this.styles = reply.styles ?? this.styles;
		return { styles: this.styles, body: reply.body ?? "" };
	}

	public remove(): void {
		this.disconnect();
		this.iframe.remove();
	}

	private connect(): void {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = ({ data }: MessageEvent<PageReply>) => {
			if (data.page === undefined) {
				this.settle?.(data);
			} else if (data.page === this.opened) {
				this.port = port1;
				this.loading.forEach(onLoad => onLoad());
				this.loading.clear();
			} else {
				port1.close();
			}
		};
		// The page's origin is opaque, so no target origin can name it.
		this.iframe.contentWindow?.postMessage(null, "*", [port2]);
	}

	private disconnect(): void {
		this.settle?.(null);
		this.port?.close();
		this.port = null;
	}

	private request(request: PageRequest): Promise<PageReply | null> {
		this.settle?.(null);
		const { port } = this;
		if (!port) return Promise.resolve(null);
		return new Promise((resolve, reject) => {
			const timer = window.setTimeout(() => {
				this.settle = null;
				reject(new Error(`The clip's page didn't answer within ${REPLY_TIMEOUT_MS}ms`));
			}, REPLY_TIMEOUT_MS);
			this.settle = reply => {
				window.clearTimeout(timer);
				this.settle = null;
				resolve(reply);
			};
			port.postMessage(request);
		});
	}
}
