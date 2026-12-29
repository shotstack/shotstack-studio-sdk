// Opens examples/small-layout in Chromium, at a desktop's size and as a phone, and checks what a person would see.
// It uses dist, so build first. CHROME_PATH names the browser if it isn't found.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

const sizes = [
	{ name: "desktop", width: 1280, height: 800, touch: false },
	{ name: "phone", width: 390, height: 844, touch: true }
];
const names = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];
const chrome = [
	process.env.CHROME_PATH,
	...process.env.PATH.split(delimiter).flatMap(folder => names.map(name => join(folder, name))),
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].find(path => path && existsSync(path));
if (!chrome) throw new Error("No Chromium found: set CHROME_PATH to one");

const pictures = mkdtempSync(join(tmpdir(), "check-layout-"));
const working = join(pictures, "working");
let failures = 0;

async function check(name, run) {
	try {
		// Something that never ends in the page would hold the script
		const late = wait(40_000, null, { ref: false }).then(() => Promise.reject(new Error("It didn't end in 40 seconds")));
		await Promise.race([run(), late]);
		console.log(`  ok    ${name}`);
	} catch (error) {
		failures += 1;
		console.log(`  FAIL  ${name}\n        ${error.message}`);
	}
}

/** Asks until nothing is wrong, and fails with what still is after ten seconds. */
async function until(whatIsWrong) {
	for (const end = Date.now() + 10_000; ; await wait(50)) {
		const wrong = await whatIsWrong();
		if (!wrong) return;
		if (Date.now() > end) throw new Error(wrong);
	}
}

