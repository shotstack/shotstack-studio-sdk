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

- A whole editor from one call, in a ready-made layout or one of your own
- Template-driven editing with undo/redo command model
- Canvas preview rendering
- Visual timeline with drag, resize, selection, and snapping
- Plugins that add buttons, panels, keys, canvas tools and timeline drawings
- MP4 export in the browser

## Installation

To add the SDK to an existing app, install it directly:

```bash
npm install @shotstack/shotstack-studio@rc
```

```bash
yarn add @shotstack/shotstack-studio@rc
```

## Quick Start

`openStudio` puts a video editor in an element of your page. Give it the video, as an `Edit`, and a layout. The layout is your own HTML, and it says where the canvas and the timeline go. For an editor that is finished already, use a [ready-made one](#ready-made-layouts-and-plugins).

```typescript
import { Edit, openStudio, type Layout } from "@shotstack/shotstack-studio";

// 1) The video
const edit = new Edit({
  timeline: {
    tracks: [
      {
        clips: [{ asset: { type: "image", src: "https://shotstack-assets.s3.amazonaws.com/images/woods1.jpg" }, start: 0, length: 5 }]
      }
    ]
  },
  output: { format: "mp4", size: { width: 1280, height: 720 } }
});

// 2) What the editor looks like
const layout: Layout = {
  name: "my-layout",
  mount(root, { actions, canvas, timeline }) {
    root.innerHTML = `
      <div style="display: flex; flex-direction: column; height: 100%">
        <div class="stage" style="flex: 1"></div>
        <button>Play or pause</button>
        <div class="tracks" style="height: 240px"></div>
      </div>`;
    canvas.mount(root.querySelector(".stage")!);
    timeline.mount(root.querySelector(".tracks")!);
    root.querySelector("button")!.addEventListener("click", () => actions.run("playback.toggle"));
  }
};

// 3) Open it
const editor = await openStudio(document.querySelector("#editor")!, { edit, layout });
```

The element needs a height:

```html
<body style="margin: 0">
  <div id="editor" style="height: 100vh"></div>
</body>
```

The SDK draws the video and the timeline, and brings the keyboard shortcuts. Everything around them, such as buttons and panels, belongs to the layout.

- The canvas and the timeline follow the size of the element they are mounted in. A canvas whose element has no height is 200 px high, and a timeline is as high as its tracks.
- Mount the timeline in the flex or grid item itself: in a `height: 100%` box inside the item, it makes the item grow to fit every track, unless the item has `min-height: 0`.
- `mount` receives everything a [plugin's](#plugins) `setup` does, plus `whenOpen()`, `canvas.mount()` and `timeline.mount()`. The edit may still be loading: `whenOpen()` resolves once it has loaded. The `signal` it receives aborts when the editor closes.
- Call `canvas.mount()` before `mount` returns: a framework that draws its elements later leaves `openStudio` resolved with no canvas, so an export at once is refused.
- `await editor.exportBlob()` gives you an MP4 of the edit. [Exporting](#exporting) shows its progress and how to cancel it.
- `await editor.close()` takes the editor out of the page. The edit stays loaded, so you can open it again, in another layout too, and undo what was done before. Call `edit.dispose()` when you have finished with it.
- `openStudio` also takes a `signal`, which closes the editor when it aborts. If the edit or the layout fails as it opens, the promise rejects and nothing is left in the page. A later failure, such as a promise from `mount` that rejects once the editor is open, is logged, and the editor stays.

In React, open the editor in an effect, and abort its `signal` as the effect cleans up. An effect that runs twice, as in Strict Mode, leaves an empty page without the `signal`.

```tsx
function VideoEditor({ edit }: { edit: Edit }) {
  const element = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    openStudio(element.current!, { edit, layout, signal: controller.signal }).catch(error => {
      // An opening that is aborted rejects too
      if (!controller.signal.aborted) console.error(error);
    });
    return () => controller.abort();
  }, [edit]);

  return <div ref={element} style={{ height: "100vh" }} />;
}
```

[`examples/small-layout`](examples/small-layout) goes further, with panels, buttons for the selected clip and a phone's screen. To try it, clone this repository and run `npm install`, `npm run build` and `npx vite examples/small-layout`.

### Ready-made layouts and plugins

Two layouts are packages of their own, with their panels, buttons and a phone's screen:

- [`@shotstack/studio-design-first`](https://www.npmjs.com/package/@shotstack/studio-design-first) has pages of pictures with text on top, for posts and slideshows.
- [`@shotstack/studio-timeline-first`](https://www.npmjs.com/package/@shotstack/studio-timeline-first) has clips on tracks, for cutting footage together.

```bash
npm install @shotstack/shotstack-studio@rc @shotstack/studio-timeline-first@rc
```

```typescript
import timelineFirst from "@shotstack/studio-timeline-first";

const editor = await openStudio(document.querySelector("#editor")!, { edit, layout: timelineFirst });
```

Each of these [plugins](#plugins) adds its panels and buttons to either layout:

| Package                                                                                  | What it adds                                      |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [`@shotstack/studio-media`](https://www.npmjs.com/package/@shotstack/studio-media)       | People's own pictures, videos and sounds          |
| [`@shotstack/studio-brand`](https://www.npmjs.com/package/@shotstack/studio-brand)       | Your brand's colours, logos and fonts             |
| [`@shotstack/studio-ai`](https://www.npmjs.com/package/@shotstack/studio-ai)             | Pictures, video, voices and music made from words |
| [`@shotstack/studio-director`](https://www.npmjs.com/package/@shotstack/studio-director) | A chat that edits the video                       |
| [`@shotstack/studio-project`](https://www.npmjs.com/package/@shotstack/studio-project)   | A name, saving and an Export button               |

## Main Components

`openStudio` makes the canvas, the timeline and the keyboard controls for you. Each is also a class of its own, for a page that needs only one of them.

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
await edit.addTrack(0, { clips: [{ asset: { type: "text", text: "Hello" }, start: 0, length: 5 }] });
await edit.addClip(1, {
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
await edit.setOutput({ resolution: "sd", fps: 25 }); // One undo step and one edit:changed
await edit.setTimelineBackground("#000000");

// Read state
const time = edit.playbackTime;
const playing = edit.isPlaying;
const clip = edit.getClip(0, 0);
const track = edit.getTrack(0);
const snapshot = edit.getEdit();
const durationSeconds = edit.totalDuration;
const { width, height } = edit.getOutputSize();
```

A mutation or `loadEdit()` the edit can't resolve, such as a `start` of `alias://intro` when no clip has that alias, rejects and leaves the edit as it was.

`updateClip()` merges what you give it into the clip, and removes a value set to `undefined`: `{ transition: undefined }` takes a clip's transitions off, where `{ transition: {} }` changes nothing.

Changes run one at a time. `updateClip()` changes the clip that has that place when you call it, and `deleteClip()` the one that has it when its turn comes. A change whose edit another `loadEdit()` has replaced by then resolves `{ status: "noop", message }`.

`edit.canUndo` and `edit.canRedo` say whether there is a change to take back or to make again. Read them again on each `edit:changed`.

`loadEdit()` starts a new undo history. It keeps the one there only when the edit it loads has the same kinds of clip in the same places, and the same fonts, merge fields and soundtrack.

An edit needs at least one clip. An editor that starts blank can open one without:

```typescript
const edit = new Edit({ timeline: { tracks: [] }, output: { format: "mp4", size: { width: 1280, height: 720 } } }, { allowEmpty: true });
```

While it has no clips, the canvas shows the background, the length is 0 and nothing plays. The last clip can be deleted, and `loadEdit()` takes an edit without clips too. `getEdit()` gives the edit as it is, so one saved without clips opens again only with `allowEmpty`. A cloud render refuses an edit without clips, or with an empty track.

When the editor leaves the page, `await editor.close()`, or dispose the timeline, controls and canvas you made yourself. Then call `edit.dispose()`. It stops the edit's audio and video and removes its plugins.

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

#### How a clip plays

The types of a clip's fields, such as `position`, `offset` and `fit`, come from this package's own dependency `@shotstack/schemas`, which describes each.

- At a constant `speed`, a clip plays its file from `speed × (trim + time)`, with `time` counted from the clip's start. At `speed: 2`, a `trim` of 3 starts 6 seconds into the file.
- The first track is on top. Clips on one track can overlap: the one that starts later is on top, and of clips that start together, the last in the list. The [`clip.layer`](#actions-keys-and-gestures) action changes what is on top.
- A clip with `duck` needs a plain number for its `volume`, not keyframes.
- `transition.in` and `transition.out` take a name, which sets the length too. Add `Slow` or `Fast` to any name but `zoom`, as in `fadeSlow`:

| Transition                                                                                                               | Seconds | `Slow` | `Fast` |
| ------------------------------------------------------------------------------------------------------------------------ | ------- | ------ | ------ |
| `fade`, `reveal`, `wipeLeft`, `wipeRight`                                                                                | 1       | 2      | 0.5    |
| `slide` or `carousel`, then `Left`, `Right`, `Up` or `Down`                                                              | 0.5     | 1      | 0.25   |
| `shuffle`, then `TopLeft`, `TopRight`, `BottomLeft`, `BottomRight`, `LeftTop`, `LeftBottom`, `RightTop` or `RightBottom` | 1       | 2      | 0.5    |
| `zoom`                                                                                                                   | 0.4     |        |        |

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
`src`, when present, is the editor preview. A [plugin](#plugins) registers your AI provider
as the edit's generator, then you call `generateClip` from your own button:

```typescript
const myGenerator: StudioPlugin = {
  name: "my-generator",
  setup(studio) {
    studio.generation.register({
      generate: async ({ asset, signal }) => ({ url: await myBackend.generate(asset, { signal }) })
    });
  }
};

edit.use(myGenerator);
await edit.generateClip(clipId);
```

The returned file replaces the clip's `prompt`, `model` and `options`; register with
`keepPrompt: true` to keep them beside `src`, which suits a generator that runs Shotstack's
own models. [Generating assets](#generating-assets) under Plugins covers prices and settings.

Track progress with the events
`"clip:generationStarted"`, `"clip:generationCompleted"` and `"clip:generationFailed"`.

Pass a model catalogue as `catalogue` and plugins can list its
models and options. Entries must include their option schema; those without one are ignored. The
[Edit API](https://shotstack.io/docs/api/#shotstack-edit) returns this shape from
`GET /models?expand=options`. The SDK stores a snapshot; fetching it is up to you. For a newer
one, remove the plugin and install it again, which cancels the generations under way.

The SDK writes the returned URL to the clip, so the change is undoable and autosaves
like any other edit. It tracks whether a clip is generating or has failed, and shows
those states on the clip. Everything
else — which models exist, what they cost, what an error means — stays with the host.

Generation state is transient: it is never saved to the edit, never part of undo, and
gone on reload. Deleting a clip mid-generation aborts its request via the `signal`.

A prompt is the only thing that makes a clip generate. Add one to a plain `image`, `video`
or `audio` asset to make it generative; clear it and the clip keeps its current `src`,
which is how you hold on to a result you want. A generation under way still runs to its
end, but a clip without a prompt doesn't take its file, or show that it runs or has failed.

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

You can call `dispose()` while `load()` is still running. That load then resolves with nothing left on the page, and a new `Canvas` can load in its place. Calling `load()` again moves the canvas out of the container it had and into the current one.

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

### Exporting

`editor.exportBlob()` draws an open editor's video in the browser and resolves with the MP4 as a `Blob`, for you to save or upload. It is on the editor that `openStudio` returns and not in what a layout receives, so a layout can't export by itself: its host gives it a button, through a [plugin](#buttons-and-panels) for example. Browsers encode video only on a page served over https or from localhost, and on any other the export rejects with the code `browser`.

```typescript
import { ExportError } from "@shotstack/shotstack-studio";

const controller = new AbortController();
const file = await editor
  .exportBlob({
    signal: controller.signal,
    onProgress: (fraction, stage) => console.log(`${Math.round(fraction * 100)}% ${stage}`)
  })
  .catch(error => {
    if (error instanceof ExportError && error.phase === "cancelled") return null;
    throw error;
  });
```

`onProgress` receives a fraction from 0 to 1 and a stage label. Aborting the signal rejects with an `ExportError` whose `phase` is `cancelled`.

The editor stays live while an export runs. Changing the edit once its files have loaded rejects the export with `phase` `export`, and so does playing, pausing or seeking once it has started drawing frames. Closing the editor lets the file finish: the page is cleared at once, and `close()` resolves after the file is there.

For a page with a `Canvas` of its own, `VideoExporter` has the same `exportBlob()`. Its `export()` shows a progress overlay and downloads the file:

```typescript
import { VideoExporter } from "@shotstack/shotstack-studio";

const exporter = new VideoExporter(edit, canvas);
await exporter.export("my-video.mp4", 25);
```

Before encoding, an export checks the edit for features the browser is known to draw differently from a cloud render. If it finds any, it rejects with an `ExportError` whose `phase` is `unsupported` and whose `issues` list each problem as `{ code, message, clipId? }`. `clipId` is the clip's `id` as returned by `edit.getEdit({ includeIds: true })`. A clip that failed to load rejects with `phase` `assets` and its `clipId` in `context`, and so does an export that has waited 30 seconds for files, plugins and pictures under way, with a `clipId` only when a clip is still loading. Starting an export while another export of the same edit runs rejects with `phase` `init`, and so does an export of an edit without clips, and `editor.exportBlob()` once the editor closes or when its layout shows no canvas. A failure while encoding rejects with `phase` `export`.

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

Plugins read and change the fields with the `merge` [actions](#actions-keys-and-gestures) and `clips.mergeFields`.

You can also subscribe to merge field events when integrations update merge data:

```typescript
edit.events.on("mergefield:changed", ({ fields }) => {
  console.log("Merge fields updated:", fields.length);
});
```

## Theme

The editor's colours, corners and fonts are CSS variables. Set them on `:root`, or on an element holding the editor. Our defaults have no specificity, so your rule wins wherever it sits in the page.

```css
:root {
  --ss-accent: #7c3aed;
  --ss-timeline-bg: #18181b;
  --ss-timeline-fg: #fafafa;
}
```

| Variable                    | Default   | Colours                                                                |
| --------------------------- | --------- | ---------------------------------------------------------------------- |
| `--ss-timeline-bg`          | `#ffffff` | The timeline                                                           |
| `--ss-timeline-fg`          | `#1f2937` | Its text, focus rings, and the time shown while dragging a clip        |
| `--ss-timeline-muted`       | `#6b7280` | Its quieter text and ruler labels                                      |
| `--ss-timeline-line-strong` | `#d1d5db` | Ruler ticks                                                            |
| `--ss-timeline-line`        | `#e5e7eb` | Borders                                                                |
| `--ss-timeline-line-soft`   | `#f3f4f6` | Lines between tracks, and an empty track                               |
| `--ss-timeline-snap`        | `#22c55e` | Snap lines, and a clip's start                                         |
| `--ss-accent`               | `#3b82f6` | The playhead, drop targets and focus rings                             |
| `--ss-danger`               | `#dc2626` | A clip that failed to load or generate                                 |
| `--ss-shadow`               | `#000000` | Shadows, and the tints on clips and over thumbnails                    |
| `--ss-notice-bg`            | `#111827` | The buffering notice, and what shows where the browser can't run WebGL |
| `--ss-notice-fg`            | `#ffffff` | Their text and spinner                                                 |
| `--ss-mask`                 | `#00d4aa` | A luma mask on a clip: its badge, and the rings while attaching one    |
| `--ss-on-mask`              | `#0a1a15` | Text on the badge                                                      |
| `--ss-clip-highlight`       | `#ffffff` | Highlights on clips, and text over thumbnails                          |
| `--ss-clip-focus`           | `#ffab00` | A clip highlighted with `clip.focus`                                   |

| Clips                    | Background                          | Text                                | Border                                  |
| ------------------------ | ----------------------------------- | ----------------------------------- | --------------------------------------- |
| Any other type           | `--ss-clip-bg` `#71717a`            | `--ss-clip-fg` `#333333`            | `--ss-clip-border` `#555555`            |
| Video and image to video | `--ss-clip-video-bg` `#e8def8`      | `--ss-clip-video-fg` `#4a148c`      | `--ss-clip-video-border` `#7c4dff`      |
| Image and text to image  | `--ss-clip-image-bg` `#d1e8ff`      | `--ss-clip-image-fg` `#0d47a1`      | `--ss-clip-image-border` `#2196f3`      |
| Audio and text to speech | `--ss-clip-audio-bg` `#b8e6d4`      | `--ss-clip-audio-fg` `#004d40`      | `--ss-clip-audio-border` `#00897b`      |
| Text and rich text       | `--ss-clip-text-bg` `#ffe4c9`       | `--ss-clip-text-fg` `#bf360c`       | `--ss-clip-text-border` `#e65100`       |
| Caption and rich caption | `--ss-clip-caption-bg` `#fce4ec`    | `--ss-clip-caption-fg` `#880e4f`    | `--ss-clip-caption-border` `#c2185b`    |
| SVG, shape and HTML      | `--ss-clip-svg-bg` `#fbe9e7`        | `--ss-clip-svg-fg` `#bf360c`        | `--ss-clip-svg-border` `#e64a19`        |
| Adjustment               | `--ss-clip-adjustment-bg` `#f8d7f5` | `--ss-clip-adjustment-fg` `#6a0f63` | `--ss-clip-adjustment-border` `#c026b3` |

- Each variable is one colour. Our styles mix it with transparency where they use it, so `--ss-timeline-line-soft` also sets an empty track's tint.

| Variable                        | Default   | Sets                                                                                                |
| ------------------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| `--ss-radius-scale`             | `1`       | A multiplier on every corner's radius. `0` squares them                                             |
| `--ss-font`                     | None      | The typeface of the editor's text, in place of each part's system font stack                        |
| `--ss-font-mono`                | None      | The typeface of times, merge field names and shortcuts                                              |
| `--ss-timeline-track`           | None      | The band behind each track's clips, in place of a tint of their colour                              |
| `--ss-timeline-track-radius`    | None      | The band's rounding                                                                                 |
| `--ss-timeline-track-gap`       | None      | Space between the bands. The tracks keep their height                                               |
| `--ss-timeline-playhead`        | None      | The playhead, in place of `--ss-accent`                                                             |
| `--ss-timeline-playhead-size`   | `12px`    | The width and height of the playhead's handle                                                       |
| `--ss-timeline-playhead-shape`  | `none`    | A `clip-path` for the handle, such as `polygon(0 0, 100% 0, 50% 100%)`. What it cuts takes no press |
| `--ss-timeline-ruler-height`    | `32px`    | The ruler's height                                                                                  |
| `--ss-timeline-ruler-font-size` | `10px`    | The size of its labels                                                                              |
| `--ss-timeline-ruler-direction` | `column`  | `row` puts each label beside its tick, where `column` puts it below                                 |
| `--ss-clip-selected`            | None      | The ring around the selected clip on the timeline, in place of the clip's border colour             |
| `--ss-selection`                | `#0d99ff` | The outline and handles of the selected clip on the canvas                                          |
| `--ss-selection-active`         | `#40e0ff` | The outline and handles while the pointer is over the clip or dragging it                           |
| `--ss-selection-width`          | `1px`     | The outline's width                                                                                 |
| `--ss-selection-handle`         | None      | The handles' fill, in place of the outline's colour                                                 |
| `--ss-selection-handle-border`  | None      | A 1px border around the handles                                                                     |
| `--ss-selection-handle-size`    | `8px`     | The corner handles' size. The side handles keep their proportions                                   |
| `--ss-selection-handle-radius`  | `1px`     | The corner handles' rounding. Half their size makes them round                                      |

The canvas draws the selection itself, so the `--ss-selection` variables take colours as hex, `rgb()`, `hsl()` or a name, and lengths in px. A value it can't read keeps its default.

## Plugins

A plugin adds abilities to an edit, in any layout. What it registers goes when the plugin does. Clips and fonts it puts in the edit stay.

```typescript
import type { StudioPlugin } from "@shotstack/shotstack-studio";

const stills = (src: string): StudioPlugin<{ add(): void }> => ({
  name: "acme-stills",
  setup({ edit, on }) {
    on("clip:added", ({ trackIndex }) => console.log("Clip added to track", trackIndex));
    return {
      add: () => edit.addTrack(0, { clips: [{ asset: { type: "image", src }, start: edit.playbackTime, length: 5 }] })
    };
  }
});

const editor = await openStudio(element, { edit, layout, plugins: [stills("https://example.com/still.jpg")] });
```

A layout can bring plugins too, in a `plugins` list of its own. Both lists are installed before the layout mounts, and removed as the editor closes, once an export under way has ended. If both have a plugin of the same name, yours is used and the layout's is left out. The layout's is also left out when you have already installed one of that name with `edit.use()`.

A layout finds a plugin by its name. `plugins.get(name)` gives what its `setup` returned. For a `setup` that returns a promise it is undefined until the promise resolves, and then gives the result. It is also undefined when the plugin isn't installed. `plugins.on(listener)` runs `listener` when a plugin is ready and when one goes.

```typescript
const layout: Layout = {
  name: "my-layout",
  mount(root, { plugins }) {
    const button = root.appendChild(document.createElement("button"));
    button.textContent = "Add a still";
    button.addEventListener("click", () => plugins.get<{ add(): void }>("acme-stills")?.add());
    const show = () => {
      button.hidden = !plugins.get("acme-stills");
    };
    show();
    plugins.on(show);
  }
};
```

`edit.use(plugin)` installs a plugin without an editor, or in one that is open, and returns what `setup` returns. It stays as editors open and close, until `edit.removePlugin(name)`.

The `edit` that `setup` receives has the public `Edit` calls, with five left out. `load()`, `loadEdit()` and `dispose()` belong to the host. `use()` and `removePlugin()` manage plugins. Listen with `on`, not `edit.events`, which would outlive the plugin.

This isn't a sandbox: a plugin runs in your page with everything your own code can reach, so install only plugins you trust.

Removing a plugin, or disposing the edit, takes away its actions, its listeners and whatever it draws. It also aborts the `signal` that `setup` receives. Pass `signal` to `fetch` or `addEventListener` to stop your own work at the same time. `on` returns a function that stops it sooner, as does every other call that listens except `actions.onTransaction`.

`waitFor(wait)`, which `setup` also receives, holds each picture and export until the promise that `wait` returns has settled. Use it for what must be there first, such as a brand's font: `const font = edit.addFont(url)`, then `waitFor(() => font)`.

- Names are unique per edit. `edit.use()` throws if the name is already installed, and `openStudio` rejects if the layout's `name` is.
- If `setup` throws, or returns a promise that rejects, everything it registered is undone. `edit.use()` gives you the error. `openStudio` logs it with the plugin's name, and opens without the plugin.
- An error in a listener or a drawing is logged with the plugin's name, and the editor keeps running. A drawing that throws stops.

### Buttons and panels

A plugin offers buttons and panels, and the layout decides where they go. Neither needs to know the other.

```typescript
const finish: StudioPlugin = {
  name: "acme-finish",
  setup({ actions, edit, on, panels }) {
    actions.add<{ clipIds: string[] }>("acme-finish.fade", {
      button: { label: "Fade in", icon: `<svg viewBox="0 0 24 24"><path d="M3 20L21 4v16z" /></svg>`, for: "clip" },
      run({ clipIds }) {
        // One undo step for all of them
        const change = actions.beginTransaction();
        for (const id of clipIds) change.update(id, { transition: { in: "fade" } });
        return change.commit();
      }
    });
    panels.add({
      id: "background",
      title: "Background",
      icon: `<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" /></svg>`,
      for: "project",
      mount(container, { signal }) {
        const input = container.appendChild(document.createElement("input"));
        input.type = "color";
        input.ariaLabel = "Background colour";
        const show = () => {
          input.value = edit.getTimelineBackground();
        };
        show();
        // A plugin can refuse it, which puts the colour back
        input.addEventListener("change", () => edit.setTimelineBackground(input.value).then(show));
        // An undo changes the colour too
        signal.addEventListener("abort", on("timeline:backgroundChanged", show));
      }
    });
  }
};
```

- An [action](#actions-keys-and-gestures) with a `button` is one a layout can show, and the layout runs it. With `for: "clip"` it acts on the selected clips: `actions.run(name, { clipIds: state.get().selection })`. With `for: "project"` it takes no payload.
- `icon` is SVG markup with a `viewBox`. The layout sets its size.
- A panel's `mount` receives an element to fill, and `{ signal, showVideo }`. `signal` aborts when the panel closes. `showVideo()` asks the layout to close the panel where it covers the video, as on a phone.
- A layout shows a panel with `for: "clip"` while a clip is selected. `mount` isn't told which: read `state.get().selection`, and draw again on `state.on(listener)` for the selection and `on("edit:changed", listener)` for the clip, which an undo changes too. Stop both as `signal` aborts.
- A layout reads `actions.list()` and `panels.list()`, and draws them again when `actions.on(listener)` or `panels.on(listener)` says that one came or went. `actions.list()` holds the editor's own actions too, which have no `button`.
- `panel.open(element, { showVideo })` draws a panel from the list, and returns a function that closes it. It closes by itself when its plugin goes.

[`examples/small-layout`](examples/small-layout), which is in this repository and not in the package, has both sides: `plugin.ts` offers, and `layout.ts` shows.

### Refusing and extending changes

`actions.onTransaction` sees each change before it settles.

```typescript
const fadeIn: StudioPlugin = {
  name: "acme-fade-in",
  setup(studio) {
    studio.actions.onTransaction({
      veto: ({ clips }) => (clips.some(({ after }) => after?.clip.length === 0) ? "Clips need a length" : undefined),
      append: ({ clips }) => clips.filter(({ before, after }) => !before && after).map(({ id }) => ({ id, updates: { transition: { in: "fade" } } }))
    });
  }
};
```

- `veto` runs on each step of a drag, with `phase: "preview"`, and again when the change commits. Return a reason to refuse. A refused call resolves `{ status: "noop", message }`, with your reason as the message, so word it for people. A refused drag step leaves the clip where it was.
- `append` runs when the change commits. Its updates join the change, so one undo takes back both. Appends repeat until no plugin adds more, for up to 8 rounds.
- Every clip a plugin updates must pass the API's clip schema. If one fails, the whole change rolls back and the call rejects.
- A hook can't change the edit itself. Return updates from `append` instead.
- Hooks run in install order, and each gets its own copy of the change.
- Hooks don't see undo and redo.
- While any plugin watches, events wait for the commit. A refused change sends none. A drag refused as it ends sends one `edit:changed`, as its previews were on screen. So does a group that is taken back once it had changed something.

`actions.beginTransaction()` writes a plugin's own drag as one undo step. `update` shows each step as it arrives, and returns false when a plugin or the clip schema refuses it, which leaves the clip as it was. `commit` settles the steps as one change, and `cancel` puts the clips back. A change made meanwhile is a change of its own, and neither it nor its undo step holds what the transaction shows. Removing the plugin cancels a transaction it left open.

### Actions, keys and gestures

An action is something a user can do, with a name. Keys, gestures and plugins run actions by name, so a plugin can change what any of them does.

```typescript
const skip: StudioPlugin = {
  name: "acme-skip",
  setup(studio) {
    studio.actions.add<number>("acme.skip", {
      description: "Moves the playhead.",
      input: { type: "number", description: "Seconds, and below 0 to go back", examples: [5] },
      can: seconds => (studio.edit.playbackTime + seconds > studio.edit.totalDuration ? "Past the end" : undefined),
      run: seconds => studio.edit.seek(studio.edit.playbackTime + seconds)
    });
    studio.actions.bindKey("Shift+Period", { action: "acme.skip", payload: 5 });
  }
};
```

- `add` names a new action. A second action with the same name throws, so prefix names with your plugin's.
- `wrap` receives an action as it stands and returns the one to use. It can change the payload, refuse in `can` or replace `run`. Wrappers run in install order. A wrapper is built again on each `can` and `run`, so it keeps no state of its own. A call of the edit such as `addClip()`, `updateClip()`, `splitClip()` or `addTracksFromJson()` runs no action, so a wrapper doesn't see it, but [`onTransaction`](#refusing-and-extending-changes) does.
- `can` returns a reason to refuse. Buttons and handles ask it often, so keep it cheap.
- `run` resolves to why nothing changed, worded for people, or `undefined` once it has run. So check for a reason, as `if (await actions.run(name))` is true when nothing changed. An action can pass `can` and still change nothing, as a paste does with an empty clipboard. Your own action says so by returning `{ status: "noop", message }`, or what another `run` resolved to. `run` rejects where the action throws.
- `group` runs several actions as one undo step. Two changes that a `run` awaits one after the other are two without it. `onTransaction` sees a group as one change: `await actions.group([{ action: "clip.crop", payload }, { action: "clip.flip", payload }])`. Each is asked when its turn comes, on the edit as the ones before left it. One that is refused or throws takes back them all, and the reason names it. One that resolves to `"Nothing changed"`, as yours does with `{ status: "noop" }` and no `message`, doesn't stop the group. If they all resolve to that, so does the group. What isn't in the edit, such as `playback.play` or a panel you open, isn't taken back. Changes from elsewhere wait for the group, and get undo steps of their own.
- An action that waits, say for a server, then makes its changes through its `studio`, or a group takes them for changes from elsewhere. Whatever else your plugin changes meanwhile counts as the action's. A group is taken back once an action of it has changed nothing for 35 seconds, or when another edit loads.
- Undo, redo and `generateClip` are refused in a group. Closing the editor waits for the group, and loading the edit again or `whenSettled()` can, so an action that waits for one of those runs out of time.
- `list()` says what each action does, for a layout that shows shortcuts, or an assistant that runs actions it has never seen. It gives the `description` in a sentence, the payload in `input`, as a JSON Schema with an example, and the `keys` that run it now, as `bindKey` takes them. The schema refuses nothing: `can` does. An assistant can run several as one undo step with `group`. Give your own actions a `description` and an `input` too, as above.
- Keys are `KeyboardEvent.code` names, with `Mod` for Cmd or Ctrl, `Alt` and `Shift`. The most specific chord held wins, and a chord ignores modifiers it doesn't name. The first of its bindings that can run takes the key, and the browser gets a key nothing takes. Keys work while `Controls` is loaded.
- A plugin that binds a key or gesture replaces what it did until the plugin is removed. `bindKey(key)` with no bindings, or `bindGesture(gesture)` with no action, makes it do nothing.
- `doubleTap` runs its action with `{ clipId }`.

Our own actions sit under anything a plugin binds, so a plugin can rebind their keys or wrap them. Times are in seconds and distances in pixels of the output. `actions.list()` says the rest, such as what goes in a payload's `object`, and has an example of each. The arrows move the selected clip, by 10 pixels with Shift, or the playhead where no clip is selected. `Comma` and `Period` move the playhead by a frame. A double tap runs `clip.open`.

| Action                | Payload                                                                                                                                                                                                                                                  | Keys                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `playback.toggle`     |                                                                                                                                                                                                                                                          | `Space`                                                                                                                      |
| `playback.play`       |                                                                                                                                                                                                                                                          | `KeyL`                                                                                                                       |
| `playback.pause`      |                                                                                                                                                                                                                                                          | `KeyK`                                                                                                                       |
| `playback.stop`       |                                                                                                                                                                                                                                                          | `KeyJ`                                                                                                                       |
| `playback.range`      | `{ from: number, to: number }`                                                                                                                                                                                                                           |                                                                                                                              |
| `playhead.step`       | `number`                                                                                                                                                                                                                                                 | `ArrowLeft`, `Shift+ArrowLeft`, `ArrowRight`, `Shift+ArrowRight`, `Comma`, `Period`                                          |
| `playhead.goTo`       | `"start" \| "end" \| "clipStart" \| "clipEnd"`                                                                                                                                                                                                           | `Home`, `Shift+Home`, `End`, `Shift+End`                                                                                     |
| `clip.move`           | `{ clipId: string, x: number, y: number }`                                                                                                                                                                                                               |                                                                                                                              |
| `clip.align`          | `{ clipId: string, to: "left" \| "center" \| "right" \| "top" \| "middle" \| "bottom" }`                                                                                                                                                                 |                                                                                                                              |
| `clip.set`            | `{ clipId: string, path: string, value?: unknown }`                                                                                                                                                                                                      |                                                                                                                              |
| `clip.template`       | `{ clipId: string, path: string, template: string }`                                                                                                                                                                                                     |                                                                                                                              |
| `clip.timing`         | `{ clipId: string, start?: number \| "auto", length?: number \| "auto" \| "end" } \| { clipIds: string[], length: number }`                                                                                                                              |                                                                                                                              |
| `clip.nudge`          | `{ x: number, y: number }`                                                                                                                                                                                                                               | `ArrowLeft`, `Shift+ArrowLeft`, `ArrowRight`, `Shift+ArrowRight`, `ArrowUp`, `Shift+ArrowUp`, `ArrowDown`, `Shift+ArrowDown` |
| `clip.delete`         | `{ clipId: string } \| { clipIds: string[] }`                                                                                                                                                                                                            |                                                                                                                              |
| `selection.delete`    |                                                                                                                                                                                                                                                          | `Delete`, `Backspace`                                                                                                        |
| `merge.set`           | `{ find: string, replace: string }`                                                                                                                                                                                                                      |                                                                                                                              |
| `merge.remove`        | `{ find: string }`                                                                                                                                                                                                                                       |                                                                                                                              |
| `merge.bind`          | `{ clipId: string, path: string, find: string, replace?: string }`                                                                                                                                                                                       |                                                                                                                              |
| `merge.unbind`        | `{ clipId: string, path: string }`                                                                                                                                                                                                                       |                                                                                                                              |
| `output.set`          | `{ size?: object, resolution?: "1080" \| "preview" \| "mobile" \| "sd" \| "hd" \| "4k", aspectRatio?: "16:9" \| "9:16" \| "1:1" \| "4:5" \| "4:3", format?: "mp4" \| "gif" \| "mp3" \| "jpg" \| "png" \| "bmp", fps?: number, destinations?: object[] }` |                                                                                                                              |
| `timeline.background` | `{ color: string }`                                                                                                                                                                                                                                      |                                                                                                                              |
| `font.add`            | `{ src: string }`                                                                                                                                                                                                                                        |                                                                                                                              |
| `font.prune`          |                                                                                                                                                                                                                                                          |                                                                                                                              |
| `track.add`           | `{ track: object, trackIndex?: number }`                                                                                                                                                                                                                 |                                                                                                                              |
| `track.delete`        | `{ trackIndex: number }`                                                                                                                                                                                                                                 |                                                                                                                              |
| `clip.copy`           |                                                                                                                                                                                                                                                          | `Mod+KeyC`                                                                                                                   |
| `clip.paste`          | `{ signal?: unknown }`                                                                                                                                                                                                                                   | `Mod+KeyV`                                                                                                                   |
| `selection.set`       | `{ clipIds: string[] }`                                                                                                                                                                                                                                  |                                                                                                                              |
| `canvasTool.use`      | `{ id: string \| null }`                                                                                                                                                                                                                                 |                                                                                                                              |
| `timeline.zoom`       | `"in" \| "out" \| "fit" \| number`                                                                                                                                                                                                                       |                                                                                                                              |
| `timeline.snap`       | `{ on: boolean }`                                                                                                                                                                                                                                        |                                                                                                                              |
| `canvas.zoom`         | `"in" \| "out" \| "fit" \| number`                                                                                                                                                                                                                       |                                                                                                                              |
| `edit.undo`           |                                                                                                                                                                                                                                                          | `Mod+KeyZ`                                                                                                                   |
| `edit.redo`           |                                                                                                                                                                                                                                                          | `Mod+Shift+KeyZ`                                                                                                             |
| `clip.add`            | `{ clip: object, trackIndex?: number, start?: number, clipId?: string }`                                                                                                                                                                                 |                                                                                                                              |
| `clip.insert`         | `{ clips: object[], at?: number, clipIds?: string[] }`                                                                                                                                                                                                   |                                                                                                                              |
| `cut.set`             | `{ cuts?: object[], motion: object \| null }`                                                                                                                                                                                                            |                                                                                                                              |
| `clip.place`          | `{ clipId: string, start: number, trackIndex?: number }`                                                                                                                                                                                                 |                                                                                                                              |
| `clip.split`          | `{ clipId: string, time?: number } \| { clipIds: string[], time?: number }`                                                                                                                                                                              |                                                                                                                              |
| `clip.trim`           | `{ clipId: string, edge: "start" \| "end", time?: number } \| { clipId: string, edge: "start" \| "end", by: number }`                                                                                                                                    |                                                                                                                              |
| `clip.stepFrame`      | `{ clipId: string, direction: -1 \| 1 }`                                                                                                                                                                                                                 |                                                                                                                              |
| `clip.stepTrack`      | `{ clipId: string, direction: -1 \| 1 }`                                                                                                                                                                                                                 |                                                                                                                              |
| `clip.layer`          | `{ clipId: string, to: "forward" \| "backward" \| "front" \| "back", above?: number }`                                                                                                                                                                   |                                                                                                                              |
| `clip.change`         | `{ clipId: string, change: object }`                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.flip`           | `{ clipId: string, axis: "horizontal" \| "vertical" }`                                                                                                                                                                                                   |                                                                                                                              |
| `clip.crop`           | `{ clipId: string, crop: object \| null }`                                                                                                                                                                                                               |                                                                                                                              |
| `clip.replace`        | `{ clipId: string, type: "image" \| "video" \| "audio", src: string }`                                                                                                                                                                                   |                                                                                                                              |
| `clip.slip`           | `{ clipId: string, by: number }`                                                                                                                                                                                                                         |                                                                                                                              |
| `clip.speed`          | `{ clipId: string, speed: number } \| { clipId: string, length: number }`                                                                                                                                                                                |                                                                                                                              |
| `clip.volume`         | `{ clipId: string, volume: number }`                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.mute`           | `{ clipIds: string[], on: boolean }`                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.fade`           | `{ clipId: string, in?: number, out?: number }`                                                                                                                                                                                                          |                                                                                                                              |
| `clip.duck`           | `{ clipId: string, under?: string[], volume?: number }`                                                                                                                                                                                                  |                                                                                                                              |
| `clip.motion`         | `{ clipId: string, in?: object \| null, out?: object \| null, slow?: object \| null, words?: object \| null }`                                                                                                                                           |                                                                                                                              |
| `clip.filter`         | `{ clipId: string, filters: object[] \| null }`                                                                                                                                                                                                          |                                                                                                                              |
| `clip.adjust`         | `{ clipId: string, type: string, key?: string, value: number, stays?: boolean } \| { clipId: string, reset: object[] }`                                                                                                                                  |                                                                                                                              |
| `clip.color`          | `{ clipId: string, color: string }`                                                                                                                                                                                                                      |                                                                                                                              |
| `clip.style`          | `{ clipId: string, style: object }`                                                                                                                                                                                                                      |                                                                                                                              |
| `clip.copyLook`       | `{ clipIds: string[], from: string \| object, only?: "text" \| "motion" \| "adjustments" }`                                                                                                                                                              |                                                                                                                              |
| `caption.add`         | `{ clipId: string, look?: object, newId?: string }`                                                                                                                                                                                                      |                                                                                                                              |
| `clip.duplicate`      | `{ clipId: string, newId?: string }`                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.open`           | `{ clipId: string }`                                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.focus`          | `{ clipId: string }`                                                                                                                                                                                                                                     |                                                                                                                              |
| `clip.blur`           |                                                                                                                                                                                                                                                          |                                                                                                                              |
| `canvas.click`        | `{ clipId: string \| null }`                                                                                                                                                                                                                             |                                                                                                                              |
| `keyframe.add`        | `{ clipId: string, path: string, time: number, value?: number }`                                                                                                                                                                                         |                                                                                                                              |
| `keyframe.set`        | `{ clipId: string, path: string, value: number, time?: number }`                                                                                                                                                                                         |                                                                                                                              |
| `keyframe.remove`     | `{ clipId: string, path: string, time: number }`                                                                                                                                                                                                         |                                                                                                                              |
| `keyframe.move`       | `{ clipId: string, path: string, time: number, to: number }`                                                                                                                                                                                             |                                                                                                                              |
| `keyframe.ease`       | `{ clipId: string, path: string, time: number, easing?: string }`                                                                                                                                                                                        |                                                                                                                              |

`playback.range` plays from `from` to `to`, or to the end if that comes first, then puts the playhead back. A pause or a seek before that leaves the playhead where it put it. Another range takes its place, and the playhead still goes back to where it was before the first.

`clip.paste` reads the clipboard and pastes at the playhead. A clip's JSON goes in through `clip.add`, so a plugin that wraps that can change or refuse what is pasted. An SVG and whole tracks don't, nor does a clip copied in the editor where the browser withholds the clipboard. Run `clip.paste` from a click or a key, as a browser asks for either, and on a page served over https or from localhost: on any other it finds only a clip copied in the editor. One runs at a time, and one still reading as its `signal` aborts, or the edit is disposed, does nothing. `timeline.zoom` zooms the timeline loaded last, and refuses while none is. `"fit"` shows the whole edit from its start. `clip.nudge` moves the selected clip with `clip.move`, which refuses a keyframed position. `selection.delete` deletes the selected clips with `clip.delete`, which refuses to leave the timeline empty unless the edit has `allowEmpty`. The canvas handles ask `clip.move` with `x` and `y` of 0 before they move a clip, so a wrapper that refuses it locks the clip everywhere.

`output.set` changes the parts of the output it's given as one undo step, and leaves the rest. Several parts send one `edit:changed`, with the source `setOutput`. `setOutput()` and each `setOutput…()` run it, `setTimelineBackground()` runs `timeline.background`, `addFont()` runs `font.add`, and `addTrack()` and `deleteTrack()` run `track.add` and `track.delete`. So a wrapper that refuses the action refuses the call too, which then resolves `{ status: "noop", message }`, or to nothing for `setOutput()` and `addFont()`. A value the edit format can't take still makes the call reject. In a wrapper, run the action it was given: the edit's method would run the wrapper again. `setFonts()` and `loadEdit()` ask none of them.

`clip.menu` is yours to add, and the timeline runs it with `{ clipId, x, y }` in client pixels for a right click on a clip and for the clip's menu button, which shows only while the action exists. An action has one owner, so a second `clip.menu` throws.

`merge.set` adds a merge field or changes its value, and refuses a value that a property using the field can't take. `merge.remove` takes a field out of the edit's `merge`, and the clips that used it keep the value they showed. It refuses a field that the output or the timeline itself uses. `merge.bind` puts a field's placeholder on a clip's property, and refuses `alias` and a field whose value the property can't take. Given `replace`, it adds the field with that value in the same step, and refuses a field the edit has. `merge.unbind` puts back the value the property shows, and drops the field once nothing uses it. Each is one undo step.

`clips.mergeFields.forProperty(clipId, path)` names the field a property holds, or the first field where a text holds several. It is null where `getEdit()` writes no placeholder, as for a property dragged off its field. `clips.mergeFields.resolve(text)` puts each field's value in place of its placeholder, and leaves a placeholder no field answers as written.

`clip.set` refuses a property a merge field holds, so a bound property stays locked until `merge.unbind` takes its field off. Ask `can("clip.set", { clipId, path })` with no `value` to see whether a control of yours should be locked, and why.

`clip.template` writes text with its placeholders: the canvas shows the fields' values, and the edit keeps the text as given. It refuses text the property can't take, a property that holds a number, which `clip.set`, `clip.timing` or `merge.bind` sets, and `alias`, which `clip.set` sets. `clip.timing` sets a clip's start, its length or both. It refuses a number below 0, any other word, and a start or length a merge field holds. Each is one undo step. Both ask `clip.set` first, so a wrapper that refuses a path keeps their changes out too. For text it sees `{ clipId, path, template }`.

`clip.place`, `clip.split`, `clip.trim`, `clip.stepFrame`, `clip.stepTrack` and `clip.layer` change a clip and its matte as one undo step. `clip.place` keeps the clip's track unless given one, and refuses a place another clip holds. `clip.trim` takes an edge to a time inside the clip. `clip.stepFrame` moves a clip a frame, and the clips that follow it with an `"auto"` start go with it. `clip.duplicate` copies a clip to straight after its end, without its matte.

With `clipIds`, `clip.delete` and `clip.split` change several clips as one undo step. A delete is refused where one of them can't go. A split leaves the clips that `time` isn't in or that can't be split, and is refused where that leaves none. A wrapper sees `{ clipIds }`, then `{ clipId }` for each clip, so one that it refuses stays whole in a split, and stops a delete. A matte goes along with its clip.

Without a `trackIndex`, `clip.add` puts a clip on the track of the clip selected last, or on the top one where none is selected. Where another clip is in the way, it goes on a new track on top, with a `trackIndex` too.

`clip.add` takes a `clipId`, `clip.insert` a `clipIds` with one for each clip, and `clip.duplicate` and `caption.add` a `newId`, for what they make, so a later action of a group can name it. An id is made of letters, digits, `-` and `_`. One that another clip has is refused.

`clip.insert` puts clips into the main track, one after another in the order given, as one undo step. They go in at the end of a clip or at 0, whichever is nearest to `at`. What follows there moves right by as much, and other gaps stay. For that it reads how long a file with an `"auto"` length is, and refuses one that can't be read. A clip's length is in seconds or `"auto"`. It also refuses to move a start that an alias or a merge field holds. Where there is no main track it makes one, under all but the sounds.

`cut.set` puts a transition on both sides of a cut: the way out of the clip before it, and the way in of the one after. All its cuts are one undo step. `clips.cuts()` lists them.

`caption.add` puts captions of a video, a sound or a voice on a new track on top. They name the clip by its alias for their words, their start and their length, so they follow its trims and moves. A clip without an alias gets one in the same undo step. The size of the font follows the size of the output, whatever the `look` says.

`clip.layer` takes a clip over or under the clips that show at the same time: past the next track that has one, or past them all with `"front"` and `"back"`. The clip goes to the track beside where that has room, or to a new one, and a track it leaves empty is removed. No clip's timing changes. So it refuses a clip whose start is `"auto"`, an alias or a merge field, and one that the next clip follows with an `"auto"` start. It also refuses sound, and a clip already at the front or the back. Give `above` a track's index to keep the clip over that track: it passes no clip there or below, and gets a new track before it lands there.

`clip.align` lines a clip up with an edge of the frame, or with its middle, by the box around what shows: the clip as it is turned, skewed, scaled and cropped. A scale or an angle with keyframes counts as it is at the playhead. A transition or a slow zoom doesn't count, so the same button gives the same place at any time. A slow pan does: it sets the clip's scale, and where the clip is the way it pans, so lining up that way is refused. The action also refuses what `clip.move` refuses, a wrapper's refusal included, but doesn't run it.

Four calls change the time of a video or a sound by what its file holds, and leave the clip's start where it is:

- `clip.trim` with `by` moves an edge that many seconds to the right, or to the left below 0.
- `clip.slip` plays another part of the file, `by` seconds later, for as long as before.
- `clip.speed` plays the same part at another speed, so the clip's length changes. Given a `length`, it finds the speed, from 0.1 to 10, that plays the whole part in it. A slower clip stops at the next one on its track, unless it plays over that one already, or that one follows it with an `"auto"` start. A `length` asked for is brought down to that first, so nothing is cut off.
- `clip.timing` with only a length in seconds sets it as far as the file lasts, and `clipIds` gives several clips the same one. Pictures and text take all of it. With a start too, or a word for the length, it sets just what it's given, whatever the file and the matte.

All four read the file's length first where nothing has yet, and a file that can't be read is trimmed and slipped only within the part in use. A clip gets no shorter than 0.1 seconds, and one that runs past the end of its file already goes no further past it. A length of `"auto"` or `"end"` stays while it comes to the same. A speed that changes along the clip can't be trimmed, slipped or changed.

A matte follows its clip's length in the same undo step. One over the whole clip takes the new length, and a video one skips as much more of its file as a trim at the start does. One that only ends with the clip still does, as long as before. A change is refused where a merge field or a plugin keeps the matte's length from following.

A matte also stays as far from its clip's start as it is, whatever moves the clip: an action, the timeline, `updateClip()`, or a clip before it that an `"auto"` start follows. Both are one undo step. One that you move under another clip goes with that clip. A matte whose own start is a merge field, an alias or `"auto"` stays where that puts it.

A fade out made of volume keyframes ends with its clip, whatever changes the clip's length: an action, the timeline, `updateClip()`, or another clip that an `"end"` length follows. Both are one undo step. This goes for a volume that fades in, out or both in straight lines from and to 0, with one level between them. One that moves in another way stays as it is, and so does one that doesn't end with its clip.

A file whose length is read late can move clips and their ends too. The edit then writes where the mattes start and the fades end, with no undo step of its own, and sends `edit:changed`. A file that the edit was loaded with is no change when it's read late: the edit stays as it was saved.

`clip.change` lays `change` over the clip at every depth, and takes off a value set to `undefined`, as `updateClip()` does. `clip.flip` turns a clip over, or back. `clip.crop` cuts a picture or a video, and a side you leave out stays as it is. All three, and the four above, ask `clip.set` about each path they change, so a wrapper that refuses a path keeps their changes out too. They refuse to write over a merge field, or to take off a crop or a list with one inside. Text is the exception: give `asset.text` with its placeholders.

`clip.replace` puts another file in a clip's place. Where the clip is, its look, its motion, its matte and its crop stay. A file of the same type keeps the sound's settings and the speed too, and starts from its beginning. A prompt goes, as a render would generate it again over the file. The clip lasts as long as it did, or ends with a file that is shorter, so the action reads the file's length first. One that can't be read goes in at the length the clip has. A length of `"auto"` becomes seconds. A sound gives way only to a sound, and a clip with captions only to a video. It asks `clip.set` as the others do.

Four more set how a clip sounds. They ask `clip.set` too, and each is one undo step:

- `clip.volume` sets the volume, and the clip's fades stay.
- `clip.mute` sets the volume to 0. With `on: false` each clip gets back the sound it had, for as long as the edit is open. It has nothing to do with the edit format's `mute`, which silences words.
- `clip.fade` takes any number of seconds, and a side you leave out stays. Given alone, a side stops where the other begins, and two that don't fit in the clip are shortened alike. A fade of 2 seconds, or of half a clip shorter than 4, is written as the format's own, in `asset.effect`, or in `asset.volumeEffect` for a video. Any other becomes keyframes in the volume.
- `clip.duck` plays a sound lower while the clips in `under` play, at `volume` where you give one. An empty list takes the duck off. A clip in `under` without an alias gets one in the same step, so a saved edit still finds it.

`clip.volume` and `clip.fade` refuse a volume whose keyframes do more than fade in and out. `clip.duck` refuses one with any keyframes, so it goes only with the format's own fades.

A render takes no speed, no volume keyframes and no duck beside the format's `mute`, and no speed or volume keyframes beside a duck. The actions that `actions.live` takes refuse a change that brings two of them together.

`clip.motion` sets how a clip moves, in one undo step. A part you leave out stays, and null takes it off:

- `in` and `out` are how the clip comes and goes: `{ style, way?, speed? }`. A style that has ways goes its first without a `way`, and is refused one it doesn't go. `speed` is `"slow"` or `"fast"`, and normal without one. A zoom has one speed. The clip's own `inLength` or `outLength` stays while you change only the style or the way.
- `slow` lasts as long as the clip: `"zoomIn"`, `"zoomOut"` or `"slide"` as the `style`, with a `way` for a slide.
- `words` is how a rich text's words come in, in the edit format's own `animation` fields. Give one to change just that. A field that the preset has no use for is dropped.

`studio.motion` has what a picker needs to offer them. `transitions` gives the `ways` each style goes and the `seconds` it takes at normal speed, twice that when slow and half when fast. `words` gives each preset's `ways`, whether it can go `byWord`, and whether it is `timed`, so takes a `duration`. What to call them is up to you.

Five more set how a clip looks. They ask `clip.set` too, and each is one undo step:

- `clip.filter` puts a named look of yours on a clip, as the list of filters it's made of. They go before the clip's own filters, in place of the look there.
- `clip.adjust` sets one value of the clip's own filters, as `{ type: "contrast", value: 1.2 }`, or `{ type: "grade", key: "tint", value: 0.2 }` for a filter with several. It takes the place of keyframes there. A filter that does nothing any more is taken off, unless it `stays` for you to add a keyframe to. `reset` does that to each value you list.
- `clip.color` colours words, or an SVG drawing whose fills and strokes have one colour between them.
- `clip.style` gives text or captions another look: `font`, `style`, `stroke`, `shadow`, `background` and `padding`, with `active` and `animation` for captions. The look before goes, with its stroke, shadow and background. What the new `font` doesn't say stays, such as the family and the size.
- `clip.copyLook` gives clips the look of `from`: a clip's id, or a copy you took with `clips.template`, so that a later change to the clip doesn't count. Text takes it from text, captions from captions, and pictures, videos and SVG drawings from each other. `only` takes a part of it.

A change that would drop a merge field from inside what it replaces is refused. A look copied from a clip with a field in it brings the field along.

The edit format can't say how many of a clip's filters are a named look, so tell the actions with `clips.setRules({ named })`. `named` gets a clip's filters, as `clips.template` has them, and returns how many of the first ones are the look, 0 for none. It is asked only about a clip that has filters. Without it every filter counts as the clip's own. The rules set last hold, until the plugin or layout that set them goes. A rule that throws, or gives a number that can't be, is logged once and counts as none from then on.

Three more rules are about the main track: the lowest one with an image, a video or an SVG drawing. `clips.mainTrack()` gives its `index` and its clips in the order they play, without mattes, or null where there is none. `clips.cuts()` gives each place where two of them that show meet: the ids `before` and `after`, `at` in seconds, and the `motion` across it if there is one.

- `closed: true` keeps its clips back to back from 0. Whatever changes them, the others make room or close up in the same undo step, and a gesture shows that as it goes. Starts are written in seconds, also over an alias or a merge field that doesn't come to the right place. An `"auto"` start that does stays. Loading an edit with gaps, or setting the rule, writes nothing: the next change closes them. `clip.insert` leaves the room to this rule, so it waits for no file. `clip.duplicate` puts the copy of a main track's clip right after it, and `clip.layer` keeps a clip that is over the main track there unless given another `above`.
- `ignores(clip)` returns true for a picture that doesn't make its track the main one, such as a logo.
- `carries()` returns whether what starts over a clip of a closed main track goes along as that clip moves. It is asked at each change. Sounds stay, and so does what the change itself moved or what starts by an alias, a merge field or `"auto"`.

A call of `clips.setRules` replaces every rule set before it, by your plugin or another, so give all the ones you want in one call.

`actions.live(name)` has `clip.change`, `clip.flip`, `clip.crop`, `clip.replace`, `clip.trim`, `clip.slip`, `clip.speed`, `clip.timing`, `clip.volume`, `clip.mute`, `clip.fade`, `clip.duck`, `clip.motion`, `clip.filter`, `clip.adjust`, `clip.color`, `clip.style` or `clip.copyLook` follow a control:

```typescript
const cropping = actions.live("clip.crop");
slider.addEventListener("input", () => cropping.show({ clipId, crop: { left: slider.valueAsNumber } }));
slider.addEventListener("change", () => cropping.commit());
```

- `show` changes the clip on screen, starting each time from the clip as it is without the `show` before. So give it the whole change, not what is new since the last. A generated file that lands meanwhile stays.
- `commit` settles what shows as one undo step, and resolves to why nothing changed, as `run` does. `cancel` puts the clip back. Either way, the next `show` starts a new change.
- Each `show` asks `can` first, so a wrapper's refusal holds. A refused `show` leaves the one before it in place.
- A wrapper's `run` doesn't see a live change. `onTransaction` does.
- `clip.trim` takes `by` here, not `time`, and `clip.timing` a length in seconds with no start. Neither waits for a file, nor does `clip.replace`: its length counts from the first `show` after it's read.

`clip.focus` highlights a clip on the timeline without selecting it, and on the canvas too while a clip is selected. `clip.blur` ends the highlight, as do a load, the clip's deletion and the removal of the plugin whose `run` focused it last. A key bound to `clip.focus` leaves its highlight behind.

`canvas.click` does what a click on the canvas does: it selects the clip, or clears the selection for null, then [`canvas.on`](#reading-the-canvas) hears it, and a second on the same clip within half a second is a double tap. Send it from an overlay that takes presses from the clips under it, as our handles do, and stop the press's propagation there: if the handles hear it too, one press is a double tap. The canvas's own presses don't run it, so a wrapper changes only the clicks an overlay sends.

`canvas.zoom` zooms by a factor of 1.2 about the stage's centre, or fits the frame to the stage. A number sets the scale that `state.get().canvasZoom` reads, where 1 is the edit's own size, and puts the frame in the middle. It refuses until the canvas loads. The wheel, a pinch and the canvas's own refits don't run it, so a wrapper changes only what sends it.

### Editor state

`state` gives a plugin the selection, the playhead, the canvas and timeline zoom, the clip in focus, the canvas tool in use and whether the timeline snaps. None of it enters the edit or its history.

```typescript
const follow: StudioPlugin = {
  name: "acme-follow",
  setup(studio) {
    studio.state.on(({ selection, playhead }) => console.log(selection, playhead));
  }
};
```

- `get()` returns the state as it stands. It is frozen, so it can be kept.
- `on` hears each change until the call it returns, or the plugin's removal.
- `selection` holds clip ids, the clip selected last at the end. The `selection.set` action selects several, and the canvas and timeline show each.
- `focusedClip` is the id of the clip `clip.focus` highlights. It is null after `clip.blur`, a load or the clip's deletion.
- `snapping` is true until `timeline.snap` turns it off. It is the timeline's only: with it off, a clip moved or trimmed there lands where the pointer leaves it, clear of the clips beside it, while the canvas keeps its own guides. It outlasts a load.

### Keyframes

Every edit keyframes any number a clip can animate, named by its path: `opacity`, `scale`, `offset.x`, `transform.rotate.angle`, `asset.volume` or `filters.0.value`. Keyframes stay in the clip's own fields as tweens, so a render matches the preview. `clips.keyframes` reads them and the `keyframe` actions change them, so plugins that show or edit keyframes see each other's changes.

```typescript
const diamonds: StudioPlugin = {
  name: "acme-diamonds",
  setup(studio) {
    const draw = () => {
      const clipId = studio.state.get().selection.at(-1);
      const times = clipId ? (studio.clips.keyframes.get(clipId, "opacity") ?? []).map(({ time }) => time) : [];
      // Draw a diamond at each time
    };
    studio.clips.keyframes.on(draw);
    studio.state.on(draw);
  }
};
```

- Times are seconds from the clip's start. They snap to the output's frames, and a keyframe answers to any time within half a frame of it.
- `keyframe.add` without a `value` keeps what the property shows at that time. A keyframe already at that time takes the value.
- `keyframe.set` is for a control such as a slider, which then needn't know whether its property is animated. Where the property has keyframes, it adds one with `keyframe.add`, at the end nearest the playhead while that is outside the clip. Where it has none, it sets the value with `clip.set`, which on its own replaces an animation.
- `keyframe.ease` sets the curve from the keyframe at `time` to the next, written as the template's `interpolation: "bezier"` with that `easing`. Without an `easing` the curve goes back to linear. A keyframe keeps its easing as it moves or changes value, and a new one starts linear.
- An action that changes the edit is one undo step.
- A property `clip.set` also refuses keyframes, with the same reason. So does a number the template can't animate, such as `length`.
- `get()` returns null for an animation Studio can show but not edit, such as tweens with gaps between them or a merge field inside them.
- One keyframe is a static value, so the first keyframe on a property waits outside the edit until a second one joins it. Changing the selection or loading an edit forgets it.

### Canvas overlays

`canvas.addOverlay` gives a plugin its own layer on the canvas, above the frame. The layer is a PixiJS container in the edit's pixels, so a drawing keeps its place in the frame as the canvas zooms and pans. Frame captures leave it out.

```typescript
import { Graphics } from "pixi.js";

const thirds: StudioPlugin = {
  name: "acme-thirds",
  setup(studio) {
    const lines = new Graphics();
    studio.canvas.addOverlay({
      mount(layer) {
        layer.addChild(lines);
      },
      draw() {
        const { width, height } = studio.edit.getOutputSize();
        lines.clear();
        for (const third of [1, 2]) {
          lines.moveTo((width * third) / 3, 0).lineTo((width * third) / 3, height);
          lines.moveTo(0, (height * third) / 3).lineTo(width, (height * third) / 3);
        }
        // One screen pixel wide at any zoom
        lines.stroke({ width: 1 / studio.state.get().canvasZoom, color: 0xffffff });
      }
    });
  }
};
```

- `draw` runs each frame, so keep it cheap. `clips.resolved(clipId)` read there gives a value as it is dragged, and as a cancelled drag puts it back.
- A canvas created later mounts the overlay again.

### Canvas tools

`canvas.addTool` adds a tool that takes presses on the canvas. The `canvasTool.use` action puts it in use as `name:id`, and `{ id: null }` gives our select tool back.

```typescript
const stamp = (src: string): StudioPlugin => ({
  name: "acme-stamp",
  setup(studio) {
    studio.canvas.addTool({
      id: "stamp",
      up(point) {
        const { width, height } = studio.edit.getOutputSize();
        // Offsets run from the centre, as fractions of the output, with y up
        const offset = { x: point.x / width - 0.5, y: 0.5 - point.y / height };
        studio.edit.addTrack(0, { clips: [{ asset: { type: "image", src }, start: studio.edit.playbackTime, length: 3, offset }] });
      }
    });
    studio.actions.bindKey("KeyS", { action: "canvasTool.use", payload: { id: "acme-stamp:stamp" } });
  }
});
```

- Points are in the edit's pixels. The event is the browser's.
- A tool gets the main button's presses. While it is in use, clips don't select and the selection handles hide. The middle button still pans, and two fingers still pinch.
- A touch reaches the tool once it moves or lifts, so a second finger can start a pinch. A pinch that starts mid-press ends the press with `cancel`, and so does another tool coming into use.
- Removing the plugin gives the select tool back.
- An error in a tool is logged with the plugin's name.

### Clip renderers

`timeline.addClipRenderer(type, renderer)` takes the timeline's blocks for clips of one asset type over from ours. If two plugins draw the same type, the one installed last wins.

```typescript
const swatches: StudioPlugin = {
  name: "acme-swatches",
  setup(studio) {
    studio.timeline.addClipRenderer("text", {
      render(clip, element) {
        if (clip.asset.type !== "text") return;
        // A text clip's block takes the text's colour
        element.style.borderLeft = `4px solid ${clip.asset.font?.color ?? "#ffffff"}`;
      },
      dispose(element) {
        element.style.borderLeft = "";
      }
    });
  }
};
```

- `render` runs each time the clip changes, a drag included, so keep it cheap.
- The element holds our label, badges and resize handles. Draw with its background or with children of your own.
- `hideLabel: true` hides our icon and label from view, for a renderer that draws its own. Screen readers still read ours.
- `dispose` undoes `render`. It runs when the clip goes, and when another renderer takes the clip over. Removing the plugin hands its clips back to ours.

### Clip decorations

`timeline.addClipDecoration` draws on every clip's block, over whichever renderer drew it. Decorations from several plugins stack.

```typescript
const beats = (every: number): StudioPlugin => ({
  name: "acme-beats",
  setup(studio) {
    studio.timeline.addClipDecoration({
      render(clip, layer) {
        if (clip.asset.type !== "audio") return;
        const ticks: HTMLElement[] = [];
        for (let time = every; time < clip.length; time += every) {
          const tick = document.createElement("div");
          tick.style.cssText = `position: absolute; top: 0; bottom: 0; width: 1px; background: #fff8; left: ${(time / clip.length) * 100}%`;
          ticks.push(tick);
        }
        layer.replaceChildren(...ticks);
      }
    });
  }
});
```

- The layer covers the clip's block. Place things with `left` as a percentage of the clip's length, and they keep their place at any zoom.
- Presses pass through the layer to the clip. Anything you give `pointer-events: auto` takes its own presses, and a press on it never selects or drags the clip.
- The plugin installed last draws on top.
- `render` runs each time the clip changes.

### Track decorations

`timeline.addTrackDecoration` draws on every track's row, with the track's clips to hand.

```typescript
const adder: StudioPlugin = {
  name: "acme-adder",
  setup(studio) {
    studio.timeline.addTrackDecoration({
      render(track, layer) {
        const end = Math.max(0, ...track.clips.map(clip => clip.start + clip.length));
        const add = document.createElement("button");
        add.textContent = "+";
        add.style.cssText = `position: absolute; top: 4px; pointer-events: auto; left: calc(${end} * var(--ss-timeline-pixels-per-second) * 1px + 8px)`;
        layer.replaceChildren(add);
      }
    });
  }
};
```

- The layer covers the row, above its clips. `--ss-timeline-pixels-per-second` holds the zoom, so place things by time with `calc(<seconds> * var(--ss-timeline-pixels-per-second) * 1px)` and they keep their place at any zoom.
- Presses pass through the layer. Anything you give `pointer-events: auto` takes its own presses, and they never reach the timeline.
- `render` runs for every row when the zoom, the selection or anything in the edit changes, so keep it cheap.

### Track headers

`timeline.addTrackHeader` heads every track with a cell, in a column on the left that holds still while the tracks scroll sideways. The ruler, the clips and the playhead move over to make room.

```typescript
const names: StudioPlugin = {
  name: "acme-names",
  setup(studio) {
    studio.timeline.addTrackHeader({
      width: 96,
      render({ index, clips }, cell) {
        const label = cell.firstElementChild ?? cell.appendChild(document.createElement("span"));
        label.textContent = `${index + 1}: ${clips[0]?.asset?.type ?? "empty"}`;
      }
    });
  }
};
```

- `width` is in pixels. The column takes up to a third of the timeline's width, so on a phone a cell can be narrower than you asked: lay it out to fit.
- Where two plugins head the tracks they share the one column, at the wider width, and the plugin installed last draws on top.
- `render` runs for every row when the zoom, the selection or anything in the edit changes. Update what the cell holds and don't rebuild it, or a field in it loses the focus as the user types.
- A cell belongs to its row's place. Delete the top track and its cell heads the track that moves up, so key what you store by the clips' ids.
- Presses pass through the cell, as they do through a [decoration's layer](#track-decorations), and none in the column reaches the timeline.
- A header that throws keeps its width.

### Track rows

`timeline.setTrackRows({ heights, align, resizable })` sizes the timeline's rows. `heights` maps an asset type, or `default`, to pixels, or to a function of the track's clips. `align: "center"` stacks a few tracks in the middle of the timeline. `resizable: false` takes away the handle a user drags to change a row's height. What you leave out keeps its value, and rows stay at least 52 px tall on a touch screen. Removing the plugin puts the rows back.

### Dragging clips in

`clips.drag` drags a clip in from your own UI, such as a panel's photos.

```typescript
const gallery = (photo: HTMLImageElement): StudioPlugin => ({
  name: "acme-gallery",
  setup(studio) {
    photo.style.touchAction = "none";
    photo.addEventListener("pointerdown", event => studio.clips.drag(event, { asset: { type: "image", src: photo.src }, start: 0, length: 3 }), {
      signal: studio.signal
    });
  }
});
```

- The clip is one from the edit's JSON, typed as `EditConfig["timeline"]["tracks"][number]["clips"][number]`.
- Call it from the item's own `pointerdown` listener. A copy of the item, marked `data-shotstack-drag`, follows the pointer.
- The drag starts once the press moves 8 px, so a click on the item stays a click. Only the main button drags.
- Dropped on a timeline track, the clip starts at the time under the pointer. Above the first track it joins that track, and below the last it gets a track of its own. On a [track's header](#track-headers) it starts at the first time that shows. Dropped on the canvas, it starts at the playhead on the top track.
- Each drop runs `clip.add`, which puts a clip that would overlap another on a new top track.
- A browser takes a touch that moves as a scroll. Give the item `touch-action: none` to drag it on a touch screen.

### Reading the canvas

Unless a call below says otherwise, it takes and gives the page's client pixels, as a pointer event's `clientX` and `clientY` do.

```typescript
const scenes: StudioPlugin = {
  name: "acme-scenes",
  setup(studio) {
    const strip = document.createElement("div");
    document.body.append(strip);
    for (const time of [0, 5, 10]) {
      const still = strip.appendChild(new Image());
      studio.canvas.thumbnail(time, { width: 160, format: "jpeg" }).then(src => (still.src = src));
    }
    document.addEventListener("dblclick", event => console.log(studio.canvas.clipAt(event.clientX, event.clientY)), { signal: studio.signal });
  }
};
```

- `canvas.clipAt(x, y)` gives the clip a press at that point would land on. It is null off the canvas and where no clip shows.
- `canvas.clipRect(clipId)` gives the clip's box, or null while the clip draws nothing at the playhead, such as outside its time, before it loads or between a caption's words. A clip that only makes sound never has one.
- `canvas.thumbnail(time)` draws the edit at `time` without moving the playhead. The canvas holds its last frame while one draws, which stalls playback for that moment. Thumbnails, `captureFrame()` and exports take turns.
- `canvas.clipFrame(clipId)` says where the clip sits in the edit's own pixels, the same at any zoom, with its angles in degrees. To place a Pixi container on the clip in an [overlay](#canvas-overlays), set its `position` to `x` and `y`, its `pivot` to `pivotX` and `pivotY`, its `scale` to `scaleX` and `scaleY`, its `angle` to `rotation`, and its `skew` to `skewX` and `skewY` in radians. `width` and `height` are the clip's size before its scale. It is null for a clip that only makes sound.
- `whenSettled()` resolves once every asset has loaded, every clip whose size changed has redrawn, and every plugin's `waitFor` has ended.
- `canvas.bounds()` gives two boxes in the canvas container's own pixels, as `{ left, top, right, bottom }`: `frame`, the output on screen, and `stage`, the container. It is null until the canvas loads. `canvas.onBounds(listener)` runs `listener` when either moves, on a zoom, a pan or a resize.
- `canvas.on(event, listener)` runs `listener` with `{ clipId }` as a press lands on the canvas, once the selection has changed. `"clip:click"` hears each press on a clip, and `"background:click"` a press beside them, with a null `clipId`. A touch on a resize handle is a click. A mouse press there is not, nor is any press on a rotate handle, and a [canvas tool](#canvas-tools) in use takes every press.
- `"clip:doubleclick"` follows the second of two clicks on one clip within half a second, the first of which may have selected it. Two such taps on the timeline fire it, and so does each run of `clip.open`, which leaves the selection as it is. A plugin that binds `doubleTap` to another action silences the first two.

A host reaches these calls through a plugin of its own: `edit.use({ name: "acme-host", setup: studio => studio })` returns the `Studio`.

### Reading the timeline

`clips.tracks()` gives each track's clips, the top track first, with `start` and `length` in seconds where the edit says `"auto"` or `"end"`. A plugin that shows play, the time or the zoom reads them from `edit` and the [editor state](#editor-state), and sends `playback.toggle`, `playhead.step` and `timeline.zoom`.

```typescript
const outline: StudioPlugin = {
  name: "acme-outline",
  setup(studio) {
    const list = document.body.appendChild(document.createElement("ol"));
    studio.signal.addEventListener("abort", () => list.remove());
    const draw = () =>
      list.replaceChildren(
        ...studio.clips
          .tracks()
          .flat()
          .map(({ start, length }) => {
            const item = document.createElement("li");
            item.textContent = `${start}s for ${length}s`;
            return item;
          })
      );
    draw();
    studio.on("edit:changed", draw);
  }
};
```

Three more calls read one clip. Each gives a copy, or null for a clip that isn't in the edit.

- `clips.resolved(clipId)` gives the clip as it plays: `start` and `length` in seconds, and merge fields filled with their values. Read it to draw or measure.
- `clips.template(clipId)` gives the clip as `getEdit()` writes it, with `"auto"`, `"end"` and placeholders such as `{{ NAME }}` in place. Read it to show text a user edits, or to copy a clip with `edit.addClip()`. `edit.getClipById(clipId)` can hold a merge field's value where this holds its placeholder.
- `clips.describe(clipId)` gives what a toolbar shows and the fields alone don't say. `file` is null unless the clip plays a video or a sound. It holds the `trim`, the `speed`, how long the whole file `lasts`, and the `room`: the longest the clip can be. The last two are there once the file has been read, as `files.length(src)` does. `sound` is null for a clip that makes none. It holds the `volume`, whether the clip is `muted`, and `fadeIn` and `fadeOut` in seconds. Where the volume moves in another way than a fade, only `muted` is there. `motion` is null for a clip that can't be seen. It holds `in`, `out`, `slow` and `words` as `clip.motion` takes them, each only where the clip has one. `color` is the colour of words, or of an SVG drawing with only one, and null otherwise.

`timeline.clipAt(x, y)` gives the clip whose block shows at a point, in client pixels, on any of the edit's timelines. It is null where an element of yours covers the block, unless that element has `pointer-events: none`. During a drag it gives the clip under the pointer, never the one dragged.

`timeline.timeAt(x, y)` gives the time at a point on the ruler or the tracks, in seconds, to seek to or to show beside the pointer. It is never below 0, doesn't snap, and can be past the end of the video. It is null anywhere else, on the [tracks' headers](#track-headers), and where something outside the timeline covers it.

`timeline.setRulerFormat(format)` labels the timeline's ruler from `format(seconds, fps)`, such as ``(seconds, fps) => `${Math.round(seconds * fps)}f` `` for frames, until the plugin goes. The format set last wins. It runs once for each label when the zoom, the length, the frame rate or the format changes, up to 1,801 times for a ten-minute edit at full zoom, so keep it cheap. Labels are text, at least 75 pixels apart. A format that throws or returns anything but a string is logged once and dropped, and the ruler goes back to the format before it. The time shown during a drag stays in seconds.

### Reading files

`files` reads a picture, a video or a sound by its URL, whether or not a clip uses it. Each call resolves to undefined for a file the page can't read, such as one whose server sends no CORS headers, and the next call tries it again.

```typescript
const drawWave = async (studio: Studio, src: string, box: HTMLElement) => {
  const wave = await studio.files.wave(src);
  if (wave) box.innerHTML = `<svg viewBox="0 0 ${wave.points} 2" preserveAspectRatio="none"><path d="${wave.path}"/></svg>`;
};
```

- `length(src)` gives a video's or a sound's length in seconds. A file is measured once, for this and for clips whose length is `"auto"`.
- `size(src)` gives a picture's or a video's own `width` and `height`, whatever a clip crops.
- `frame(src, { time, height })` gives a video's picture at `time` as a data URL, `height` pixels high. Ask for a strip's frames all at once: they share one `<video>`, and each resolves as it is drawn.
- `wave(src)` gives a sound's shape, with up to 20 points a second and 4,000 in all, and its `length`. It downloads and decodes the whole file, once, as `length` does for a recording that doesn't say how long it is. Both give undefined for a file that takes over 30 seconds.

### Fonts

`edit.addFont(src)` adds a font to the edit, and `fonts` reads what the editor knows of them.

Rich text loads its text engine and the font it falls back on from `js.shotstack.io`, the built-in fonts come from `templates.shotstack.io`, Google's from `fonts.gstatic.com`, emoji from `cdn.jsdelivr.net`, and what draws emoji and SVG clips and unpacks `.woff2` fonts from `unpkg.com`. A content security policy has to allow those a video uses, and `'unsafe-eval'` for the canvas to draw; where the text engine can't load, rich text shows in a plain font of the browser's.

- `list()` gives Google's fonts, the most used first, each with its `displayName`, `category` and `url`. To use one, call `edit.addFont(url)` and set the clip's `asset.font.family` to its `filename`, the name a render looks it up by.
- `metadata()` gives each font's family name and weight by its URL. It holds the fonts of every edit loaded so far, so read it by the URLs in `getEdit()`. A font added since the load isn't there.
- `supportsBold(clipId)` says whether a rich text clip's font has other weights to show. It is null for any other clip, and for one that names no font Studio can find.
- `on(listener)` runs once a rich text clip's font is first checked, and after each change that redraws a rich text clip.

The `font.prune` action takes the Google fonts no clip uses out of the edit, and leaves your own files in. Neither it nor `font.add`, which `addFont` runs, is an undo step.

### Generating assets

`generation.register` gives the edit its generator. It takes two more parts for whichever plugin draws the generate button. `status` writes a note for it, such as the selected clip's price, and `onSettings` opens your own settings for the model's options.

```typescript
const acmeGenerator: StudioPlugin = {
  name: "acme-generator",
  async setup(studio) {
    studio.generation.register({
      catalogue: await acme.models(),
      generate: async ({ asset, signal }) => ({ url: await acme.generate(asset, { signal }) }),
      status: async ({ model, options, length, signal }) => ({ text: `${await acme.price(model, options, length, { signal })} credits` }),
      onSettings: ({ clipId, model }) => acme.openSettings(clipId, model)
    });
  }
};
```

- `status` hears the selected clip's prompt, model, options and length. Its `signal` aborts when they change.
- A status with `tone: "error"` says the clip can't generate. `onActivate` is what a click on the note does, such as buying credits.
- An edit holds one generator. A second plugin's `generation.register` throws.
- Removing the plugin cancels the generations under way. They fail with "Generation was cancelled".
- Install a generator with `edit.use()`, not through `openStudio`'s `plugins`: closing the editor removes those, and cancels a generation someone may have paid for.
- What the generator returns becomes the clip's plain asset: the `src`, without `prompt`, `model` or `options`, and a `text-to-image`, `image-to-video` or `text-to-speech` clip becomes an image, video or audio clip. A render generates any prompt again with Shotstack's models, so a prompt left beside your file would replace it. A generator registered with `keepPrompt: true` runs those same models, so its `prompt`, `model` and `options` stay beside `src`.

`generation` reads what the edit's generator offers and where each clip's generation stands. A generate button of your own needs little more:

```typescript
const generateButton: StudioPlugin = {
  name: "acme-generate-button",
  setup(studio) {
    const button = document.body.appendChild(document.createElement("button"));
    const selected = () => studio.state.get().selection.at(-1);
    const draw = () => {
      const clipId = selected();
      const generating = clipId !== undefined && studio.generation.clipState(clipId)?.status === "generating";
      button.textContent = generating ? "Generating…" : "Generate";
      button.disabled = !clipId || generating || !studio.generation.hasGenerator();
    };
    button.addEventListener("click", () => {
      const clipId = selected();
      if (clipId) studio.edit.generateClip(clipId).catch(console.warn);
    });
    draw();
    studio.state.on(draw);
    studio.generation.on(draw);
    studio.signal.addEventListener("abort", () => button.remove());
  }
};
```

- `models(type)` gives the catalogue's models for `"image"`, `"video"` or `"audio"`, or an empty list when it has none of that type. It is undefined while the generator has no catalogue, so there is nothing to choose from. Each model lists the `options` Studio can show and names the rest under `unsupported`. A model that requires one of those is left out until the generator has settings.
- `clipState(clipId)` gives `{ status: "generating" }`, or `{ status: "failed", error }` once a generation fails. It is undefined for any other clip, and while a clip has no prompt.
- `status(clipId)` gives the note the generator wrote for the selected clip, and undefined for the rest.
- `openSettings(clipId)` opens the generator's settings on the clip and its model. It returns false when nothing opens. Ask `hasSettings()` before you show a button for it.
- `on(listener)` runs `listener` when any of these may have changed, with the clip's id, or with none when the generator or its settings changed. One generation can run it a few times, as the note is asked for again once the result lands. A prompt that is put on a clip or taken off is a change to the edit: listen for `"edit:changed"` too.

## API Reference

For schema-level details and type definitions, see the [Shotstack API Reference](https://shotstack.io/docs/api/#tocs_edit).

## License

PolyForm Shield License 1.0.0
