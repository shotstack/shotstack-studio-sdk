/** @jest-environment jsdom */

import { MessageChannel } from "node:worker_threads";
import { Html5Page, type PageFrame } from "@canvas/players/html5-page";

// jsdom neither navigates to a srcdoc nor delivers ports, so the page is written into the iframe and handed its port.
const channels: MessageChannel[] = [];
beforeEach(() => {
	Object.assign(globalThis, {
		MessageChannel: function openChannel() {
			const channel = new MessageChannel();
			channels.push(channel);
			return channel;
		}
	});
	jest.spyOn(HTMLIFrameElement.prototype, "srcdoc", "set").mockImplementation(function navigate(this: HTMLIFrameElement, html) {
		const win = this.contentWindow as Window & typeof globalThis;
		Object.assign(win, {
			postMessage: (_data: unknown, _origin: string, ports: unknown[]) =>
				win.dispatchEvent(Object.assign(new win.Event("message"), { source: win.parent, ports }))
		});
		win.document.open();
		win.document.write(html);
		win.document.close();
		this.dispatchEvent(new Event("load"));
	});
});

let page: Html5Page;
afterEach(() => {
	page.remove();
	// An open Node port keeps the test run alive.
	channels.splice(0).forEach(({ port1 }) => port1.close());
	jest.restoreAllMocks();
});

const openPage = async (head: string, body: string) => {
	page = new Html5Page(1080, 1920, document.body);
	const loaded = page.load(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`);
	await loaded;
	return page.iframe.contentDocument!;
};
const parse = ({ styles, body }: PageFrame) =>
	new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${styles}${body}</svg>`, "image/svg+xml");

it("gives the clip an origin of its own", async () => {
	await openPage("", "");

	expect(page.iframe.getAttribute("sandbox")).toBe("allow-scripts");
});

it("draws the page at each time asked for, whatever messages the clip listens for", async () => {
	await openPage(
		"<style>.a{}</style>",
		`<p></p><script>
			window.addEventListener("message", function (event) { event.stopImmediatePropagation(); document.body.id = "heard"; }, true);
			window.__shotstackSeek = function (ms) { document.querySelector("p").textContent = "at " + ms; };
		</script>`
	);
	await page.fontsReady();

	const frames = [parse((await page.draw(0.5))!), parse((await page.draw(1))!)];

	expect(frames.map(frame => frame.querySelector("p")?.textContent)).toEqual(["at 500", "at 1000"]);
	expect(frames.map(frame => frame.querySelector("style")?.textContent)).toEqual([".a{}", ".a{}"]);
	expect(frames[0].querySelector("body")?.id).toBe("");
	expect(frames[0].querySelector("body")?.getAttribute("style")).toContain("width:1080px;height:1920px");
});

it("draws nothing once another page replaces the one asked", async () => {
	await openPage("", "");

	const drawing = page.draw(0);
	page.open("<html><head></head><body></body></html>");

	expect(await drawing).toBeNull();
});

it("draws inline SVG backgrounds and CSS metacharacters as valid XML without changing their contents", async () => {
	const css = `.grain{background-image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22><rect/></svg>')} .label::before{content:'A & B < C ]]> D'}`;
	const doc = await openPage(`<style>${css}</style>`, "<div class='grain'>A &amp; B</div>");

	const parsed = parse((await page.draw(0))!);

	expect(parsed.querySelector("parsererror")).toBeNull();
	expect(parsed.querySelector("style")?.textContent).toBe(css);
	expect(parsed.querySelector("body")?.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
	expect(parsed.querySelector(".grain")?.textContent).toBe("A & B");
	expect(doc.head.querySelector("style")?.textContent).toBe(css);
});

it("leaves scripts out of the frame so their source can't break it", async () => {
	const doc = await openPage("", `<script>const unit = "\u0001";</script><div class="title">Shown</div>`);

	const parsed = parse((await page.draw(0))!);

	expect(parsed.querySelector("parsererror")).toBeNull();
	expect(parsed.querySelector("script")).toBeNull();
	expect(parsed.querySelector(".title")?.textContent).toBe("Shown");
	expect(doc.body.querySelector("script")).not.toBeNull();
});

it("paints canvas pixels into the frame as the canvas's own background", async () => {
	const doc = await openPage("", '<canvas style="border: 4px solid gold;"></canvas>');
	const canvas = doc.querySelector("canvas")!;
	canvas.toDataURL = () => "data:image/png;base64,AAAA";

	const style =
		parse((await page.draw(0))!)
			.querySelector("canvas")
			?.getAttribute("style") ?? "";

	expect(style).toMatch(/background-image: url\("?data:image\/png;base64,AAAA"?\)/);
	expect(style).toContain("background-size: 100% 100%");
	expect(style).toContain("border: 4px solid gold");
	expect(canvas.getAttribute("style")).toBe("border: 4px solid gold;");
});
