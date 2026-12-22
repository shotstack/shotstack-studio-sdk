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
- Extensible UI via `UIController` button API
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
import { Edit, Canvas, Controls, Timeline, UIController } from "@shotstack/shotstack-studio";

// 1) Load a template
const response = await fetch("https://shotstack-assets.s3.amazonaws.com/templates/hello-world/hello.json");
const template = await response.json();

// 2) Create core components
const edit = new Edit(template);
const canvas = new Canvas(edit);
const ui = UIController.create(edit, canvas);

// 3) Load canvas and edit
await canvas.load();
await edit.load();

// 4) Register toolbar buttons
ui.registerButton({
  id: "text",
  icon: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3H13"/><path d="M8 3V13"/><path d="M5 13H11"/></svg>`,
  tooltip: "Add Text"
});

// 5) Handle button clicks
ui.on("button:text", ({ position }) => {
  edit.addTrack(0, {
    clips: [
      {
        asset: {
          type: "rich-text",
          text: "Title",
          font: { family: "Work Sans", size: 72, weight: 600, color: "#ffffff", opacity: 1 },
          align: { horizontal: "center", vertical: "middle" }
        },
        start: position,
        length: 5,
        width: 500,
        height: 200
      }
    ]
  });
});

// 6) Initialize the Timeline
const timelineContainer = document.querySelector("[data-shotstack-timeline]") as HTMLElement;
const timeline = new Timeline(edit, timelineContainer, { resizable: true });
await timeline.load();

// 7) Add keyboard controls
const controls = new Controls(edit);
await controls.load();

// 8) Add event handlers
edit.events.on("clip:selected", data => {
  console.log("Clip selected:", data);
});
```

Your HTML must include both containers:

```html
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

When the editor leaves the page, dispose the UI, timeline, controls and canvas, then call `edit.dispose()`. It stops the edit's audio and video and removes its plugins. It goes last because disposing the UI can still save text the user has just typed.

Each `html5` clip pre-renders all its frames when it loads, for smooth playback. An edit that is only captured with `edit.captureFrame()` can wait until it plays instead:

```typescript
const edit = new Edit(templateJson, { html5Prerender: "on-play" });
```

Captured frames are the same either way. Until the edit plays, the canvas shows each `html5` clip as a still of its frame at the playhead, in its layer and with its effects. Playback stays choppy until the frames are ready, so keep the default, `"on-load"`, for an edit that someone watches.

`edit.getPendingCaptures()` returns `{ pending, total, progress }`: how many `html5` clips are still preparing smooth playback, out of those that will play pre-rendered frames, and how far along they are, from 0 to 1 by frames baked. Failed clips, and an `"on-play"` edit's clips before it plays, count in neither number. The timeline shows this as a ring around its play button and a ring in each preparing clip. A player of your own can read it on the capture events, and a few times a second in between, since progress moves without them:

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

| Category | Event Names |
| --- | --- |
| Playback | `playback:play`, `playback:pause` |
| Timeline | `timeline:updated`, `timeline:backgroundChanged`, `timeline:resized` |
| Clip lifecycle | `clip:added`, `clip:selected`, `clip:updated`, `clip:deleted`, `clip:restored`, `clip:copied`, `clip:loadFailed`, `clip:unresolved` |
| Selection | `selection:cleared` |
| Edit state | `edit:changed`, `edit:undo`, `edit:redo` |
| Track | `track:added`, `track:removed` |
| Duration | `duration:changed` |
| Output | `output:resized`, `output:resolutionChanged`, `output:aspectRatioChanged`, `output:fpsChanged`, `output:formatChanged`, `output:destinationsChanged` |
| Merge fields | `mergefield:changed` |
| `html5` pre-rendering | `clip:captureStarted`, `clip:captureCompleted`, `clip:captureFailed` |

A failed capture's `fallback` is `"static-placeholder"` when the clip shows a placeholder, or `"scaled-frames"` when a sharper pre-render failed and the clip keeps its current frames.

### Generating assets from prompts

An image, video or audio asset can carry a `prompt`. Rendering generates from the prompt;
`src`, when present, is the editor preview. Register a generator and the editor offers a
generate action in the toolbar's generate pane:

```typescript
edit.registerAssetGenerator(async ({ clipId, asset, signal }) => {
	const url = await myBackend.generate(asset, { signal });
	return { url };
});
```