async function openTab(port, { width, height, touch }) {
	const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/new`, { method: "PUT" })).json();
	const socket = new WebSocket(webSocketDebuggerUrl);
	await once(socket, "open");
	const answers = [];
	const errors = [];
	socket.addEventListener("message", ({ data }) => {
		const { id, result, error, method, params } = JSON.parse(data);
		if (id) answers[id - 1](error ? Promise.reject(new Error(error.message)) : result);
		if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
		if (method === "Runtime.consoleAPICalled" && params.type === "error") errors.push(params.args.map(arg => arg.value ?? arg.description).join(" "));
		if (method === "Log.entryAdded" && params.entry.level === "error") errors.push(`${params.entry.text} ${params.entry.url ?? ""}`);
	});
	const send = (method, params = {}) =>
		new Promise(resolve => {
			const id = answers.push(resolve);
			socket.send(JSON.stringify({ id, method, params }));
		});

	/** Runs a function in the page, where it has the page's globals and nothing of this file's. */
	const inPage = async (run, ...args) => {
		const expression = `(${run})(...${JSON.stringify(args)})`;
		const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
		if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
		return result.value;
	};
	/** Presses the middle of the first one in view that has the text, with a finger or a mouse. */
	const press = async (selector, text) => {
		const at = await inPage(
			(wanted, words) => {
				const found = [...document.querySelectorAll(wanted)].find(element => element.checkVisibility() && element.textContent.includes(words));
				const { x, y, width: wide, height: tall } = found?.getBoundingClientRect() ?? {};
				return found && { x: x + wide / 2, y: y + tall / 2 };
			},
			selector,
			text
		);
		if (!at) throw new Error(`There is no "${text}" to press`);
		if (touch) {
			await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
			await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		} else {
			for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
		}
	};
	const screenshot = async clip => (await send("Page.captureScreenshot", clip && { clip: { ...clip, scale: 1 } })).data;
	/** What the canvas shows on screen: how many colours, and the one in its middle */
	const seen = async () => {
		const box = await inPage(() => document.querySelector("canvas").getBoundingClientRect().toJSON());
		return inPage(
			async png => {
				const { data, width, height } = await pixelsOf(png);
				const middle = 4 * (Math.floor(height / 2) * width + Math.floor(width / 2));
				return { colours: new Set(new Uint32Array(data.buffer)).size, middle: [...data.slice(middle, middle + 3)] };
			},
			`data:image/png;base64,${await screenshot(box)}`
		);
	};

	for (const domain of ["Page", "Runtime", "Log"]) await send(`${domain}.enable`);
	await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: touch ? 2 : 1, mobile: touch });
	await send("Emulation.setTouchEmulationEnabled", { enabled: touch });
	return { send, inPage, press, screenshot, seen, errors };
}

async function checkAt(size, port, url) {
	const { send, inPage, press, screenshot, seen, errors } = await openTab(port, size);
	const save = async name => writeFileSync(join(pictures, `${name}.png`), await screenshot(), "base64");
	const showsOnly = async (wanted, when) => {
		const shown = await inPage(() => {
			const controls = [...document.querySelectorAll("button, input")].filter(control => control.checkVisibility());
			return controls.map(({ textContent, type }) => textContent || type).join(", ");
		});
		if (shown !== wanted) throw new Error(`${when} there should be ${wanted}: there is ${shown}`);
	};
	const lacksClips = wanted => () =>
		inPage(count => {
			const clips = [...document.querySelectorAll("#editor .ss-clip")].filter(clip => clip.checkVisibility() && clip.offsetWidth > 20);
			return clips.length !== count && `The timeline shows ${clips.length} of ${count} clips`;
		}, wanted);
	console.log(`${size.name}, ${size.width} × ${size.height}`);

	await check("1  the editor opens, with a picture on the canvas and its clips on the timeline", async () => {
		await send("Page.navigate", { url });
		await until(() => inPage(() => document.readyState !== "complete" && "The page is still loading"));
		await inPage(async () => {
			globalThis.pixelsOf = async source => {
				const image = await createImageBitmap(source instanceof HTMLVideoElement ? source : await (await fetch(source)).blob());
				const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
				context.drawImage(image, 0, 0);
				return context.getImageData(0, 0, image.width, image.height);
			};
			// The page's own copies of both modules, so `edit`, `editor` and `openStudio` here are the example's
			const sdk = performance.getEntriesByType("resource").find(({ name }) => name.includes("shotstack-studio.es.js"));
			Object.assign(globalThis, await import(sdk.name), await import("/main.ts"));
		});
		await until(async () => {
			const { colours } = await seen();
			return colours < 5000 && `The canvas shows ${colours} colours, too few for a photo`;
		});
		await until(lacksClips(3));
	});

	await check("2  Play and Split work, and the plugin's button comes with a selected clip and changes it", async () => {
		await showsOnly("Play, Background", "Before a clip is selected");
		await press(".tracks .ss-clip", "mountain");
		await until(() => inPage(() => !document.querySelector(".tracks .ss-clip.selected") && "The press selected no clip"));
		await save(size.name);

		await press("button", "Play");
		await until(() => inPage(() => edit.playbackTime === 0 && "Play left the playhead where it was"));
		await press("button", "Pause");
		await until(() => inPage(() => (edit.isPlaying || edit.playbackTime === edit.totalDuration) && "Pause let it play to the end"));
		await inPage(() => edit.seek(2));
		await press("button", "Split");
		await until(() => inPage(() => edit.getEdit().timeline.tracks[1].clips.length !== 3 && "Split left the clip in one piece"));
		await inPage(async () => {
			await edit.undo();
			edit.seek(0);
		});

		const { colours } = await seen();
		await press("button", "Black and white");
		await until(() => inPage(() => edit.getClip(1, 0).filter !== "greyscale" && "The clip kept its colours"));
		await until(async () => (await seen()).colours > colours / 2 && "The canvas kept its colours");
	});

	await check("3  the plugin's panel opens and changes the background, and goes with the plugin, as its button does", async () => {
		await press("button", "Background");
		await until(() => inPage(() => !document.querySelector(".panel input")?.checkVisibility() && "The panel shows no colour to pick"));
		await save(`${size.name}-panel`);
		await inPage(() => {
			// The browser's own colour picker is out of a script's reach
			const input = document.querySelector(".panel input");
			input.value = "#204060";
			input.dispatchEvent(new Event("change"));
		});
		await until(() => inPage(() => edit.getTimelineBackground() !== "#204060" && "The colour picked left the background as it was"));
		await inPage(async () => {
			await edit.undo();
			edit.removePlugin("acme-colour");
		});
		await showsOnly("Play, Split", "Without the plugin");
	});

	await check("4  the canvas and the timeline follow their containers, larger and smaller", async () => {
		const steps = [
			["100%", 340],
			["70%", 160],
			["100%", 240]
		];
		for (const step of steps) {
			await inPage(
				(width, height) => {
					document.querySelector("#editor").style.width = width;
					document.querySelector(".tracks").style.height = `${height}px`;
				},
				...step
			);
			await until(() =>
				inPage(height => {
					const [editor, stage, canvas, tracks, timeline] = ["#editor", ".stage", ".stage canvas", ".tracks", ".tracks .ss-html-timeline"].map(
						selector => {
							const { x, y, width, height: tall } = document.querySelector(selector).getBoundingClientRect();
							return [x, y, width, tall].map(Math.round);
						}
					);
					if (tracks[2] !== editor[2] || tracks[3] !== height) return `The tracks are ${tracks}, not ${editor[2]} by ${height}`;
					if (document.querySelector("#editor").scrollHeight > editor[3]) return `The stage pushes the editor past its ${editor[3]} px`;
					if (`${canvas}` !== `${stage}`) return `The canvas is at ${canvas} in a stage at ${stage}`;
					return `${timeline}` !== `${tracks}` && `The timeline is at ${timeline} in tracks at ${tracks}`;
				}, step[1])
			);
		}
	});

	await check("5  closing during an export empties the page at once, and still gives a video of the edit", async () => {
		const wrong = await inPage(async () => {
			// Without a GPU a frame can take 50 ms to draw, so few of them
			await edit.setOutputFps(12);
			const drawn = await pixelsOf(await edit.captureFrame({ time: 6 }));
			edit.seek(0);
			let ended = false;
			const { promise: drawing, resolve } = Promise.withResolvers();
			const file = editor.exportBlob({ onProgress: fraction => fraction > 0.3 && resolve() }).finally(() => {
				ended = true;
			});
			await Promise.race([drawing, file]);
			const closed = editor.close().then(() => ended);
			if (ended) return "The export ended before the editor closed";
			if (document.querySelector("#editor").childElementCount || document.querySelector("canvas")) return "Closing left the editor in the page";
			if (!(await closed)) return "The editor closed before its file was there";

			const video = document.createElement("video");
			const heard = name =>
				new Promise((done, reject) => {
					video.addEventListener(name, done);
					video.addEventListener("error", () => reject(new Error(`The file doesn't play: ${video.error.message}`)));
				});
			video.src = URL.createObjectURL(await file);
			await heard("loadeddata");
			const { videoWidth, videoHeight, duration } = video;
			if (`${videoWidth} ${videoHeight} ${Math.round(duration)}` !== "1280 720 8")
				return `The file is ${videoWidth} × ${videoHeight}, ${duration} s long`;
			video.currentTime = 6;
			await heard("seeked");
			const { data } = await pixelsOf(video);
			const off = data.reduce((sum, value, index) => sum + Math.abs(value - drawn.data[index]), 0) / data.length;
			// The encoder makes it about 4. A black file would be 96, and one stuck on the first photo 39.
			return off < 15 ? null : `At 6 s the file is ${off.toFixed(1)} of 255 away from the canvas`;
		});
		if (wrong) throw new Error(wrong);
	});

	await check("6  the same edit opens in a second layout, with its picture, its undo and an HTML5 clip that still draws", async () => {
		const showsInTheMiddle = colour => async () => {
			const { middle } = await seen();
			return middle.some((value, index) => Math.abs(value - colour[index]) > 12) && `The middle of the canvas is ${middle}, not ${colour}`;
		};
		await inPage(async () => {
			// Check 5 closed it, if it got that far
			await editor.close();
			globalThis.editor = await openStudio(document.querySelector("#editor"), { edit, layout: (await import("/layout.ts")).default });
			globalThis.square = colour => ({ type: "html5", html: "", css: `body { margin: 0; background: ${colour}; }`, js: "" });
			edit.clearSelection();
			await edit.addTrack(0, { clips: [{ asset: square("rgb(0, 160, 0)"), start: 0, length: 1, width: 200, height: 200 }] });
		});
		await until(showsInTheMiddle([0, 160, 0]));

		const wrong = await inPage(async () => {
			const before = await pixelsOf(await edit.captureFrame());
			await editor.close();
			const host = document.querySelector("#editor");
			if (host.childElementCount) return "Closing left the editor in the page";
			const layout = {
				name: "second-layout",
				mount(root, { canvas, timeline }) {
					root.innerHTML = `<div style="display: flex; height: 100%"><div class="left" style="flex: 2"></div><div class="right" style="flex: 1"></div></div>`;
					canvas.mount(root.querySelector(".left"));
					timeline.mount(root.querySelector(".right"));
				}
			};
			globalThis.editor = await openStudio(host, { edit, layout });
			const after = await pixelsOf(await edit.captureFrame());
			const changed = after.data.filter((value, index) => Math.abs(value - before.data[index]) > 2).length;
			return changed && `The second layout draws ${changed} values of the picture otherwise`;
		});
		if (wrong) throw new Error(wrong);
		await until(showsInTheMiddle([0, 160, 0]));
		await until(lacksClips(4));

		await inPage(async () => void (await edit.updateClip(0, 0, { asset: square("rgb(0, 0, 200)") })));
		await until(showsInTheMiddle([0, 0, 200]));

		const left = await inPage(async () => {
			while (edit.canUndo) await edit.undo();
			return `${edit.getEdit().timeline.tracks.length} tracks, filter ${edit.getClip(1, 0).filter}`;
		});
		if (left !== "2 tracks, filter undefined") throw new Error(`Undoing the changes made in both layouts left ${left}`);
	});

	await check("nothing logs an error", async () => {
		if (errors.length) throw new Error(errors.join("\n        "));
	});
	await send("Page.close");
}

const root = fileURLToPath(new URL("../examples/small-layout", import.meta.url));
const server = await createServer({ root, configFile: false, cacheDir: join(working, "vite"), logLevel: "warn", server: { host: "127.0.0.1" } });
const profile = join(working, "profile");
const flags = ["--headless=new", "--no-first-run", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--remote-debugging-port=0"];
const browser = spawn(chrome, [...flags, `--user-data-dir=${profile}`], { stdio: "ignore" });
try {
	await server.listen();
	const portFile = join(profile, "DevToolsActivePort");
	await until(() => !existsSync(portFile) && `${chrome} didn't start`);
	const [port] = readFileSync(portFile, "utf8").split("\n");
	for (const size of sizes) await checkAt(size, port, server.resolvedUrls.local[0]);
	console.log(`Pictures in ${pictures}`);
} finally {
	if (browser.exitCode === null) {
		browser.kill();
		await once(browser, "exit");
	}
	await server.close();
	rmSync(working, { recursive: true, force: true });
}
process.exitCode = failures ? 1 : 0;
