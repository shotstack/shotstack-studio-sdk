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
- Plugins that add actions, keys, canvas tools and timeline drawings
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
const { width, height } = edit.getOutputSize();
```

A mutation or `loadEdit()` the edit can't resolve, such as a `start` of `alias://intro` when no clip has that alias, rejects and leaves the edit as it was.

Changes run one at a time. `updateClip()` changes the clip that has that place when you call it, and `deleteClip()` the one that has it when its turn comes. A change whose edit another `loadEdit()` has replaced by then resolves `{ status: "noop", message }`.

`loadEdit()` starts a new undo history. It keeps the one there only when the edit it loads has the same kinds of clip in the same places, and the same fonts, merge fields and soundtrack.

When the editor leaves the page, dispose the timeline, controls and canvas, then call `edit.dispose()`. It stops the edit's audio and video and removes its plugins.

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

A plugin can register the generator instead, with a price and settings of its own: see
[Generating assets](#generating-assets) under Plugins.

Track progress with the events
`"clip:generationStarted"`, `"clip:generationCompleted"` and `"clip:generationFailed"`.

Pass a model catalogue as the registration's `catalogue` option and plugins can list its
models and options. Entries must include their option schema; those without one are ignored. The
[Edit API](https://shotstack.io/docs/api/#shotstack-edit) returns this shape from
`GET /models?expand=options`. The SDK stores a snapshot; fetching and refreshing it remain
the host's responsibility.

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

Plugins read and change the fields with the `merge` [actions](#actions-keys-and-gestures) and `unstable_mergeFields`.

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

| Clips                    | Background                       | Text                             | Border                               |
| ------------------------ | -------------------------------- | -------------------------------- | ------------------------------------ |
| Any other type           | `--ss-clip-bg` `#71717a`         | `--ss-clip-fg` `#333333`         | `--ss-clip-border` `#555555`         |
| Video and image to video | `--ss-clip-video-bg` `#e8def8`   | `--ss-clip-video-fg` `#4a148c`   | `--ss-clip-video-border` `#7c4dff`   |
| Image and text to image  | `--ss-clip-image-bg` `#d1e8ff`   | `--ss-clip-image-fg` `#0d47a1`   | `--ss-clip-image-border` `#2196f3`   |
| Audio and text to speech | `--ss-clip-audio-bg` `#b8e6d4`   | `--ss-clip-audio-fg` `#004d40`   | `--ss-clip-audio-border` `#00897b`   |
| Text and rich text       | `--ss-clip-text-bg` `#ffe4c9`    | `--ss-clip-text-fg` `#bf360c`    | `--ss-clip-text-border` `#e65100`    |
| Caption and rich caption | `--ss-clip-caption-bg` `#fce4ec` | `--ss-clip-caption-fg` `#880e4f` | `--ss-clip-caption-border` `#c2185b` |
| SVG, shape and HTML      | `--ss-clip-svg-bg` `#fbe9e7`     | `--ss-clip-svg-fg` `#bf360c`     | `--ss-clip-svg-border` `#e64a19`     |

- Each variable is one colour. Our styles mix it with transparency where they use it, so `--ss-timeline-line-soft` also sets an empty track's tint.

| Variable                       | Default   | Sets                                                                                    |
| ------------------------------ | --------- | --------------------------------------------------------------------------------------- |
| `--ss-radius-scale`            | `1`       | A multiplier on every corner's radius. `0` squares them                                 |
| `--ss-font`                    | None      | The typeface of the editor's text, in place of each part's system font stack            |
| `--ss-font-mono`               | None      | The typeface of times, merge field names and shortcuts                                  |
| `--ss-timeline-track`          | None      | The band behind each track's clips, in place of a tint of their colour                  |
| `--ss-timeline-track-radius`   | None      | The band's rounding                                                                     |
| `--ss-timeline-track-gap`      | None      | Space between the bands. The tracks keep their height                                   |
| `--ss-timeline-playhead`       | None      | The playhead, in place of `--ss-accent`                                                 |
| `--ss-clip-selected`           | None      | The ring around the selected clip on the timeline, in place of the clip's border colour |
| `--ss-selection`               | `#0d99ff` | The outline and handles of the selected clip on the canvas                              |
| `--ss-selection-active`        | `#40e0ff` | The outline and handles while the pointer is over the clip or dragging it               |
| `--ss-selection-width`         | `1px`     | The outline's width                                                                     |
| `--ss-selection-handle`        | None      | The handles' fill, in place of the outline's colour                                     |
| `--ss-selection-handle-border` | None      | A 1px border around the handles                                                         |
| `--ss-selection-handle-size`   | `8px`     | The corner handles' size. The side handles keep their proportions                       |
| `--ss-selection-handle-radius` | `1px`     | The corner handles' rounding. Half their size makes them round                          |

The canvas draws the selection itself, so the `--ss-selection` variables take colours as hex, `rgb()`, `hsl()` or a name, and lengths in px. A value it can't read keeps its default.

## Plugins

A plugin bundles what you add to the editor, so one call installs it and one call removes it.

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

const { add } = edit.use(stills("https://example.com/still.jpg"));

edit.removePlugin("acme-stills");
```

`use()` returns what `setup` returns. You can install a plugin before or after the canvas and the timeline load.

The `edit` that `setup` receives has the public `Edit` calls, with six left out. `load()`, `loadEdit()` and `dispose()` belong to the host. `use()` and `removePlugin()` manage plugins. A generator from `registerAssetGenerator()` would outlive the plugin, so a plugin registers one with [`unstable_registerGenerator`](#generating-assets). Listen with `on`, not `edit.events`, for the same reason.

That list keeps a plugin's changes to ones its removal can undo. It isn't a sandbox: a plugin runs in your page with everything your own code can reach, so install only plugins you trust.

Removing a plugin, or disposing the edit, takes away its actions, its listeners and whatever it draws. It also aborts the `signal` that `setup` receives. Pass `signal` to `fetch` or `addEventListener` to stop your own work at the same time. `on` returns a function that stops it sooner, as does every other call that listens except `unstable_onTransaction`.

- Names are unique per edit. `use()` throws if the name is already installed.
- If `setup` throws, or returns a promise that rejects, everything it registered is undone and you get the error.
- An error in a listener or a drawing is logged with the plugin's name, and the editor keeps running. A drawing that throws stops.

### Refusing and extending changes

`unstable_onTransaction` sees each change before it settles. The name may change before the call is stable.

```typescript
const fadeIn: StudioPlugin = {
  name: "acme-fade-in",
  setup({ unstable_onTransaction }) {
    unstable_onTransaction({
      veto: ({ clips }) => (clips.some(({ after }) => after?.clip.length === 0) ? "Clips need a length" : undefined),
      append: ({ clips }) => clips.filter(({ before, after }) => !before && after).map(({ id }) => ({ id, updates: { transition: { in: "fade" } } }))
    });
  }
};
```

- `veto` runs on each step of a drag, with `phase: "preview"`, and again when the change commits. Return a reason to refuse. A refused call resolves `{ status: "noop", message }`. A refused drag step leaves the clip where it was.
- `append` runs when the change commits. Its updates join the change, so one undo takes back both. Appends repeat until no plugin adds more, for up to 8 rounds.
- Every clip a plugin updates must pass the API's clip schema. If one fails, the whole change rolls back and the call rejects.
- A hook can't change the edit itself. Return updates from `append` instead.
- Hooks run in install order, and each gets its own copy of the change.
- Hooks don't see undo and redo.
- While any plugin watches, events wait for the commit. A refused change sends none. A drag refused as it ends sends one `edit:changed`, as its previews were on screen.

`unstable_beginTransaction()` writes a plugin's own drag as one undo step. `update` shows each step as it arrives, and returns false when a plugin or the clip schema refuses it, which leaves the clip as it was. `commit` settles the steps as one change, and `cancel` puts the clips back. A change made meanwhile is a change of its own, and neither it nor its undo step holds what the transaction shows. Removing the plugin cancels a transaction it left open.

### Actions, keys and gestures

An action is something a user can do, with a name. Keys, gestures and plugins run actions by name, so a plugin can change what any of them does. These calls may change before they are stable.

```typescript
const skip: StudioPlugin = {
  name: "acme-skip",
  setup({ edit, unstable_actions: actions }) {
    actions.add<number>("acme.skip", {
      can: seconds => (edit.playbackTime + seconds > edit.totalDuration ? "Past the end" : undefined),
      run: seconds => edit.seek(edit.playbackTime + seconds)
    });
    actions.bindKey("Shift+Period", { action: "acme.skip", payload: 5 });
  }
};
```

- `add` names a new action. A second action with the same name throws, so prefix names with your plugin's.
- `wrap` receives an action as it stands and returns the one to use. It can change the payload, refuse in `can` or replace `run`. Wrappers run in install order. A wrapper is built again on each `can` and `run`, so it keeps no state of its own.
- `can` returns a reason to refuse. Buttons and handles ask it often, so keep it cheap. `run` resolves `false` when refused.
- `attempt` runs an action as `run` does, and resolves to why nothing changed, worded for people, or `undefined` once it has. Use it for a control that shows the reason: a run can pass `can` and still change nothing, as a paste does with an empty clipboard. Your own action says so by returning `{ status: "noop", message }`. `attempt` rejects where the action throws.
- Keys are `KeyboardEvent.code` names, with `Mod` for Cmd or Ctrl, `Alt` and `Shift`. The most specific chord held wins, and a chord ignores modifiers it doesn't name. The first of its bindings that can run takes the key, and the browser gets a key nothing takes. Keys work while `Controls` is loaded.
- A plugin that binds a key or gesture replaces what it did until the plugin is removed. `bindKey(key)` with no bindings, or `bindGesture(gesture)` with no action, makes it do nothing.
- `doubleTap` runs its action with `{ clipId }`.

Our own actions sit under anything a plugin binds, so a plugin can rebind their keys or wrap them:

| Action                                                                | Payload                                                                                                    | Keys                                                                                            |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `playback.toggle`, `playback.play`, `playback.pause`, `playback.stop` |                                                                                                            | Space, L, K, J                                                                                  |
| `playhead.step`                                                       | seconds                                                                                                    | ArrowLeft and ArrowRight with no clip selected, further with Shift; Comma and Period by a frame |
| `playhead.goTo`                                                       | `"start"`, `"end"`, `"clipStart"` or `"clipEnd"`                                                           | Home and End, the selected clip's with Shift                                                    |
| `clip.move`                                                           | `{ clipId, x, y }` in pixels                                                                               |                                                                                                 |
| `clip.set`                                                            | `{ clipId, path, value }`, as `path: "opacity"`                                                            |                                                                                                 |
| `clip.template`                                                       | `{ clipId, path, template }`, as `path: "asset.text"` with `template: "Hi {{ NAME }}"`                     |                                                                                                 |
| `clip.timing`                                                         | `{ clipId, start?, length? }`, start a number of seconds or `"auto"`, length a number, `"auto"` or `"end"` |                                                                                                 |
| `clip.nudge`                                                          | `{ x, y }` in pixels                                                                                       | the arrows on a selected clip, 10 px with Shift                                                 |
| `clip.delete`                                                         | `{ clipId }`                                                                                               |                                                                                                 |
| `selection.delete`                                                    |                                                                                                            | Delete or Backspace                                                                             |
| `clip.copy`                                                           |                                                                                                            | Mod+C                                                                                           |
| `clip.paste`                                                          | `{ signal? }`, an `AbortSignal`                                                                            | Mod+V                                                                                           |
| `merge.set`                                                           | `{ find, replace }`                                                                                        |                                                                                                 |
| `merge.remove`                                                        | `{ find }`                                                                                                 |                                                                                                 |
| `merge.bind`                                                          | `{ clipId, path, find, replace? }`                                                                         |                                                                                                 |
| `merge.unbind`                                                        | `{ clipId, path }`                                                                                         |                                                                                                 |
| `font.prune`                                                          |                                                                                                            |                                                                                                 |
| `keyframe.add`                                                        | `{ clipId, path, time, value? }`                                                                           |                                                                                                 |
| `keyframe.move`                                                       | `{ clipId, path, time, to }`                                                                               |                                                                                                 |
| `keyframe.remove`                                                     | `{ clipId, path, time }`                                                                                   |                                                                                                 |
| `keyframe.ease`                                                       | `{ clipId, path, time, easing? }`                                                                          |                                                                                                 |
| `edit.undo`, `edit.redo`                                              |                                                                                                            | Mod+Z, Mod+Shift+Z                                                                              |
| `selection.set`                                                       | `{ clipIds }`                                                                                              |                                                                                                 |
| `clip.open`                                                           | `{ clipId }`                                                                                               | double tap                                                                                      |
| `clip.focus`, `clip.blur`                                             | `{ clipId }` to focus                                                                                      |                                                                                                 |
| `canvas.click`                                                        | `{ clipId }`, null for the background                                                                      |                                                                                                 |
| `canvasTool.use`                                                      | `{ id }`, null for the select tool                                                                         |                                                                                                 |
| `clip.add`                                                            | `{ clip, trackIndex?, start? }`, start in seconds                                                          |                                                                                                 |
| `clip.place`                                                          | `{ clipId, start, trackIndex? }`, start in seconds                                                         |                                                                                                 |
| `clip.split`                                                          | `{ clipId, time? }`, the playhead by default                                                               |                                                                                                 |
| `clip.trim`                                                           | `{ clipId, edge, time? }`, edge `"start"` or `"end"`, the playhead by default                              |                                                                                                 |
| `clip.stepFrame`, `clip.stepTrack`                                    | `{ clipId, direction }`, -1 for earlier or the track above                                                 |                                                                                                 |
| `clip.duplicate`                                                      | `{ clipId }`                                                                                               |                                                                                                 |
| `timeline.zoom`                                                       | `"in"`, `"out"`, `"fit"`, or pixels per second from 10 to 200                                              |                                                                                                 |
| `timeline.snap`                                                       | `{ on }`                                                                                                   |                                                                                                 |
| `canvas.zoom`                                                         | `"in"`, `"out"` or `"fit"`                                                                                 |                                                                                                 |

`clip.paste` reads the clipboard and pastes at the playhead. Run it from a click or a key, as a browser asks for either. One runs at a time, and one still reading as its `signal` aborts, or the edit is disposed, does nothing. `timeline.zoom` zooms the timeline loaded last, and refuses while none is. `"fit"` shows the whole edit from its start. `clip.nudge` moves the selected clip with `clip.move`, which refuses a keyframed position. `selection.delete` deletes the selected clip with `clip.delete`, which refuses the timeline's last clip. The canvas handles ask `clip.move` with `x` and `y` of 0 before they move a clip, so a wrapper that refuses it locks the clip everywhere.

`clip.menu` is yours to add, and the timeline runs it with `{ clipId, x, y }` in client pixels for a right click on a clip and for the clip's menu button, which shows only while the action exists. An action has one owner, so a second `clip.menu` throws.

`merge.set` adds a merge field or changes its value, and refuses a value that a property using the field can't take. `merge.remove` takes a field out of the edit's `merge`, and the clips that used it keep the value they showed. `merge.bind` puts a field's placeholder on a clip's property, and refuses `alias` and a field whose value the property can't take. Given `replace`, it adds the field with that value in the same step, and refuses a field the edit has. `merge.unbind` puts back the value the property shows, and drops the field once no clip uses it. Each is one undo step.

`unstable_mergeFields.forProperty(clipId, path)` names the field a property holds, or the first field where a text holds several. It is null where `getEdit()` writes no placeholder, as for a property dragged off its field. `unstable_mergeFields.resolve(text)` puts each field's value in place of its placeholder, and leaves a placeholder no field answers as written.

`clip.set` refuses a property a merge field holds, so a bound property stays locked until `merge.unbind` takes its field off. Ask `can("clip.set", { clipId, path })` with no `value` to see whether a control of yours should be locked, and why.

`clip.template` writes text with its placeholders: the canvas shows the fields' values, and the edit keeps the text as given. It refuses text the property can't take, a property that holds a number, which `clip.set`, `clip.timing` or `merge.bind` sets, and `alias`, which `clip.set` sets. `clip.timing` sets a clip's start, its length or both. It refuses a number below 0, any other word, and a start or length a merge field holds. Each is one undo step. Both ask `clip.set` first, so a wrapper that refuses a path keeps their changes out too. For text it sees `{ clipId, path, template }`.

`clip.place`, `clip.split`, `clip.trim`, `clip.stepFrame` and `clip.stepTrack` change a clip and its matte as one undo step. `clip.place` keeps the clip's track unless given one, and refuses a place another clip holds. `clip.trim` takes an edge to a time inside the clip. `clip.stepFrame` moves a clip a frame, and the clips that follow it with an `"auto"` start go with it. `clip.duplicate` copies a clip to straight after its end, without its matte.

`clip.focus` highlights a clip on the timeline without selecting it, and on the canvas too while a clip is selected. `clip.blur` ends the highlight, as do a load, the clip's deletion and the removal of the plugin whose `run` focused it last. A key bound to `clip.focus` leaves its highlight behind.

`canvas.click` does what a click on the canvas does: it selects the clip, or clears the selection for null, then [`unstable_onCanvas`](#reading-the-canvas) hears it, and a second on the same clip within half a second is a double tap. Send it from an overlay that takes presses from the clips under it, as our handles do, and stop the press's propagation there: if the handles hear it too, one press is a double tap. The canvas's own presses don't run it, so a wrapper changes only the clicks an overlay sends.

`canvas.zoom` zooms by a factor of 1.2 about the stage's centre, or fits the frame to the stage. It refuses until the canvas loads. The wheel, a pinch and the canvas's own refits don't run it, so a wrapper changes only what sends it.

### Editor state

`unstable_state` gives a plugin the selection, the playhead, the canvas and timeline zoom, the clip in focus, the canvas tool in use and whether the timeline snaps. None of it enters the edit or its history.

```typescript
const follow: StudioPlugin = {
  name: "acme-follow",
  setup({ unstable_state: state }) {
    state.on(({ selection, playhead }) => console.log(selection, playhead));
  }
};
```

- `get()` returns the state as it stands. It is frozen, so it can be kept.
- `on` hears each change until the call it returns, or the plugin's removal.
- `selection` holds clip ids, the clip selected last at the end. The `selection.set` action selects several, and the canvas and timeline show each.
- `focusedClip` is the id of the clip `clip.focus` highlights. It is null after `clip.blur`, a load or the clip's deletion.
- `snapping` is true until `timeline.snap` turns it off. It is the timeline's only: with it off, a clip moved or trimmed there lands where the pointer leaves it, clear of the clips beside it, while the canvas keeps its own guides. It outlasts a load.

### Keyframes

Every edit keyframes any number a clip can animate, named by its path: `opacity`, `scale`, `offset.x`, `transform.rotate.angle`, `asset.volume` or `filters.0.value`. Keyframes stay in the clip's own fields as tweens, so a render matches the preview. `unstable_keyframes` reads them and the `keyframe` actions change them, so plugins that show or edit keyframes see each other's changes.

```typescript
const diamonds: StudioPlugin = {
  name: "acme-diamonds",
  setup({ unstable_keyframes: keyframes, unstable_state: state }) {
    const draw = () => {
      const clipId = state.get().selection.at(-1);
      const times = clipId ? (keyframes.get(clipId, "opacity") ?? []).map(({ time }) => time) : [];
      // Draw a diamond at each time
    };
    keyframes.on(draw);
    state.on(draw);
  }
};
```

- Times are seconds from the clip's start. They snap to the output's frames, and a keyframe answers to any time within half a frame of it.
- `keyframe.add` without a `value` keeps what the property shows at that time. A keyframe already at that time takes the value.
- `keyframe.ease` sets the curve from the keyframe at `time` to the next, written as the template's `interpolation: "bezier"` with that `easing`. Without an `easing` the curve goes back to linear. A keyframe keeps its easing as it moves or changes value, and a new one starts linear.
- An action that changes the edit is one undo step.
- A property `clip.set` also refuses keyframes, with the same reason. So does a number the template can't animate, such as `length`.
- `get()` returns null for an animation Studio can show but not edit, such as tweens with gaps between them or a merge field inside them.
- One keyframe is a static value, so the first keyframe on a property waits outside the edit until a second one joins it. Changing the selection or loading an edit forgets it.

### Canvas overlays

`unstable_registerCanvasOverlay` gives a plugin its own layer on the canvas, above the frame. The layer is a PixiJS container in the edit's pixels, so a drawing keeps its place in the frame as the canvas zooms and pans. Frame captures leave it out.

```typescript
import { Graphics } from "pixi.js";

const thirds: StudioPlugin = {
  name: "acme-thirds",
  setup({ edit, unstable_registerCanvasOverlay: registerCanvasOverlay, unstable_state: state }) {
    const lines = new Graphics();
    registerCanvasOverlay({
      mount(layer) {
        layer.addChild(lines);
      },
      draw() {
        const { width, height } = edit.getOutputSize();
        lines.clear();
        for (const third of [1, 2]) {
          lines.moveTo((width * third) / 3, 0).lineTo((width * third) / 3, height);
          lines.moveTo(0, (height * third) / 3).lineTo(width, (height * third) / 3);
        }
        // One screen pixel wide at any zoom
        lines.stroke({ width: 1 / state.get().canvasZoom, color: 0xffffff });
      }
    });
  }
};
```

- `draw` runs each frame, so keep it cheap. `unstable_getResolvedClip(clipId)` read there gives a value as it is dragged, and as a cancelled drag puts it back.
- A canvas created later mounts the overlay again.

### Canvas tools

`unstable_registerCanvasTool` adds a tool that takes presses on the canvas. The `canvasTool.use` action puts it in use as `name:id`, and `{ id: null }` gives our select tool back.

```typescript
const stamp = (src: string): StudioPlugin => ({
  name: "acme-stamp",
  setup({ edit, unstable_registerCanvasTool: registerCanvasTool, unstable_actions: actions }) {
    registerCanvasTool({
      id: "stamp",
      up(point) {
        const { width, height } = edit.getOutputSize();
        // Offsets run from the centre, as fractions of the output, with y up
        const offset = { x: point.x / width - 0.5, y: 0.5 - point.y / height };
        edit.addTrack(0, { clips: [{ asset: { type: "image", src }, start: edit.playbackTime, length: 3, offset }] });
      }
    });
    actions.bindKey("KeyS", { action: "canvasTool.use", payload: { id: "acme-stamp:stamp" } });
  }
});
```

- Points are in the edit's pixels. The event is the browser's.
- A tool gets the main button's presses. While it is in use, clips don't select and the selection handles hide. The middle button still pans, and two fingers still pinch.
- A touch reaches the tool once it moves or lifts, so a second finger can start a pinch. A pinch that starts mid-press ends the press with `cancel`, and so does another tool coming into use.
- Removing the plugin gives the select tool back.
- An error in a tool is logged with the plugin's name.

### Clip renderers

`unstable_registerClipRenderer(type, renderer)` takes the timeline's blocks for clips of one asset type over from ours. If two plugins draw the same type, the one installed last wins.

```typescript
const swatches: StudioPlugin = {
  name: "acme-swatches",
  setup({ unstable_registerClipRenderer: registerClipRenderer }) {
    registerClipRenderer("text", {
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

`unstable_registerClipDecoration` draws on every clip's block, over whichever renderer drew it. Decorations from several plugins stack.

```typescript
const beats = (every: number): StudioPlugin => ({
  name: "acme-beats",
  setup({ unstable_registerClipDecoration: registerClipDecoration }) {
    registerClipDecoration({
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

`unstable_registerTrackDecoration` draws on every track's row, with the track's clips to hand.

```typescript
const adder: StudioPlugin = {
  name: "acme-adder",
  setup({ unstable_registerTrackDecoration: registerTrackDecoration }) {
    registerTrackDecoration({
      render(track, layer) {
        const end = Math.max(0, ...track.clips.map(clip => clip.start + clip.length));
        const add = document.createElement("button");
        add.textContent = "+";
        add.style.cssText = `position: absolute; top: 4px; pointer-events: auto; left: calc(${end} * var(--ss-timeline-pixels-per-second) * 1px + 8px)`;
        layer.replaceChildren(add);
      }
    });
  }
});
```

- The layer covers the row, above its clips. `--ss-timeline-pixels-per-second` holds the zoom, so place things by time with `calc(<seconds> * var(--ss-timeline-pixels-per-second) * 1px)` and they keep their place at any zoom.
- Presses pass through the layer. Anything you give `pointer-events: auto` takes its own presses, and they never reach the timeline.
- `render` runs for every row when the zoom, the selection or anything in the edit changes, so keep it cheap.

### Track headers

`unstable_registerTrackHeader` heads every track with a cell, in a column on the left that holds still while the tracks scroll sideways. The ruler, the clips and the playhead move over to make room.

```typescript
const names: StudioPlugin = {
  name: "acme-names",
  setup({ unstable_registerTrackHeader: registerTrackHeader }) {
    registerTrackHeader({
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

`unstable_setTrackRows({ heights, align })` sizes the timeline's rows. `heights` maps an asset type, or `default`, to pixels, or to a function of the track's clips. `align: "center"` stacks a few tracks in the middle of the timeline. What you leave out keeps its value, and rows stay at least 52 px tall on a touch screen. Removing the plugin puts the rows back.

### Dragging clips in

`unstable_dragClip` drags a clip in from your own UI, such as a panel's photos.

```typescript
const gallery = (photo: HTMLImageElement): StudioPlugin => ({
  name: "acme-gallery",
  setup({ signal, unstable_dragClip: dragClip }) {
    photo.style.touchAction = "none";
    photo.addEventListener("pointerdown", event => dragClip(event, { asset: { type: "image", src: photo.src }, start: 0, length: 3 }), { signal });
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
  setup({ signal, unstable_thumbnail: thumbnail, unstable_clipAt: clipAt }) {
    const strip = document.createElement("div");
    document.body.append(strip);
    for (const time of [0, 5, 10]) {
      const still = strip.appendChild(new Image());
      thumbnail(time, { width: 160, format: "jpeg" }).then(src => (still.src = src));
    }
    document.addEventListener("dblclick", event => console.log(clipAt(event.clientX, event.clientY)), { signal });
  }
};
```

- `unstable_clipAt(x, y)` gives the clip a press at that point would land on. It is null off the canvas and where no clip shows.
- `unstable_getClipRect(clipId)` gives the clip's box, or null while the clip draws nothing at the playhead, such as outside its time, before it loads or between a caption's words. A clip that only makes sound never has one.
- `unstable_thumbnail(time)` draws the edit at `time` without moving the playhead. The canvas holds its last frame while one draws, which stalls playback for that moment. Thumbnails and `captureFrame()` take turns.
- `unstable_getClipFrame(clipId)` says where the clip sits in the edit's own pixels, the same at any zoom, with its angles in degrees. To place a Pixi container on the clip in an [overlay](#canvas-overlays), set its `position` to `x` and `y`, its `pivot` to `pivotX` and `pivotY`, its `scale` to `scaleX` and `scaleY`, its `angle` to `rotation`, and its `skew` to `skewX` and `skewY` in radians. `width` and `height` are the clip's size before its scale. It is null for a clip that only makes sound.
- `unstable_whenSettled()` resolves once every asset has loaded and every clip whose size changed has redrawn.
- `unstable_getFrame()` gives two boxes in the canvas container's own pixels, as `{ left, top, right, bottom }`: `frame`, the output on screen, and `stage`, the container. It is null until the canvas loads. `unstable_onFrame(listener)` runs `listener` when either moves, on a zoom, a pan or a resize.
- `unstable_onCanvas(event, listener)` runs `listener` with `{ clipId }` as a press lands on the canvas, once the selection has changed. `"clip:click"` hears each press on a clip, and `"background:click"` a press beside them, with a null `clipId`. A touch on a resize handle is a click. A mouse press there is not, nor is any press on a rotate handle, and a [canvas tool](#canvas-tools) in use takes every press.
- `"clip:doubleclick"` follows the second of two clicks on one clip within half a second, the first of which may have selected it. Two such taps on the timeline fire it, and so does each run of `clip.open`, which leaves the selection as it is. A plugin that binds `doubleTap` to another action silences the first two.

A host reaches these calls through a plugin of its own: `edit.use({ name: "acme-host", setup: context => context })` returns the context.

### Reading the timeline

`unstable_getTracks()` gives each track's clips, the top track first, with `start` and `length` in seconds where the edit says `"auto"` or `"end"`. A plugin that shows play, the time or the zoom reads them from `edit` and the [editor state](#editor-state), and sends `playback.toggle`, `playhead.step` and `timeline.zoom`.

```typescript
const outline: StudioPlugin = {
  name: "acme-outline",
  setup({ on, signal, unstable_getTracks: getTracks }) {
    const list = document.body.appendChild(document.createElement("ol"));
    signal.addEventListener("abort", () => list.remove());
    const draw = () =>
      list.replaceChildren(
        ...getTracks()
          .flat()
          .map(({ start, length }) => {
            const item = document.createElement("li");
            item.textContent = `${start}s for ${length}s`;
            return item;
          })
      );
    draw();
    on("edit:changed", draw);
  }
};
```

Two more calls read one clip. Each gives a copy, or null for a clip that isn't in the edit.

- `unstable_getResolvedClip(clipId)` gives the clip as it plays: `start` and `length` in seconds, and merge fields filled with their values. Read it to draw or measure.
- `unstable_getTemplateClip(clipId)` gives the clip as `getEdit()` writes it, with `"auto"`, `"end"` and placeholders such as `{{ NAME }}` in place. Read it to show text a user edits, or to copy a clip with `edit.addClip()`. `edit.getClipById(clipId)` can hold a merge field's value where this holds its placeholder.

`unstable_timelineClipAt(x, y)` gives the clip whose block shows at a point, in client pixels, on any of the edit's timelines. It is null where an element of yours covers the block, unless that element has `pointer-events: none`. During a drag it gives the clip under the pointer, never the one dragged.

`unstable_setRulerFormat(format)` labels the timeline's ruler from `format(seconds, fps)`, such as ``(seconds, fps) => `${Math.round(seconds * fps)}f` `` for frames, until the plugin goes. The format set last wins. It runs once for each label when the zoom, the length, the frame rate or the format changes, up to 1,801 times for a ten-minute edit at full zoom, so keep it cheap. Labels are text, at least 75 pixels apart. A format that throws or returns anything but a string is logged once and dropped, and the ruler goes back to the format before it. The time shown during a drag stays in seconds.

### Fonts

`edit.addFont(src)` adds a font to the edit, and `unstable_fonts` reads what the editor knows of them.

- `list()` gives Google's fonts, the most used first, each with its `displayName`, `category` and `url`. To use one, call `edit.addFont(url)` and set the clip's `asset.font.family` to its `filename`, the name a render looks it up by.
- `metadata()` gives each font's family name and weight by its URL. It holds the fonts of every edit loaded so far, so read it by the URLs in `getEdit()`. A font added since the load isn't there.
- `supportsBold(clipId)` says whether a rich text clip's font has other weights to show. It is null for any other clip, and for one that names no font Studio can find.
- `on(listener)` runs once a rich text clip's font is first checked, and after each change that redraws a rich text clip.

The `font.prune` action takes the Google fonts no clip uses out of the edit, and leaves your own files in. Neither it nor `addFont` is an undo step.

### Generating assets

`unstable_registerGenerator` gives the edit its generator, as `registerAssetGenerator` does, with two more parts for whichever plugin draws the generate button. `status` writes a note for it, such as the selected clip's price, and `onSettings` opens your own settings for the model's options.

```typescript
const acmeGenerator: StudioPlugin = {
  name: "acme-generator",
  async setup({ unstable_registerGenerator: registerGenerator }) {
    registerGenerator({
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
- An edit holds one generator. A second plugin's `unstable_registerGenerator` throws, and so does `registerAssetGenerator` while a plugin's generator is in place.
- Removing the plugin cancels the generations under way. They fail with "Generation was cancelled".
- What a plugin's generator returns becomes the clip's plain asset: the `src`, without `prompt`, `model` or `options`, and a `text-to-image`, `image-to-video` or `text-to-speech` clip becomes an image, video or audio clip. A render generates any prompt again with Shotstack's models, so a prompt left beside your file would replace it. `registerAssetGenerator` keeps the prompt beside `src`.

`unstable_generation` reads what the edit's generator offers and where each clip's generation stands, whichever way the generator was registered. A generate button of your own needs little more:

```typescript
const generateButton: StudioPlugin = {
  name: "acme-generate-button",
  setup({ edit, signal, unstable_state: state, unstable_generation: generation }) {
    const button = document.body.appendChild(document.createElement("button"));
    const selected = () => state.get().selection.at(-1);
    const draw = () => {
      const clipId = selected();
      const generating = clipId !== undefined && generation.clipState(clipId)?.status === "generating";
      button.textContent = generating ? "Generating…" : "Generate";
      button.disabled = !clipId || generating || !generation.hasGenerator();
    };
    button.addEventListener("click", () => {
      const clipId = selected();
      if (clipId) edit.generateClip(clipId).catch(console.warn);
    });
    draw();
    state.on(draw);
    generation.on(draw);
    signal.addEventListener("abort", () => button.remove());
  }
};
```

- `models(type)` gives the catalogue's models for `"image"`, `"video"` or `"audio"`, or an empty list when it has none of that type. It is undefined while the generator has no catalogue, so there is nothing to choose from. Each model lists the `options` Studio can show and names the rest under `unsupported`. A model that requires one of those is left out until the generator has settings.
- `clipState(clipId)` gives `{ status: "generating" }`, or `{ status: "failed", error }` once a generation fails. It is undefined for any other clip.
- `status(clipId)` gives the note the generator wrote for the selected clip, and undefined for the rest.
- `openSettings(clipId)` opens the generator's settings on the clip and its model. It returns false when nothing opens. Ask `hasSettings()` before you show a button for it.
- `on(listener)` runs `listener` when any of these may have changed, with the clip's id, or with none when the generator or its settings changed. One generation can run it a few times, as the note is asked for again once the result lands.

## API Reference

For schema-level details and type definitions, see the [Shotstack API Reference](https://shotstack.io/docs/api/#tocs_edit).

## License

PolyForm Shield License 1.0.0
