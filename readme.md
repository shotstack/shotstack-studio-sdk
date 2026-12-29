# Shotstack Studio

[![npm version](https://img.shields.io/npm/v/@shotstack/shotstack-studio.svg)](https://www.npmjs.com/package/@shotstack/shotstack-studio)
[![License](https://img.shields.io/badge/license-PolyForm_Shield-blue.svg)](https://polyformproject.org/licenses/shield/1.0.0/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue.svg)](https://www.typescriptlang.org/)

A JavaScript SDK for browser-based video editing with timeline, canvas preview, and export.

## Interactive Examples

Try Shotstack Studio in your preferred framework:

[![TypeScript](https://img.shields.io/badge/TypeScript-StackBlitz-blue?style=for-the-badge&logo=typescript)](https://stackblitz.com/fork/github/shotstack/shotstack-studio-sdk-demos/tree/master/typescript)
[![React](https://img.shields.io/badge/React-StackBlitz-blue?style=for-the-badge&logo=react)](https://stackblitz.com/fork/github/shotstack/shotstack-studio-sdk-demos/tree/master/react)
[![Vue](https://img.shields.io/badge/Vue-StackBlitz-blue?style=for-the-badge&logo=vue.js)](https://stackblitz.com/fork/github/shotstack/shotstack-studio-sdk-demos/tree/master/vue)
[![Angular](https://img.shields.io/badge/Angular-StackBlitz-blue?style=for-the-badge&logo=angular)](https://stackblitz.com/fork/github/shotstack/shotstack-studio-sdk-demos/tree/master/angular)
[![Next.js](https://img.shields.io/badge/Next.js-StackBlitz-blue?style=for-the-badge&logo=next.js)](https://stackblitz.com/fork/github/shotstack/shotstack-studio-sdk-demos/tree/master/nextjs)

## Create a new project

The fastest way to get started is to scaffold a project. This creates a small app with the Studio SDK already set up, including the canvas, timeline, and controls.

```bash
npm create video-editor@latest
# or
npx create-video-editor
```

You'll be asked for a project name and a framework. The CLI then scaffolds the app, installs dependencies, starts the dev server, and opens a live editor in your browser.

```bash
npx create-video-editor my-video-editor
```

To skip the prompts, pass the project directory and framework directly:

```bash
npx create-video-editor my-editor --template react --yes
```

## Features

- Template-driven editing with undo/redo command model
- Canvas preview rendering
- Visual timeline with drag, resize, selection, and snapping
- Browser export pipeline via `VideoExporter`

## Installation

To add the SDK to an existing app, install it directly:

```bash
npm install @shotstack/shotstack-studio
```

```bash
yarn add @shotstack/shotstack-studio
```

## Quick Start

```typescript
import { Edit, Canvas, Controls, Timeline } from "@shotstack/shotstack-studio";

// 1) Load a template
const response = await fetch("https://shotstack-assets.s3.amazonaws.com/templates/hello-world/hello.json");
const template = await response.json();

// 2) Create core components
const edit = new Edit(template);
const canvas = new Canvas(edit);

// 3) Load canvas and edit
await canvas.load();
await edit.load();

// 4) Wire up a button of your own
document.querySelector("#add-title")?.addEventListener("click", () => {
  edit.addTrack(0, {
    clips: [
      {
        asset: {
          type: "rich-text",
          text: "Title",
          font: { family: "Work Sans", size: 72, weight: 600, color: "#ffffff", opacity: 1 },
          align: { horizontal: "center", vertical: "middle" }
        },
        start: edit.playbackTime,
        length: 5,
        width: 500,
        height: 200
      }
    ]
  });
});

// 5) Initialize the Timeline
const timelineContainer = document.querySelector("[data-shotstack-timeline]") as HTMLElement;
const timeline = new Timeline(edit, timelineContainer, { resizable: true });
await timeline.load();

// 6) Add keyboard controls
const controls = new Controls(edit);
await controls.load();

// 7) Add event handlers
edit.events.on("clip:selected", data => {
  console.log("Clip selected:", data);
});
```

The SDK draws the video and the timeline. Everything around them, such as buttons and panels, is yours.

Your HTML must include both containers:

```html
<button id="add-title">Add title</button>
<div data-shotstack-studio></div>
<div data-shotstack-timeline></div>
```

## Main Components

### Edit

`Edit` is the runtime editing session and source of truth for document mutations.

```typescript
import { Edit } from "@shotstack/shotstack-studio";

const edit = new Edit(templateJson);
await edit.load();

await edit.loadEdit(nextTemplateJson);

// Playback (seconds)
edit.play();
edit.pause();
edit.seek(2);
edit.stop();

// Mutations
await edit.addTrack(0, { clips: [] });
await edit.addClip(0, {
  asset: { type: "image", src: "https://example.com/image.jpg" },
  start: 0,
  length: 5
});
await edit.updateClip(0, 0, { length: 6 });
// Split at 4.2s (the playhead when time is omitted); a refusal resolves noop with a message saying why.
// Keyframes are cut too: the value is continuous at the cut, but an eased (bezier) keyframe crossing it restarts its easing on each side
if (edit.canSplitClip(0, 0, 4.2)) await edit.splitClip(0, 0, 4.2);
await edit.deleteClip(0, 0);

// History
await edit.undo();
await edit.redo();

// Clip operations
await edit.deleteTrack(0);

// Output settings
await edit.setOutputSize(1920, 1080);
await edit.setOutputFps(30);
await edit.setOutputFormat("mp4");
await edit.setOutputResolution("hd");
await edit.setOutputAspectRatio("16:9");
await edit.setTimelineBackground("#000000");

// Read state
const time = edit.playbackTime;
const playing = edit.isPlaying;
const clip = edit.getClip(0, 0);
const track = edit.getTrack(0);
const snapshot = edit.getEdit();
const durationSeconds = edit.totalDuration;
```

Each `html5` clip pre-renders all its frames when it loads, for smooth playback. An edit that is only captured with `edit.captureFrame()` can wait until it plays instead:

```typescript
const edit = new Edit(templateJson, { html5Prerender: "on-play" });
```

Captured frames are the same either way. Until the edit plays, the canvas shows each `html5` clip as a still of its frame at the playhead, in its layer and with its effects. Playback stays choppy until the frames are ready, so keep the default, `"on-load"`, for an edit that someone watches.

`edit.getPendingCaptures()` returns `{ pending, total, progress }`: how many `html5` clips are still preparing smooth playback, out of those that will play pre-rendered frames, and how far along they are, from 0 to 1 by frames baked. Failed clips, and an `"on-play"` edit's clips before it plays, count in neither number. The timeline shows a ring in each preparing clip. A player of your own can read it on the capture events, and a few times a second in between, since progress moves without them:

```typescript
const showPreparing = () => {
  const { pending, progress } = edit.getPendingCaptures();
  ring.hidden = pending === 0;
  ring.style.setProperty("--progress", String(progress));
};
edit.events.on("clip:captureStarted", showPreparing);
edit.events.on("clip:captureCompleted", showPreparing);
edit.events.on("clip:captureFailed", showPreparing);
setInterval(showPreparing, 250);
showPreparing();
```

A `blob:` address has no file name of its own, so add one after a `#`, for example `` `${URL.createObjectURL(file)}#photo.jpg` ``.

#### Events

Listen using string event names:

```typescript
const unsubscribeClipSelected = edit.events.on("clip:selected", data => {
  console.log("Selected clip", data.trackIndex, data.clipIndex);
});

edit.events.on("clip:updated", data => {
  console.log("Updated from", data.previous, "to", data.current);
});

edit.events.on("playback:play", () => {
  console.log("Playback started");
});

// Unsubscribe when no longer needed
unsubscribeClipSelected();
```

Available event names:

| Category              | Event Names                                                                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Playback              | `playback:play`, `playback:pause`                                                                                                                    |
| Timeline              | `timeline:updated`, `timeline:backgroundChanged`, `timeline:resized`                                                                                 |
| Clip lifecycle        | `clip:added`, `clip:selected`, `clip:updated`, `clip:deleted`, `clip:restored`, `clip:copied`, `clip:loadFailed`, `clip:unresolved`                  |
| Selection             | `selection:cleared`                                                                                                                                  |
| Edit state            | `edit:changed`, `edit:undo`, `edit:redo`                                                                                                             |
| Track                 | `track:added`, `track:removed`                                                                                                                       |
| Duration              | `duration:changed`                                                                                                                                   |
| Output                | `output:resized`, `output:resolutionChanged`, `output:aspectRatioChanged`, `output:fpsChanged`, `output:formatChanged`, `output:destinationsChanged` |
| Merge fields          | `mergefield:changed`                                                                                                                                 |
| `html5` pre-rendering | `clip:captureStarted`, `clip:captureCompleted`, `clip:captureFailed`                                                                                 |

A failed capture's `fallback` is `"static-placeholder"` when the clip shows a placeholder, or `"scaled-frames"` when a sharper pre-render failed and the clip keeps its current frames.

### Generating assets from prompts

An image, video or audio asset can carry a `prompt`. Rendering generates from the prompt;
`src`, when present, is the editor preview. Register a generator, then call
`generateClip` from your own button:

```typescript
edit.registerAssetGenerator(async ({ clipId, asset, signal }) => {
  const url = await myBackend.generate(asset, { signal });
  return { url };
});

await edit.generateClip(clipId);
```

Track progress with the events
`"clip:generationStarted"`, `"clip:generationCompleted"` and `"clip:generationFailed"`.

The SDK writes the returned URL to the clip, so the change is undoable and autosaves
like any other edit. It tracks whether a clip is generating or has failed, and shows
those states on the clip. Everything
else — which models exist, what they cost, what an error means — stays with the host.

Generation state is transient: it is never saved to the edit, never part of undo, and
gone on reload. Deleting a clip mid-generation aborts its request via the `signal`.

A prompt is the only thing that makes a clip generate. Add one to a plain `image`, `video`
or `audio` asset to make it generative; clear it and the clip keeps its current `src` and
stops generating, which is how you hold on to a result you want.

Generation is content-addressed, so the same prompt, model and options resolve to the same
asset on every render. A generator that does not go through Shotstack's own generation
hands back a preview that the render replaces.

### Canvas

`Canvas` renders the current edit.

```typescript
import { Canvas } from "@shotstack/shotstack-studio";

const canvas = new Canvas(edit);
await canvas.load();

canvas.centerEdit();
canvas.zoomToFit();
canvas.setZoom(1.25);
canvas.resize();
const zoom = canvas.getZoom();
canvas.dispose();
```

`zoomToFit(padding?)` defaults to 40 px around the edit, or 16 px when the primary pointer is touch.

On a touch screen the canvas refits itself when the screen rotates or folds, and keeps the user's zoom when only the height changes. With a mouse, call `resize()` yourself.

The selected clip has an outline, with handles that move, resize and rotate it. Leave them out with `new Canvas(edit, { selectionHandles: false })`, for a preview or for handles of your own.

### Timeline

`Timeline` provides visual clip editing.

The container must have an explicit CSS `height` (e.g. `height: 300px`) and `overflow: hidden`. Avoid `flex-grow` or `!important` on height — the resize handle sets height via inline style.

```typescript
import { Timeline } from "@shotstack/shotstack-studio";

const container = document.querySelector("[data-shotstack-timeline]") as HTMLElement;
const timeline = new Timeline(edit, container, { resizable: true });

await timeline.load();
timeline.zoomIn();
timeline.zoomOut();
timeline.dispose();
```

Pass `{ resizable: false }` to hide the drag handle. When enabled (default), a `timeline:resized` event fires with `{ height }` after the user finishes dragging or double-clicks to reset.

### Controls

`Controls` enables keyboard playback/edit shortcuts.

```typescript
import { Controls } from "@shotstack/shotstack-studio";

const controls = new Controls(edit);
await controls.load();
controls.dispose();
```

`load()` listens for key presses on `document`. Call `dispose()` when the editor is removed from the page.

### VideoExporter

`VideoExporter` exports a timeline render from the browser runtime.

```typescript
import { VideoExporter } from "@shotstack/shotstack-studio";

const exporter = new VideoExporter(edit, canvas);
await exporter.export("my-video.mp4", 25);
```

`exportBlob()` runs the same export without the progress overlay or the download and resolves with the MP4 `Blob`. `onProgress` receives a fraction from 0 to 1 and a stage label. Aborting the signal rejects with an `ExportError` whose `phase` is `cancelled`. The editor stays live while an export runs: changing the edit rejects the export with `phase` `export`, and so does playing, pausing or seeking once it has started drawing frames.

```typescript
import { ExportError } from "@shotstack/shotstack-studio";

const controller = new AbortController();
const file = await exporter
  .exportBlob({
    signal: controller.signal,
    onProgress: (fraction, stage) => console.log(`${Math.round(fraction * 100)}% ${stage}`)
  })
  .catch(error => {
    if (error instanceof ExportError && error.phase === "cancelled") return null;
    throw error;
  });
```

Before encoding, both methods check the edit for features the browser is known to draw differently from a cloud render. If they find any, they reject with an `ExportError` whose `phase` is `unsupported` and whose `issues` list each problem as `{ code, message, clipId? }`. `clipId` is the clip's `id` as returned by `edit.getEdit({ includeIds: true })`. A clip that failed to load, or whose asset is still loading after 30 seconds, rejects with `phase` `assets` and its `clipId` in `context`. Starting an export while another export of the same edit runs rejects with `phase` `init`, and a failure while encoding rejects with `phase` `export`.

| Code            | Reason                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `ai-pending`    | A prompt clip hasn't been generated yet                                                                      |
| `output-format` | `output.format` isn't `mp4`, or the edit sets `output.range` or `output.scaleTo`                             |
| `video-source`  | The browser can't decode a video (MP4 and WebM only)                                                         |
| `chroma-key`    | A video uses chroma key                                                                                      |
| `html`          | An `html` clip that isn't the plain text form, or any `html5` clip                                           |
| `effect`        | An effect without a preset in the editor                                                                     |
| `transition`    | A transition without a preset in the editor                                                                  |
| `font`          | A font that is neither built in (including the Google catalogue) nor loaded with the edit's `timeline.fonts` |
| `luma`          | A luma matte whose source is a video                                                                         |
| `too-long`      | The edit runs longer than five minutes, or than the shorter limit for sizes above 1080p (75 seconds at 4K)   |
| `browser`       | The browser can't encode H.264 at the output size, or AAC when the edit has audio                            |

## Merge Fields

Merge fields are template placeholders, typically in the form `{{ FIELD_NAME }}`.

```json
{
  "asset": {
    "type": "text",
    "text": "{{ TITLE }}"
  }
}
```

You can also subscribe to merge field events when integrations update merge data:

```typescript
edit.events.on("mergefield:changed", ({ fields }) => {
  console.log("Merge fields updated:", fields.length);
});
```

## API Reference

For schema-level details and type definitions, see the [Shotstack API Reference](https://shotstack.io/docs/api/#tocs_edit).

## License

PolyForm Shield License 1.0.0