A plugin can register the generator instead, with a price and settings of its own: see
[Generating assets](#generating-assets) under Plugins.

A host can trigger the same generation directly, without the toolbar: `await
edit.generateClip(clipId)` runs it for a prompt-bearing clip. Track progress with the events
`"clip:generationStarted"`, `"clip:generationCompleted"` and `"clip:generationFailed"`.

Pass a model catalogue as the registration's `catalogue` option to show model and option
controls. Entries must include their option schema; those without one are ignored. The
[Edit API](https://shotstack.io/docs/api/#shotstack-edit) returns this shape from
`GET /models?expand=options`. The SDK stores a snapshot; fetching and refreshing it remain
the host's responsibility.

The SDK writes the returned URL to the clip, so the change is undoable and autosaves
like any other edit. It tracks whether a clip is generating or has failed, and renders
those states; a rejection's message is shown as-is next to a retry action. Everything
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

On a touch screen the canvas tools and the zoom buttons form one strip along the bottom edge of the canvas, or down its right edge on a landscape phone. Buttons from `registerButton` go into a More menu on that strip.

On a phone, a row of the selected clip's tools sits at the top of the canvas, and a tool opens its properties in a sheet along the bottom of the screen, or down the canvas's right edge while the phone is landscape. The bottom sheet is `position: fixed` inside the `data-shotstack-studio` element, so an ancestor with a transform, filter or other containing-block property docks it to that ancestor instead of the screen.

On a tablet, a pane stays docked inside the canvas's right edge. It shows the selected clip's tools and properties, and with nothing selected the edit's size, background and frame rate, which then leave the canvas strip. An edit shown at fit refits into the space beside the pane, and a zoom the user chose is kept.

### UIController

`UIController` manages built-in UI wiring and extensible button events.

```typescript
import { UIController } from "@shotstack/shotstack-studio";

const ui = UIController.create(edit, canvas, { mergeFields: true });

ui.registerButton({
  id: "add-title",
  icon: `<svg viewBox="0 0 16 16">...</svg>`,
  tooltip: "Add Title"
});

const unsubscribe = ui.on("button:add-title", ({ position }) => {
  console.log("Button clicked at", position, "seconds");
});

ui.unregisterButton("add-title");
unsubscribe();
ui.dispose();
```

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

On phones and tablets the timeline shows an action bar of touch-sized buttons: Undo and Redo, Paste while no clip is selected, plus Split, Trim start, Trim end and Delete while one is, and a More menu with Duplicate, Paste, Nudge (a frame at a time) and Move up or down a track. A tap on a button that can't act, such as a Split with the playhead outside the clip, says why instead. The bar sits in the toolbar row, icons only, when the toolbar is over 600 px wide and has room beside the centred playback controls. Otherwise, and always on narrow or short touch screens, it takes a 64 px row under the tracks, with a label under each icon. Set `actionBar` to `"never"` if your page has its own buttons, or `"always"` to show the bar on desktop too. The default is `"auto"`. The bottom row takes 64 px from the tracks, so give the container a little more `height` there.

On a narrow or short touch screen, a timeline in a container under 212 px tall drops its toolbar, and the action bar carries Play, the time and a Tracks button. Tracks sets the container's height to 250 px (70% of the window if less, never under 212 px); the added height goes to the tracks while the toolbar stays hidden, and Hide tracks puts back the height it replaced, unless something else has resized the container since; `timeline:resized` fires after each, and after a restore that a change of orientation or layout triggers, whether or not `resizable` is set.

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

| Code | Reason |
| --- | --- |
| `ai-pending` | A prompt clip hasn't been generated yet |
| `output-format` | `output.format` isn't `mp4`, or the edit sets `output.range` or `output.scaleTo` |
| `video-source` | The browser can't decode a video (MP4 and WebM only) |
| `chroma-key` | A video uses chroma key |
| `filter` | A clip uses a filter |
| `html` | An `html` clip that isn't the plain text form, or any `html5` clip |
| `effect` | An effect without a preset in the editor |
| `transition` | A transition without a preset in the editor |
| `font` | A font that is neither built in (including the Google catalogue) nor loaded with the edit's `timeline.fonts` |
| `luma` | A luma matte whose source is a video |
| `too-long` | The edit runs longer than five minutes, or than the shorter limit for sizes above 1080p (75 seconds at 4K) |
| `browser` | The browser can't encode H.264 at the output size, or AAC when the edit has audio |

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

When merge-field-aware UI is required, enable it via `UIController` options:

```typescript
const ui = UIController.create(edit, canvas, { mergeFields: true });
```

The option installs the `merge-fields` plugin. It lists the edit's merge fields in the canvas toolbar, and gives video and image clips an Advanced menu whose Dynamic Source switch puts the clip's source in a merge field. Each of our fields that a merge field can hold, such as a clip's start, length and scale, gets a `{ }` menu that binds the property to a field, makes a field from the value it shows, or clears the binding. Each change made there is one undo step. Typing `{{` in a rich-text clip's text suggests the edit's fields. To show them without the option, install the plugin before creating the UI:

```typescript
import { mergeFields } from "@shotstack/shotstack-studio";

edit.use(mergeFields());
const ui = UIController.create(edit, canvas);
```

A UI that installed the plugin removes it when disposed, once no other UI on the edit asks for it.

You can also subscribe to merge field events when integrations update merge data:

```typescript
edit.events.on("mergefield:changed", ({ fields }) => {
  console.log("Merge fields updated:", fields.length);
});
```

## Custom UI Buttons

Use `UIController` to register and handle custom button actions.

```typescript
ui.registerButton({
  id: "text",
  icon: `<svg viewBox="0 0 16 16">...</svg>`,
  tooltip: "Add Text",
  dividerBefore: true
});

ui.on("button:text", ({ position, selectedClip }) => {
  console.log("Current time (seconds):", position);
  console.log("Current selection:", selectedClip);
});

ui.unregisterButton("text");
```

## Theme

The editor's colours, corners and fonts are CSS variables. Set them on `:root`, or on an element holding the editor. Our defaults have no specificity, so your rule wins wherever it sits in the page.

```css
:root {
  --ss-toolbar-bg: #ffffff;
  --ss-toolbar-fg: #111827;
  --ss-accent-strong: #7c3aed;
}
```

| Variable | Default | Colours |
| --- | --- | --- |
| `--ss-toolbar-bg` | `#18181b` | The toolbars above the canvas |
| `--ss-toolbar-raised-bg` | `#202024` | Their popups, the properties panel and its sheets |
| `--ss-toolbar-fg` | `#ffffff` | Text, icons, lines and hover tints on those |
| `--ss-toolbar-inset` | `#000000` | Fields and tooltips set into them |
| `--ss-toolbar-input-fg` | `#fafafa` | Text typed into a prompt |
| `--ss-notice-bg` | `#111827` | The buffering notice on the canvas |
| `--ss-notice-fg` | `#ffffff` | Its text and spinner |
| `--ss-sidebar-bg` | `#ffffff` | The rails beside the canvas |
| `--ss-sidebar-fg` | `#000000` | Their icons, lines and drag handles, and the zoom controls |
| `--ss-menu-bg` | `#ffffff` | The font menu and the rails' popups |
| `--ss-menu-fg` | `#000000` | Their text, lines and greys |
| `--ss-dialog-bg` | `#ffffff` | The message shown when the browser can't run WebGL |
| `--ss-dialog-fg` | `#18181b` | Its title |
| `--ss-dialog-muted` | `#71717a` | Its text |
| `--ss-dialog-icon` | `#a1a1aa` | Its icon |
| `--ss-timeline-bg` | `#ffffff` | The timeline, its action bar and the clip menu |
| `--ss-timeline-fg` | `#1f2937` | Their text, and the action bar's status |
| `--ss-timeline-strong` | `#374151` | The play button, focus rings and prompts |
| `--ss-timeline-strong-hover` | `#4b5563` | The play button on hover |
| `--ss-timeline-muted` | `#6b7280` | Buttons, times, ruler labels and menu icons |
| `--ss-timeline-faint` | `#9ca3af` | Disabled items, shortcuts and an empty timeline's text |
| `--ss-timeline-line-strong` | `#d1d5db` | Ruler ticks and pressed buttons |
| `--ss-timeline-line` | `#e5e7eb` | Borders, button hovers and the zoom track |
| `--ss-timeline-line-soft` | `#f3f4f6` | Lines between tracks, and menu hovers |
| `--ss-timeline-empty-track` | `#f9fafb` | An empty track |
| `--ss-timeline-tooltip-bg` | `#1a1a2e` | The time shown while dragging a clip |
| `--ss-timeline-tooltip-fg` | `#ffffff` | Its text |
| `--ss-accent` | `#3b82f6` | The keyframe button, the playhead, selections and drop targets |
| `--ss-accent-strong` | `#2563eb` | Done buttons, focus rings and the canvas settings' controls |
| `--ss-on-accent` | `#ffffff` | Text on Done buttons |
| `--ss-control-accent` | `#007aff` | Checkboxes and the selected colour tab |
| `--ss-secondary` | `#6366f1` | A timing field being edited, a clip's length, toggles that are on and the merge fields popup |
| `--ss-secondary-soft` | `#818cf8` | The length label |
| `--ss-secondary-strong` | `#4f46e5` | The button that adds a merge field |
| `--ss-merge` | `#4ecdc4` | Values linked to merge fields |
| `--ss-merge-soft` | `#5df5eb` | Those on hover |
| `--ss-on-merge` | `#1a1a2e` | Text on a picked merge field |
| `--ss-custom-font` | `#d4a574` | The edit's own fonts in the font menu |
| `--ss-custom-font-strong` | `#a67c4a` | Their badge text |
| `--ss-custom-font-bg` | `#fefdfb` | The top of their section |
| `--ss-mask` | `#00d4aa` | A luma mask on a clip: its badge, and the rings while attaching one |
| `--ss-mask-strong` | `#00b496` | The badge's shading |
| `--ss-mask-stronger` | `#00a082` | The badge when pressed |
| `--ss-on-mask` | `#0a1a15` | Text on the badge |
| `--ss-mask-removing` | `#ff5a5a` | The badge while its mask is being removed |
| `--ss-mask-removing-strong` | `#c83c3c` | Its shading |
| `--ss-danger` | `#ef4444` | Fields with an error |
| `--ss-danger-soft` | `#f87171` | Error notes and a model picker that failed |
| `--ss-danger-softer` | `#fca5a5` | Generation errors |
| `--ss-danger-strong` | `#dc2626` | Text in a canvas size field with an error, and a clip's error badge |
| `--ss-on-danger` | `#ffffff` | Text on that badge |
| `--ss-warning` | `#d97706` | A canvas size loaded over the limit |
| `--ss-warning-strong` | `#b45309` | Its text |
| `--ss-warning-soft` | `#fcd34d` | Generation warnings |
| `--ss-success` | `#22c55e` | A clip's start, and snap lines |
| `--ss-success-soft` | `#34d399` | The option that creates a merge field |
| `--ss-clip-ink` | `#000000` | Tints on clips: trim handles, badges and the menu button |
| `--ss-clip-highlight` | `#ffffff` | Highlights on clips, and text over thumbnails |
| `--ss-clip-thumbnail-bg` | `#0d0d0d` | Behind a clip's thumbnails |
| `--ss-clip-focus` | `#ffab00` | A clip highlighted from outside the timeline |
| `--ss-clip-generating` | `#6d28d9` | The spinner on a clip being generated |
| `--ss-shadow` | `#000000` | Shadows, and the shade over thumbnails |
| `--ss-knob` | `#ffffff` | Slider thumbs, toggle knobs and checks |

Clips are coloured by asset type. A track holding one type takes that type's background at 30%.

| Clips | Background | Text | Border |
| --- | --- | --- | --- |
| Any other type | `--ss-clip-bg` `#71717a` | `--ss-clip-fg` `#333333` | `--ss-clip-border` `#555555` |
| Video | `--ss-clip-video-bg` `#e8def8` | `--ss-clip-video-fg` `#4a148c` | `--ss-clip-video-border` `#7c4dff` |
| Image | `--ss-clip-image-bg` `#d1e8ff` | `--ss-clip-image-fg` `#0d47a1` | `--ss-clip-image-border` `#2196f3` |
| Audio | `--ss-clip-audio-bg` `#b8e6d4` | `--ss-clip-audio-fg` `#004d40` | `--ss-clip-audio-border` `#00897b` |
| Text and rich text | `--ss-clip-text-bg` `#ffe4c9` | `--ss-clip-text-fg` `#bf360c` | `--ss-clip-text-border` `#e65100` |
| Shape | `--ss-clip-shape-bg` `#fff3b8` | `--ss-clip-shape-fg` `#f57f17` | `--ss-clip-shape-border` `#f9a825` |
| Caption and rich caption | `--ss-clip-caption-bg` `#fce4ec` | `--ss-clip-caption-fg` `#880e4f` | `--ss-clip-caption-border` `#c2185b` |
| SVG | `--ss-clip-svg-bg` `#fbe9e7` | `--ss-clip-svg-fg` `#bf360c` | `--ss-clip-svg-border` `#e64a19` |
| HTML | `--ss-clip-html-bg` `#b3e5fc` | `--ss-clip-html-fg` `#006064` | `--ss-clip-html-border` `#0097a7` |
| Luma | `--ss-clip-luma-bg` `#cfd8dc` | `--ss-clip-luma-fg` `#37474f` | `--ss-clip-luma-border` `#546e7a` |
| Text to image | `--ss-clip-text-to-image-bg` `#e8eaf6` | `--ss-clip-text-to-image-fg` `#1a237e` | `--ss-clip-text-to-image-border` `#5c6bc0` |
| Image to video | `--ss-clip-image-to-video-bg` `#ede7f6` | `--ss-clip-image-to-video-fg` `#311b92` | `--ss-clip-image-to-video-border` `#7e57c2` |
| Text to speech | `--ss-clip-text-to-speech-bg` `#f3e5f5` | `--ss-clip-text-to-speech-fg` `#4a148c` | `--ss-clip-text-to-speech-border` `#ab47bc` |
| A clip that failed to load or generate | `--ss-clip-error-bg` `#fef2f2` | `--ss-clip-error-fg` `#991b1b` | `--ss-clip-error-border` `#fca5a5` |

- Each variable is one colour. Our styles mix it with transparency where they use it, so `--ss-toolbar-fg` also sets the toolbars' muted text, lines and hover tints.
- The menus' greys mix `--ss-menu-fg` into `--ss-menu-bg`, so those two restyle a whole menu.
- The clip menu and the action bar's More menu open on the page body, so they take variables set on `:root`.

| Variable | Default | Sets |
| --- | --- | --- |
| `--ss-radius-scale` | `1` | A multiplier on every corner's radius. `0` squares them |
| `--ss-font` | None | The typeface of the editor's text, in place of each part's system font stack |
| `--ss-font-mono` | None | The typeface of times, merge field names and shortcuts |
| `--ss-timeline-track` | None | The band behind each track's clips, in place of a tint of their colour |
| `--ss-timeline-track-radius` | None | The band's rounding |
| `--ss-timeline-track-gap` | None | Space between the bands. The tracks keep their height |
| `--ss-timeline-playhead` | None | The playhead, in place of `--ss-accent` |
| `--ss-clip-selected` | None | The ring around the selected clip on the timeline, in place of the clip's border colour |
| `--ss-selection` | `#0d99ff` | The outline and handles of the selected clip on the canvas |
| `--ss-selection-active` | `#40e0ff` | The outline and handles while the pointer is over the clip or dragging it |
| `--ss-selection-width` | `1px` | The outline's width |
| `--ss-selection-handle` | None | The handles' fill, in place of the outline's colour |
| `--ss-selection-handle-border` | None | A 1px border around the handles |
| `--ss-selection-handle-size` | `8px` | The corner handles' size. The side handles keep their proportions |
| `--ss-selection-handle-radius` | `1px` | The corner handles' rounding. Half their size makes them round |

The canvas draws the selection itself, so the `--ss-selection` variables take colours as hex, `rgb()`, `hsl()` or a name, and lengths in px. A value it can't read keeps its default.

## Plugins

A plugin bundles what you add to the editor, so one call installs it and one call removes it.

```typescript
import type { StudioPlugin } from "@shotstack/shotstack-studio";

const stills = (src: string): StudioPlugin<{ add(): void }> => ({
  name: "acme-stills",
  setup({ edit, on, registerButton }) {
    const add = () => {
      edit.addTrack(0, { clips: [{ asset: { type: "image", src }, start: edit.playbackTime, length: 5 }] });
    };
    registerButton({ id: "add", icon: `<svg viewBox="0 0 16 16">...</svg>`, tooltip: "Add still", onClick: add });
    on("clip:added", ({ trackIndex }) => console.log("Clip added to track", trackIndex));
    return { add };
  }
});

const { add } = edit.use(stills("https://example.com/still.jpg"));

edit.removePlugin("acme-stills");
```

`use()` returns what `setup` returns. You can install a plugin before or after creating the `UIController`.

The `edit` that `setup` receives has the public `Edit` calls, with six left out. `load()`, `loadEdit()` and `dispose()` belong to the host. `use()` and `removePlugin()` manage plugins. A generator from `registerAssetGenerator()` would outlive the plugin, so a plugin registers one with [`unstable_registerGenerator`](#generating-assets). Listen with `on`, not `edit.events`, for the same reason.

That list keeps a plugin's changes to ones its removal can undo. It isn't a sandbox: a plugin runs in your page with everything your own code can reach, so install only plugins you trust.

Removing a plugin, or disposing the edit, takes away its buttons, its listeners and whatever it draws. It also aborts the `signal` that `setup` receives. Pass `signal` to `fetch` or `addEventListener` to stop your own work at the same time. `on` returns a function that stops it sooner, as does every other call that listens except `unstable_onTransaction`.

- Names are unique per edit. `use()` throws if the name is already installed.
- If `setup` throws, or returns a promise that rejects, everything it registered is undone and you get the error.
- An error in a listener, an `onClick` or a drawing is logged with the plugin's name, and the editor keeps running. A drawing that throws stops.
- Button ids belong to their plugin, so two plugins can use the same one.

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

| Action | Payload | Keys |
| --- | --- | --- |
| `playback.toggle`, `playback.play`, `playback.pause`, `playback.stop` | | Space, L, K, J |
| `playhead.step` | seconds | ArrowLeft and ArrowRight with no clip selected, further with Shift; Comma and Period by a frame |
| `playhead.goTo` | `"start"`, `"end"`, `"clipStart"` or `"clipEnd"` | Home and End, the selected clip's with Shift |
| `clip.move` | `{ clipId, x, y }` in pixels | |
| `clip.set` | `{ clipId, path, value }`, as `path: "opacity"` | |
| `clip.template` | `{ clipId, path, template }`, as `path: "asset.text"` with `template: "Hi {{ NAME }}"` | |
| `clip.timing` | `{ clipId, start?, length? }`, start a number of seconds or `"auto"`, length a number, `"auto"` or `"end"` | |
| `clip.nudge` | `{ x, y }` in pixels | the arrows on a selected clip, 10 px with Shift |
| `clip.delete` | `{ clipId }` | |
| `selection.delete` | | Delete or Backspace |
| `clip.copy` | | Mod+C |
| `clip.paste` | `{ signal? }`, an `AbortSignal` | Mod+V |
| `merge.set` | `{ find, replace }` | |
| `merge.remove` | `{ find }` | |
| `merge.bind` | `{ clipId, path, find, replace? }` | |
| `merge.unbind` | `{ clipId, path }` | |
| `font.prune` | | |
| `keyframe.add` | `{ clipId, path, time, value? }` | |
| `keyframe.move` | `{ clipId, path, time, to }` | |
| `keyframe.remove` | `{ clipId, path, time }` | |
| `keyframe.ease` | `{ clipId, path, time, easing? }` | |
| `edit.undo`, `edit.redo` | | Mod+Z, Mod+Shift+Z |
| `selection.set` | `{ clipIds }` | |
| `clip.open` | `{ clipId }` | double tap |
| `clip.focus`, `clip.blur` | `{ clipId }` to focus | |
| `canvas.click` | `{ clipId }`, null for the background | |
| `panel.open`, `panel.close` | `{ id }` to open, a plugin panel's or `"properties"` | |
| `canvasTool.use` | `{ id }`, null for the select tool | |
| `toolbar.mode` | `{ mode }`: `"asset"`, `"clip"`, `"generate"` or a plugin mode's id | |
| `properties.tool` | `{ tool, selection? }`: its id in `properties.tools`, as `clip-toolbars:style` or `generation:prompt` | |
| `clip.add` | `{ clip, trackIndex?, start? }`, start in seconds | |
| `clip.place` | `{ clipId, start, trackIndex? }`, start in seconds | |
| `clip.split` | `{ clipId, time? }`, the playhead by default | |
| `clip.trim` | `{ clipId, edge, time? }`, edge `"start"` or `"end"`, the playhead by default | |
| `clip.stepFrame`, `clip.stepTrack` | `{ clipId, direction }`, -1 for earlier or the track above | |
| `clip.duplicate` | `{ clipId }` | |
| `timeline.zoom` | `"in"`, `"out"`, `"fit"`, or pixels per second from 10 to 200 | |
| `timeline.tracks` | | |
| `timeline.pickMask` | `{ clipId }`, null to end a pick | |
| `clip.menu` | `{ clipId, x, y }`, where to open it in client pixels | |
| `timeline.snap` | `{ on }` | |
| `canvas.zoom` | `"in"`, `"out"` or `"fit"` | |

`clip.paste` reads the clipboard and pastes at the playhead. Run it from a click or a key, as a browser asks for either. One runs at a time, and one still reading as its `signal` aborts, or the edit is disposed, does nothing. `timeline.zoom` zooms the timeline loaded last, and refuses while none is, or while a plugin fills its `timeline` area. `"fit"` shows the whole edit from its start. `timeline.tracks` lends the tracks of a folded timeline more height, or takes it back, and refuses while `folded` in the [editor state](#editor-state) is false. `clip.nudge` moves the selected clip with `clip.move`, which refuses a keyframed position. `selection.delete` deletes the selected clip with `clip.delete`, which refuses the timeline's last clip. The delete buttons in the toolbars, the clip menu and the properties panel send `clip.delete` too, and show its reason when it refuses. The canvas handles and the X and Y fields ask `clip.move` with `x` and `y` of 0 before they move a clip, so a wrapper that refuses it locks the clip everywhere.

`timeline.pickMask` has the user choose what an image or video masks. The timeline loaded last highlights the clips it can mask, and a click or tap on one attaches it there as a matte, as one undo step. The clip needn't be selected. The pick ends on a click or tap anywhere but the `timeline.transport` and `timeline.bottom` [areas](#areas), so an action bar there can offer its own Cancel with a null `clipId`. It also ends on Escape, on a selection, on any edit and when another pick starts, and as our action bar leaves, another timeline loads, a plugin's timeline takes over or the timeline is disposed.

Start a pick from a click, as one started on `pointerdown` ends when that press lifts. One started in a handler for a selection or an edit, such as `clip:selected`, `edit:changed` or a listener that sees `selection` change in the [editor state](#editor-state), ends with that same event. Start it there in a `setTimeout`. A press on the canvas selects before it lifts, so a pick started that way still ends with the lift.

`clip.menu` opens the menu for a clip, and our `clip-menu` plugin adds it. The timeline runs it for a right click on a clip and for the clip's menu button, which shows only while the action exists. To draw your own menu, put a plugin in place of `clip-menu` with `unstable_replace`, add `clip.menu` in it, and close the menu when it goes. An action has one owner, so a second `clip.menu` throws: in `edit.use` when your plugin adds it beside ours, and in `new Timeline()` when yours was there first. Ours closes when asked again for the same clip. It stays open if its clip is deleted, and its buttons then change nothing.

`merge.set` adds a merge field or changes its value, and refuses a value that a property using the field can't take. `merge.remove` takes a field out of the edit's `merge`, and the clips that used it keep the value they showed. `merge.bind` puts a field's placeholder on a clip's property, and refuses `alias` and a field whose value the property can't take. Given `replace`, it adds the field with that value in the same step, and refuses a field the edit has. `merge.unbind` puts back the value the property shows, and drops the field once no clip uses it. Each is one undo step.

`unstable_mergeFields.forProperty(clipId, path)` names the field a property holds, or the first field where a text holds several. It is null where `getEdit()` writes no placeholder, as for a property dragged off its field. `unstable_mergeFields.resolve(text)` puts each field's value in place of its placeholder, and leaves a placeholder no field answers as written.

Our fields with a property path ask `clip.set` with no `value`, so a wrapper that refuses a path locks those fields, with its reason as their title. They ask again as the selection or the edit changes. `clip.set` refuses a property a merge field holds, so a bound field stays locked until `merge.unbind` takes its field off.

`clip.template` writes text with its placeholders: the canvas shows the fields' values, and the edit keeps the text as given. It refuses text the property can't take, a property that holds a number, which `clip.set`, `clip.timing` or `merge.bind` sets, and `alias`, which `clip.set` sets. `clip.timing` sets a clip's start, its length or both. It refuses a number below 0, any other word, and a start or length a merge field holds. Each is one undo step. Both ask `clip.set` first, so a wrapper that refuses a path keeps their changes out too. For text it sees `{ clipId, path, template }`.

`clip.place`, `clip.split`, `clip.trim`, `clip.stepFrame` and `clip.stepTrack` change a clip and its matte as one undo step. `clip.place` keeps the clip's track unless given one, and refuses a place another clip holds. `clip.trim` takes an edge to a time inside the clip. `clip.stepFrame` moves a clip a frame, and the clips that follow it with an `"auto"` start go with it. `clip.duplicate` copies a clip to straight after its end, without its matte.

`clip.focus` highlights a clip on the timeline without selecting it, and on the canvas too while a clip is selected. `clip.blur` ends the highlight, as do a load, the clip's deletion and the removal of the plugin whose `run` focused it last. A key bound to `clip.focus` leaves its highlight behind.

`canvas.click` does what a click on the canvas does: it selects the clip, or clears the selection for null, then [`unstable_onCanvas`](#reading-the-canvas) hears it, and a second on the same clip within half a second is a double tap. Send it from an overlay that takes presses from the clips under it, as our handles do, and stop the press's propagation there: if the handles hear it too, one press is a double tap. The canvas's own presses don't run it, so a wrapper changes only the clicks an overlay sends.

`canvas.zoom` does what our zoom buttons do: it zooms by a factor of 1.2 about the stage's centre, or fits the frame to the stage. It refuses until the canvas loads. The wheel, a pinch and the canvas's own refits don't run it, so a wrapper changes only our buttons and whatever else sends it.

The timeline's action bar and clip menu send these actions for each of their buttons, so a plugin that wraps one dims the button with its reason. In the bar, Undo, Redo, Paste, Play and Tracks don't dim for a plugin: they give its reason when pressed.

`toolbar.mode` and `properties.tool` set the user's picks in the editor state, and our UI shows them. A pick the selected clip can't show waits for a clip that can. With `selection: true`, `properties.tool` holds the tool until a clip is selected, the same one included, or the selection clears. Our mode tabs, the backtick and the properties panel's tools send them, as do a double tap and selecting a clip still to generate, so a wrapper can steer or refuse each.

### Editor state

`unstable_state` gives a plugin the selection, the playhead, the canvas and timeline zoom, the user's picks of mode and tool and the selected clip's mode and tool, the clip in focus, the canvas tool in use, which panel is open, the canvas's layout tier and orientation, and where the timeline's action bar sits. None of it enters the edit or its history.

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
- `selection` holds clip ids, the clip selected last at the end. The `selection.set` action selects several: the canvas and timeline show each, and the toolbars show the last.
- `focusedClip` is the id of the clip `clip.focus` highlights. It is null after `clip.blur`, a load or the clip's deletion.
- `picked` holds the user's picks, `{ mode, tool }`, which `toolbar.mode` and `properties.tool` set. They outlast a clip that can't show them. `heldTool` is a tool picked with `selection: true`, dropped when a clip is selected, the same one included, or the selection clears.
- `mode` is the selected clip's mode, on every tier, whether or not a bar shows it, and `tool` its tool in the docked properties panel: each pick while the clip has it, otherwise its first mode and its default tool, with `heldTool` shown over the picked tool. Both are null with no clip selected or without our UI. `mode` is also null while a plugin replaces `clip-toolbars`, unless it says which it shows with `unstable_areas.showing`, `tool` wherever no properties panel docks, as on desktop by default, and both under `UIController.minimal`, which has neither.
- `orientation` is the screen's, `"portrait"` or `"landscape"`, from the canvas, and `"landscape"` without one. While a field has focus it changes only with the width, so a keyboard that shrinks the viewport doesn't turn it. A host that draws its own panels can place them by it and `tier`.
- `actionBar` is where the timeline shows its touch action bar: `"toolbar"`, in the transport's row, `"bottom"`, in a row under the tracks, or `"hidden"`. `folded` is true while the timeline is too short for its header row and hides it, and `tracksOpen` while it lends its tracks height through `timeline.tracks`. They are `"hidden"` and `false` while no timeline is loaded, while a plugin fills the `timeline` area, and while there is no action bar.
- `maskPick` is the id of the clip whose mask target the user is choosing, from `timeline.pickMask` until the pick ends, and null otherwise. Our action bar shows a prompt and Cancel meanwhile, whoever started the pick.
- `snapping` is true until `timeline.snap` turns it off. It is the timeline's only: with it off, a clip moved or trimmed there lands where the pointer leaves it, clear of the clips beside it, while the canvas keeps its own guides. It outlasts a load. We show no button for it.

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
- Our opacity keyframe button sends `keyframe.add` and `keyframe.remove`, and shows their reason when they refuse.
- `get()` returns null for an animation Studio can show but not edit, such as tweens with gaps between them or a merge field inside them.
- One keyframe is a static value, so the first keyframe on a property waits outside the edit until a second one joins it. Changing the selection or loading an edit forgets it.

`UIController.create()` also installs `keyframeMarkers()`, which marks the selected clip's opacity keyframes on its timeline block. Clicking a marker seeks to its keyframe. Dragging it, or pressing Left or Right while it has focus, moves the keyframe to another frame with `keyframe.move`. A keyframe waiting for a second gets its marker once the second joins it.

### Areas

`unstable_areas` adds a plugin's buttons and views to the editor's areas, and removes, moves or replaces what is there. Each call returns a function that takes back that change alone, and removing the plugin undoes them all.

```typescript
const tidy: StudioPlugin = {
  name: "acme-tidy",
  setup({ unstable_areas: areas }) {
    const button = { id: "tidy", label: "Tidy", icon: "<svg>…</svg>", onClick: ({ selectedClip }) => console.log(selectedClip) };
    areas.add("canvas.assets", { ...button, tiers: ["desktop"] });
    areas.add("timeline.actions", { ...button, tiers: ["compact", "touch-wide"] }, "split");
    areas.remove("timeline.actions", "trim-start");
  }
};
```

| Area | Where | Our items, in order |
| --- | --- | --- |
| `canvas.buttons` | The canvas's left toolbar, or its strip's More on a touch screen | The buttons from `UIController.registerButton`, in the order they were registered |
| `canvas.assets` | After `canvas.buttons` | None |
| `timeline.actions` | The timeline's touch action bar | `undo`, `redo`, `play`, `time`, `paste`, `split`, `trim-start`, `trim-end`, `delete`, `more`, `tracks`, `cancel` |
| `timeline.menu` | The menu a right click on a clip opens | `split`, `delete` |
| `toolbar.<type>`, as `toolbar.text` | The toolbar a selected clip of that asset type shows | Ours, named by its type, as `text`; `generation:text-to-image` and `generation:text-to-speech` in theirs |
| `toolbar.clip` | The toolbar clip mode shows | `clip` |
| `canvas` | The canvas's container, over the stage | `canvas-settings:settings`, the canvas toolbar; `canvas-zoom:zoom`, on desktop; `asset-buttons:assets`, the left toolbar; `clip-toolbars:bars`, the selected clip's toolbars; `properties-panel:panel`, the properties panel; `panel-dock:dock`, plugins' panels |
| `canvas.strip` | The canvas strip on a touch screen, after its settings and sections | `canvas-zoom:zoom` |
| `timeline` | The timeline's container | `timeline` |
| `timeline.header` | Rows above the timeline's ruler | `transport:bar`, the play controls, the time and the zoom |
| `timeline.transport` | The element that a view in `timeline.header` marks for it. Ours is left of the play controls | `action-bar:bar`, while `actionBar` in the [editor state](#editor-state) is `"toolbar"` |
| `timeline.bottom` | Rows fixed below the tracks | `action-bar:bar`, while it is `"bottom"` |
| `timeline.footer` | Rows below the timeline's last track, which scroll with the tracks. A press in one never reaches the timeline | None |
| `properties.tools` | The properties panel's tools, where the layout docks one | `generation:prompt` while the selected clip can be generated, `clip-toolbars:edit`, `clip-toolbars:style`, `clip-toolbars:volume`, `clip-toolbars:fade`, `clip-toolbars:duck`, `clip-toolbars:fit`, `clip-toolbars:animate`, `clip-toolbars:source`, `clip-toolbars:position`, `clip-toolbars:timing`, each for the clips it applies to |
| `modes` | The mode switch on the selected clip's toolbar | `asset`, `clip`, and `generate` while a plugin has a view for it, as `generation` does while the clip can be generated |
| `sections` | Buttons in the selected clip's toolbar, each opening its menu | None |
| `canvas.settings` | Buttons in the canvas toolbar after its settings, each opening its menu | None |
| `properties.settings` | The docked pane while nothing is selected | `canvas-settings:settings`, the edit's size, background and frame rate |
| `fields` | Our fields, found by property path | None |
| `completions` | Suggestions while typing a rich-text clip's text | None |

- `add` and `move` put an item last, or before the item named by their last argument. A plugin's ids get its name in front, as `acme-tidy:tidy`.
- `tiers` keeps an item to the layout tiers it names, so a replacement kept to one tier leaves ours on the others. `unstable_state` reports the tier, and the canvas and timeline carry it as `data-ss-tier` for plugin CSS.
- Changes apply in the order they were made, so a change naming another plugin's item works only once that item is there. What a plugin changes while its `setup` runs takes the plugin's rank instead: the place of its first change ever, kept when it leaves, so it returns to the same place among the others. The rank belongs to the plugin's name, so a plugin that replaces another by that name takes its place. An item added later sorts by that rank too, so one added `before` an item of a plugin that ranks later goes last, while a later `remove`, `move` or `replace` applies over what is there, except a `remove` of an item the plugin itself brought, which sorts with that item. Adding an item again drops the changes its plugin made to the last one with that id. Our plugins rank before every other, so a kit installed before `UIController.create()` or `new Timeline()` can still change their items.
- `items(area, { own, type })` reads an area as it shows on the current tier: `own` first, then every plugin's changes, kept to the items that apply to `type`. It returns frozen copies whose calls reach the view that was passed to `add` or `replace`: `===` never matches what was passed, but matches the same item from an earlier read. `on(listener)` is called with the name of an area a plugin changes, as `properties.tools`, or `"layout"` after a layout changes. `items(area, { every: true })` returns what plugins bring to the area and none of ours, on any tier and for any clip, which tells a view that left from one that doesn't apply now. `items("panels")` reads plugins' panels, which only `unstable_registerPanel` adds.
- A view has one mount. Mounting a copy from `items` puts the view there, and disposes it first where it was mounted before. What `mount` added to the container is taken out after `dispose`, while a view takes out itself whatever it adds after `mount` returns. It goes with the plugin that mounted it, and mounts nowhere once the plugin that brought it has gone. `show`, `hide`, `setSections` and `dispose` from any other copy do nothing.
- Replacing one of ours is silent. When two plugins replace the same item, the one made later shows, unless it was made while a returning plugin set up. That takes the plugin's old place, so it can sit beneath a replacement made in between. The console names the plugin whose replacement shows, then the one it hides.
- A plugin's `registerButton` adds to `canvas.assets`. `UIController.registerButton` adds to `canvas.buttons`, and `ui.on("button:<id>")` hears the clicks.
- A view in a `toolbar.` area mounts on the canvas the first time it shows, and is disposed when it leaves the area. Where the layout docks a properties panel, as on the `compact` and `touch-wide` tiers by default, the panel shows the clip's tools in place of every toolbar, so change those in `properties.tools`.
- A view in `canvas` mounts in the canvas's container the first time it shows, and places itself from the [frame](#reading-the-canvas). It is disposed when it leaves the area, or when the UI is mounted somewhere else, where it mounts again. One off its tiers, or one of ours that a plugin removes, waits outside the container: its `hide` runs as it goes, and `show(-1, -1)` as it comes back. Ours belong to the plugins `asset-buttons`, `canvas-settings`, `canvas-zoom`, `clip-toolbars`, `properties-panel` and `panel-dock`, so a kit can replace each whole. A kit that replaces `clip-toolbars` draws the `toolbar.` areas, `modes`, `sections` and `fields` itself, and takes our tools but `generation:prompt` out of `properties.tools`. One that only wants our toolbars gone calls `areas.remove("canvas", "clip-toolbars:bars")`: a clip's tools then show in the properties panel where the layout docks one, and nowhere else. A plugin that draws the modes or the tools itself names the one it shows with `showing("modes", id)` or `showing("properties.tools", id)`, which the [editor state](#editor-state) reports as `mode` or `tool`. One that draws the properties panel says `showing("panels", "properties")` while it is open. The plugin that said it last clears it, with null or as it goes.
- A view in `canvas.strip` mounts in the canvas strip, and mounts again when the strip moves between the bottom and the right edge. When the strip runs out of room it folds whole into More, the last view first, and stays there while More is open. There, a view that mounts a single element names its group by that element's `aria-label`. A view with buttons marked `data-ss-fold` stays in the strip and folds last: only the marked buttons go, each listed in More by its `aria-label`, and choosing one there clicks it. The strip sets their `hidden`. One without an `aria-label` counts as unmarked. A button keeps its mark for as long as it is drawn, and its label can change. A view is disposed when it leaves the area, and while a plugin removes or replaces `canvas-settings:settings` in `canvas`, which takes the strip and its room away until that plugin is removed.
- A view that replaces ours in `timeline` mounts in the timeline's container, and is disposed when it leaves the area. Ours does no work while replaced. A replacement reads the edit as in [Reading the timeline](#reading-the-timeline) and changes it through the [actions](#actions-keys-and-gestures), so its edits undo like ours.
- The views in `timeline.header`, `timeline.transport`, `timeline.bottom` and `timeline.footer` go by the tier the timeline has in its own container, which can differ from the canvas's. Each mounts in an element of its own, keeps it while others come and go, and is disposed when it leaves the area. A folded timeline hides its whole header.
- `transport:bar` belongs to our plugin [`transport`](#our-pieces). A kit that replaces it marks one element of its header with `data-ss-area="timeline.transport"`, in place by the time its `mount` returns. Without that element, or with no header at all, the action bar shows under the tracks.
- `action-bar:bar` and the clip menu belong to our plugins `action-bar` and `clip-menu`, which `new Timeline()` installs too. While `action-bar` is removed, or a plugin has its item out of the area it would show in, `actionBar` is `"hidden"` and the timeline never folds. A plugin that stands in for it, or replaces its item, keeps its place: it draws from `actionBar`, `folded`, `tracksOpen` and `maskPick`, works Tracks with `timeline.tracks`, and starts and cancels a mask pick with `timeline.pickMask`. With no plugin adding `clip.menu`, a clip has no menu button and a right click on it opens the browser's menu.
- With several timelines on one edit, the one loaded last shows the timeline areas, and the one before has them back once it is disposed.
- With several UIs on one edit, as when a page makes its next one before it disposes the last, the one made last shows the `canvas` area once it mounts, and the one before has it back once that is disposed.
- A tool in `properties.tools` applies to every clip, or to those whose asset type its `types` lists, less any its `except` lists. `docked: true` keeps it to where the layout docks a properties panel, and `false` to where none docks. Where one docks it joins the panel's row, and picking it shows its view in place of our controls. Where none docks, as on desktop by default, an added tool's view shows on the canvas while a clip it applies to is selected. Ours are sections of our toolbars there, so `items` holds none of them, and removing or replacing one changes the panel only.
- A mode in `modes` applies to the clips its `types` lists, or to every clip. It adds a button to the switch on our toolbars, and while picked its view shows in place of our toolbar, under the switch. Where the layout docks a properties panel, a plugin's mode leads the panel's tools. A clip without the picked mode shows the first one, and the next clip with it shows it again.
- A section in `sections` applies to the clips its `types` lists, or to every clip. Where no properties panel docks it is a button at the end of our toolbar whose menu holds its view. Where one docks it follows our tools in the panel. A toolbar of your own shows them once it has `setSections(sections)`, which returns a menu element for each. Such a toolbar carries its own mode switch.
- A section in `canvas.settings` stays in the canvas toolbar on every tier, folding into More when the strip runs out of room. Its view's `show` runs as its menu opens, with the selected clip or `-1`s, and `hide` as it closes.
- A view in `properties.settings` mounts at the top of the properties panel, hidden, once the layout docks the panel, a closed sheet included. Its `show` runs with `-1`s while a docked pane shows with nothing selected, and `hide` when a clip is selected or the pane closes. A sheet, such as a phone's, closes with nothing selected, so a view in one stays hidden. It is disposed when it leaves the area.
- A decoration in `fields` applies to the fields whose property paths its `paths` lists, as `opacity` or `asset.font.color`, or to every field. `decorate` makes a view for each field, mounted after its label and shown for the selected clip. It is disposed when the decoration or the field goes. A toolbar of your own takes part with a `data-path` on each label and the control as the element after it: decorations show there, and the field locks while `clip.set` refuses its path.
- A source in `completions` is tried on the text before the caret as it changes. The first whose `trigger` matches and whose `suggest` returns suggestions shows them, given the trigger's first group. Picking one, by click or with the arrows and Enter or Tab, puts its `text` in place of what the trigger matched.

### Panels

`unstable_registerPanel` adds a panel, and a button in `canvas.assets` that opens and closes it. The panel shows in the properties panel's place: docked beside the stage on desktops and tablets, and a sheet on a phone. One panel shows at a time.

```typescript
const gallery: StudioPlugin = {
  name: "acme-gallery",
  setup({ edit, unstable_registerPanel: registerPanel }) {
    registerPanel({
      id: "gallery",
      title: "Gallery",
      icon: "<svg>…</svg>",
      mount(container) {
        const add = document.createElement("button");
        add.textContent = "Add photo";
        add.onclick = () => edit.addClip(0, { asset: { type: "image", src: "https://example.com/photo.jpg" }, start: 0, length: 3 });
        container.append(add);
      },
      dispose() {}
    });
  }
};
```

- A panel mounts the first time it opens and stays mounted while closed. Removing the plugin closes the panel and disposes it.
- `panel.open` with the panel's id, as `{ id: "acme-gallery:gallery" }`, and `panel.close` open and close it from a key or a plugin's own control. `unstable_state` names the open panel.
- `panel.open` with `"properties"` opens the properties panel, in place of a plugin's panel that is open, and refuses where the layout docks none or the editor has none. A sheet opens only while a clip is selected. `panel.close` closes it, and a docked pane opens again at once. Our panel runs both as it opens and closes, so a wrapper can refuse them, though a panel left with nothing to show closes all the same.
- The properties panel and the dock are our plugins `properties-panel` and `panel-dock`. A kit that replaces `properties-panel` draws the selected clip's tools itself: `items("properties.tools", { type })` holds ours wherever the layout docks a panel, each with the `mount`, `show` and `hide` that draw it. Mount each in an element of your own: it lays out there as it does in our panel, in the toolbars' colours and with no Delete, and `hide` hides it. Straight in the `canvas` container it floats as our toolbars do, and `hide` leaves it showing.
- A docked pane claims its room as [`unstable_claimRoom`](#layout) does, on desktop too, so the root carries `data-ss-claimed` while one shows. That holds the room in the root's flow, so a root sized by its canvas keeps its size as the stage refits.

### Layout

`unstable_setLayout` places the editor's parts on each tier: `desktop`, `touch-wide` for tablets and `compact` for phones. A part the layout leaves out keeps its place, and where two plugins place the same part, the one added later wins. Removing the plugin gives its parts back.

```typescript
const layout: StudioPlugin = {
  name: "acme-layout",
  setup({ unstable_setLayout: setLayout }) {
    setLayout({
      desktop: { toolbars: "bottom", panels: "left" },
      "touch-wide": { properties: "left" }
    });
  }
};
```

| Part | Tiers | Places | Ours |
| --- | --- | --- | --- |
| `toolbars` | `desktop` | `top`, `bottom` | `top` |
| `properties` | all | `left`, `right`, `bottom`; on desktop `left`, `right` or `null` | `null` on desktop, `right` on a tablet, `bottom` on a phone |
| `panels` | all | `left`, `right`, `bottom` | `right`, `bottom` on a phone |

- On desktop the selected clip's toolbars float over the stage, unless the layout docks a properties panel, which holds them as it does on a touch screen.
- A panel docked to a side narrows the stage from that side. On a tablet the properties panel stays open there; at the bottom it opens as a sheet.
- A phone's panels are sheets: along the bottom while the phone is upright, and along a side while it is turned, the side the layout names or the right.
- The canvas and the timeline stay where the host mounts them.
- `trackHeights` and `tracksAlign` lay out our timeline's rows, on the tier the timeline has in its own container: `desktop: { trackHeights: { audio: 72 }, tracksAlign: "center" }`.
- `trackHeights` gives a row's height in pixels by the asset type of its first clip, and `default` stands for the types we have no height for. Where two plugins size different types, both apply. A height stays between 20 and 200 pixels, or 52 and 200 on a touch screen. A row the user resized keeps its height until a double-click on its edge.
- `tracksAlign: "center"` centres the rows, with the [`timeline.footer`](#areas) views under them, while they are shorter than the timeline. A clip dragged above or below them makes a track there, as at the timeline's edges.
- `unstable_getLayout()` gives the parts' places on the current tier, as `{ toolbars, properties, panels }`, with `properties` null where no properties panel docks, as on desktop by default. Before the canvas loads it gives desktop's.
- `unstable_claimRoom(side, px)` keeps the stage `px` clear of the canvas container's `left`, `right` or `bottom` edge, for a pane of the plugin's own in `canvas`. Fitting, hit testing and gestures keep clear of the room, and our toolbars centre on the stage that is left. The call it returns gives the room back, as removing the plugin does.
- Claims on one side add up. Our docked panes and the canvas strip keep the container's edge, so a claim's room begins at the stage's edge, where `unstable_getFrame()` puts it. Two plugins claiming one side agree between them which sits nearer the stage.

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
  setup({ edit, registerButton, unstable_registerCanvasTool: registerCanvasTool, unstable_actions: actions }) {
    registerCanvasTool({
      id: "stamp",
      up(point) {
        const { width, height } = edit.getOutputSize();
        // Offsets run from the centre, as fractions of the output, with y up
        const offset = { x: point.x / width - 0.5, y: 0.5 - point.y / height };
        edit.addTrack(0, { clips: [{ asset: { type: "image", src }, start: edit.playbackTime, length: 3, offset }] });
      }
    });
    registerButton({
      id: "stamp",
      icon: `<svg viewBox="0 0 16 16">...</svg>`,
      tooltip: "Stamp",
      onClick: () => actions.run("canvasTool.use", { id: "acme-stamp:stamp" })
    });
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

### Clip rows

`unstable_registerClipRow` adds a row under each clip that shows it. This one marks the selected clip's opacity keyframes.

```typescript
const opacityKeys: StudioPlugin = {
  name: "acme-opacity-keys",
  setup({ unstable_registerClipRow: registerClipRow, unstable_state: state }) {
    registerClipRow({
      height: 16,
      shows: clip => state.get().selection.includes(clip.id ?? ""),
      render(clip, row) {
        const tweens = Array.isArray(clip.opacity) ? clip.opacity : [];
        row.replaceChildren(
          ...tweens.map(tween => {
            const key = document.createElement("div");
            key.style.cssText = `position: absolute; top: 4px; width: 8px; height: 8px; margin-left: -4px; rotate: 45deg; background: #fff; left: ${((tween.start ?? 0) / clip.length) * 100}%`;
            return key;
          })
        );
      }
    });
  }
};
```

- `shows` and `render` run each time the clip changes, a change of selection included. Without `shows`, every clip has the row.
- The track grows to fit the tallest stack of rows on any of its clips. The row added first sits nearest the clip.
- The row spans the clip's length, so `left` as a percentage places along it at any zoom.
- A press or a tap in a row never selects or drags the clip. To drag something in a row on a touch screen, give it `touch-action: none`.
- A row that throws takes no room.

### Dragging clips in

`unstable_dragClip` drags a clip in from your own UI, such as a panel's photos.

```typescript
const gallery: StudioPlugin = {
  name: "acme-gallery",
  setup({ unstable_registerPanel: registerPanel, unstable_dragClip: dragClip }) {
    registerPanel({
      id: "gallery",
      title: "Gallery",
      icon: "<svg>…</svg>",
      mount(container) {
        const photo = document.createElement("img");
        photo.src = "https://example.com/photo.jpg";
        photo.style.touchAction = "none";
        photo.addEventListener("pointerdown", event => dragClip(event, { asset: { type: "image", src: photo.src }, start: 0, length: 3 }));
        container.append(photo);
      },
      dispose() {}
    });
  }
};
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
- `unstable_getClipFrames()` gives the same for each clip showing at the playhead, with its `clipId`, the top track first.
- `unstable_guides.show(kind, axis, position, bounds?)` draws an alignment guide in the edit's pixels, and `unstable_guides.clear()` takes every guide away. An `"x"` guide runs down the frame at `position`, and a `"y"` guide across it. A `"canvas"` guide is solid from edge to edge, and a `"clip"` guide is dashed from `bounds.start` to `bounds.end`. Captures leave guides out.
- `unstable_whenSettled()` resolves once every asset has loaded and every clip whose size changed has redrawn. `unstable_getCanvasElement()` gives the `<canvas>` the editor draws in.
- `unstable_getFrame()` gives two boxes in the canvas container's own pixels, as `{ left, top, right, bottom }`: `frame`, the output on screen, and `stage`, the container less the room [claimed](#layout) beside it. It is null until the canvas loads. `unstable_onFrame(listener)` runs `listener` when either moves, on a zoom, a pan, a resize or a claim.
- `unstable_onCanvas(event, listener)` runs `listener` with `{ clipId }` as a press lands on the canvas, once the selection has changed. `"clip:click"` hears each press on a clip, and `"background:click"` a press beside them, with a null `clipId`. A touch on a resize handle is a click. A mouse press there is not, nor is any press on a rotate handle, and a [canvas tool](#canvas-tools) in use takes every press.
- `"clip:doubleclick"` follows the second of two clicks on one clip within half a second, the first of which may have selected it. Two such taps on the timeline fire it where a finger is the main pointer, and so does each run of `clip.open`, which leaves the selection as it is. A plugin that binds `doubleTap` to another action silences the first two.
- `unstable_onPinch(listener)` runs `listener` as a second finger lands on the canvas. Return a target, `{ move, end, cancel }`, to take the pinch, or nothing to let it zoom and pan the canvas. `move(landed, now)` gets the point each finger landed on and the point it is at. `cancel` runs in place of `end`, and should put back what the pinch changed: the browser took a finger, the canvas went, or your plugin was removed, after which the canvas holds still until the next pinch. The listener added last is asked first, and once one takes the pinch no other is asked. Our handles listen from when `UIController.create()` installs them, so a plugin installed later is asked before they are, and they take a pinch whose first finger lands on the selected clip. Before any listener runs, the `<canvas>` fires `pointercancel` for the first finger, which puts back a drag of our handles; a drag of your own should end there too.

A host reaches these calls through a plugin of its own: `edit.use({ name: "acme-host", setup: context => context })` returns the context.

### Reading the timeline

`unstable_getTracks()` gives each track's clips, the top track first, with `start` and `length` in seconds where the edit says `"auto"` or `"end"`. `unstable_getClipStatus(clipId)` says what our timeline shows on a clip besides its asset, and `unstable_onClipStatus` runs when any clip's status may have changed. A plugin that shows play, the time or the zoom itself reads them from `edit` and the [editor state](#editor-state), and sends `playback.toggle`, `playhead.step` and `timeline.zoom`.

```typescript
const outline: StudioPlugin = {
  name: "acme-outline",
  setup({ on, unstable_getTracks: getTracks, unstable_getClipStatus: getStatus, unstable_onClipStatus: onStatus }) {
    const list = document.body.appendChild(document.createElement("ol"));
    const draw = () =>
      list.replaceChildren(
        ...getTracks()
          .flat()
          .map(({ id, start, length }) => {
            const item = document.createElement("li");
            const status = getStatus(id);
            item.textContent = `${start}s for ${length}s${status?.generating ? ", generating" : ""}`;
            item.title = status?.error ?? "";
            return item;
          })
      );
    draw();
    on("edit:changed", draw);
    onStatus(draw);
  }
};
```

- `generating` is true while an asset generates for the clip.
- `preparing` runs from 0 to 1 while an html5 clip prepares to play smoothly.
- `error` says why the clip can't show, worded for people. A failed generation's message comes first.

Four more calls read one clip. Each gives a copy, or null for a clip that isn't in the edit.

- `unstable_getClipId(trackIndex, clipIndex)` gives the id of the clip in a place, for the calls that take one.
- `unstable_getResolvedClip(clipId)` gives the clip as it plays: `start` and `length` in seconds, and merge fields filled with their values. Read it to draw or measure.
- `unstable_getTemplateClip(clipId)` gives the clip as `getEdit()` writes it, with `"auto"`, `"end"` and placeholders such as `{{ NAME }}` in place. Read it to show text a user edits, or to copy a clip with `edit.addClip()`. `edit.getClipById(clipId)` can hold a merge field's value where this holds its placeholder.
- `unstable_getDuckLevels(clipId)` resolves to the volumes a clip that ducks dips to, as a map from the `alias://` reference of the clip it dips under. The levels come from the files' loudness, and the call waits for every file the edit's ducking needs, however long that takes. A plugin that can't wait sets its own limit. Ask once the edit has loaded: nothing is measured before that, so an earlier call gives null at once. A dip with no entry plays at the default level. A clip with no measured dip gives null, and so does removing the plugin meanwhile.

`unstable_timelineClipAt(x, y)` gives the clip whose block shows at a point, in client pixels, on any of the edit's timelines. It is null where a bar, a menu or an element of yours covers the block, unless that element has `pointer-events: none`, and while a plugin fills the `timeline` area. During a drag it gives the clip under the pointer, never the one dragged.

`unstable_setRulerFormat(format)` labels the timeline's ruler from `format(seconds, fps)`, such as ``(seconds, fps) => `${Math.round(seconds * fps)}f` `` for frames, until the plugin goes. The format set last wins. It runs once for each label when the zoom, the length, the frame rate or the format changes, up to 1,801 times for a ten-minute edit at full zoom, so keep it cheap. Labels are text, at least 75 pixels apart. A format that throws or returns anything but a string is logged once and dropped, and the ruler goes back to the format before it. The transport's time and the time shown during a drag stay in seconds.

### Fonts

`edit.addFont(src)` adds a font to the edit, and `unstable_fonts` reads what the editor knows of them.

- `metadata()` gives each font's family name and weight by its URL. It holds the fonts of every edit loaded so far, so read it by the URLs in `getEdit()`. A font added since the load isn't there.
- `supportsBold(clipId)` says whether a rich text clip's font has other weights to show. It is null for any other clip, and for one that names no font Studio can find.
- `on(listener)` runs once a rich text clip's font is first checked, and after each change that redraws a rich text clip.

The `font.prune` action takes the Google fonts no clip uses out of the edit, and leaves your own files in. Neither it nor `addFont` is an undo step.

### Generating assets

`unstable_registerGenerator` gives the edit its generator, as `registerAssetGenerator` does, with two more parts for the generate bar. `status` writes a note beside Generate, such as the selected clip's price, and `onSettings` runs when Options is picked, to open your own settings for the model's options.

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

- `status` hears the selected clip's prompt, model, options and length. Its `signal` aborts when they change, and the bar reads "Checking generation…" while a promise is pending.
- A status with `tone: "error"` disables Generate. With `onActivate`, its note becomes a button, such as one to buy credits.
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

Our generate bar, its segment in each toolbar's mode switch, the Prompt tool, and the toolbars of `text-to-image` and `text-to-speech` clips belong to our plugin [`generation`](#our-pieces). Without it, your own UI can start one with `edit.generateClip(clipId)`. On desktop those two clip types then open with no toolbar, as a `shape` does, and the backtick brings the clip toolbar with its mode switch and Delete.

### Using another plugin

A plugin can build on another one. `unstable_plugin(name)` returns what that plugin's `setup` returned, and throws if it isn't installed, so install it first.

```typescript
const stillKey: StudioPlugin = {
  name: "acme-still-key",
  setup({ unstable_plugin, unstable_actions: actions }) {
    const { add } = unstable_plugin<{ add(): void }>("acme-stills");
    actions.add("acme-still-key.add", { run: add });
    actions.bindKey("KeyS", "acme-still-key.add");
  }
};

edit.use(stills("https://example.com/still.jpg"));
edit.use(stillKey);
```

Removing `acme-stills` removes `acme-still-key` first.

### Kits

A kit is a plugin that installs others, so one call gives people the editor they're used to: its panels, tools, keys, layout and colours. `unstable_use` installs a plugin until the kit is removed, and shares one that's installed already.

```typescript
const designKit: StudioPlugin = {
  name: "acme-design",
  setup({ signal, unstable_use: use, unstable_areas: areas, unstable_setLayout: setLayout }) {
    use(stills("https://example.com/still.jpg"));
    areas.remove("properties.tools", "clip-toolbars:timing");
    setLayout({ desktop: { toolbars: "bottom", panels: "left" } });
    const { style } = document.documentElement;
    style.setProperty("--ss-accent", "#7c3aed");
    signal.addEventListener("abort", () => style.removeProperty("--ss-accent"));
  }
};

edit.use(designKit);
```

- Removing the kit removes the plugins it installed and undoes its area and layout changes. Its `signal` aborts too, for anything else it set, such as theme variables.
- Removing a plugin the kit installed removes the kit first.
- `unstable_replace(name, plugin)` holds one of [our plugins](#our-pieces) out, such as `keyframe-markers` or `generation`, and installs yours in its place. Yours needs a name of its own. Ours returns when the kit is removed, even one `UIController.create()` installs after the kit.
- A kit changes the editor `UIController.create()` builds. Leave the UIController out and only the canvas and the timeline render, so a kit shows its own parts in elements it places itself.

### Our pieces

Our own toolbars, panels and handles are plugins too. Each is exported as a function, named as the plugin is but in camel case: `transport()`, `canvasSettings()`.

| Plugin | Draws | Areas it shows |
| --- | --- | --- |
| `merge-fields` | The edit's merge fields in the canvas toolbar, labels on the fields that can hold one, an Advanced menu on video and image clips, and suggestions while typing `{{` | None |
| `keyframe-markers` | The selected clip's opacity keyframes, on its timeline block | None |
| `generation` | The generate bar, the Prompt tool, and the toolbars of `text-to-image` and `text-to-speech` clips | None |
| `selection-handles` | The selected clip's outline, and handles that move, resize and rotate it | None |
| `asset-buttons` | A bar of buttons left of the frame, on desktop | `canvas.buttons`, `canvas.assets` |
| `canvas-settings` | The edit's size, background and frame rate: in a bar right of the frame, in the strip on a touch screen, and in the docked pane while nothing is selected. `canvasSettings({ maxPixels: 2073600 })` refuses a typed size whose width times height is more than that | `canvas.settings`, `canvas.strip`, and in the strip's More, `canvas.buttons` and `canvas.assets` |
| `canvas-zoom` | Zoom buttons on a touch screen | None |
| `clip-toolbars` | The selected clip's toolbars, and all the properties panel's tools but Prompt | `toolbar.<type>`, `toolbar.clip`, `modes`, `sections`, `fields`, `completions`, and where no properties panel docks, what plugins add to `properties.tools` |
| `properties-panel` | The selected clip's tools in a panel, where the layout docks one | `properties.tools`, `modes`, `sections`, `properties.settings` |
| `panel-dock` | Plugins' [panels](#panels), one at a time | `panels` |
| `transport` | Play, the time and the timeline's zoom | `timeline.transport` |
| `action-bar` | The timeline's touch buttons | `timeline.actions` |
| `clip-menu` | The menu a right click on a clip opens | `timeline.menu` |

- `UIController.create()` installs those from `merge-fields` to `panel-dock`: `merge-fields` only with `{ mergeFields: true }`, and `selection-handles` unless `{ selectionHandles: false }`. `new Timeline()` installs the last three.
- `UIController.minimal(edit, canvas)`, made before the canvas loads, installs none, so you can `edit.use()` only the ones you want.
- `edit.removePlugin(name)` takes one out until the next `create()` or `new Timeline()`, and a [kit](#kits)'s `unstable_replace` holds it out until the kit goes. An area no other piece shows is empty meanwhile, unless your plugin reads it with `items` and draws it.

This puts a pane of sizes where the canvas settings were:

```typescript
const sizes: StudioPlugin = {
  name: "acme-sizes",
  setup({ edit, unstable_areas: areas, unstable_claimRoom: claimRoom, unstable_getFrame: getFrame, unstable_onFrame: onFrame }) {
    const pane = document.createElement("div");
    pane.style.cssText = "position: absolute; inset: 0 auto 0 0; width: 240px";
    const square = pane.appendChild(document.createElement("button"));
    square.textContent = "Square";
    square.onclick = () => edit.setOutputSize(1080, 1080);
    areas.add("canvas", { id: "pane", mount: container => container.append(pane), dispose: () => pane.remove() });
    // Our docked panes keep the container's edge, so the room claimed starts where the stage ends
    onFrame(() => {
      pane.style.left = `${getFrame()!.stage.right}px`;
    });
    claimRoom("right", 240);
  }
};

UIController.create(edit, canvas);
edit.removePlugin("canvas-settings");
edit.use(sizes);
```

## API Reference

For schema-level details and type definitions, see the [Shotstack API Reference](https://shotstack.io/docs/api/#tocs_edit).

## License

PolyForm Shield License 1.0.0
