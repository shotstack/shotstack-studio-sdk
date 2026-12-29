import pkg from "../package.json";

export { Edit } from "@core/edit-session";
export { Canvas } from "@canvas/shotstack-canvas";
export { Controls } from "@core/inputs/controls";
export { openStudio } from "@core/open-studio";
export { VideoExporter, ExportError } from "@core/export";
export type { ExportBlobOptions, ExportIssue, ExportIssueCode, ExportPhase } from "@core/export";
export { Timeline } from "@timeline/index";
export { WebGLUnsupportedError } from "@core/webgl-support";

export type { CanvasOptions } from "@canvas/shotstack-canvas";
export type { TimelineOptions } from "@timeline/index";
export type { AssetGenerationRequest, AssetGeneratorHandler, AssetGeneratorOptions, ClipGenerationState } from "@core/generation/asset-generator";
export type { GenerationStatus } from "@core/generation/generation-status";
export type { GenerationModelDefinition } from "@core/generation/model-catalogue";
export type { EditConfig } from "@core/schemas";
export type { Layout, LayoutStudio, OpenEditor, StudioOptions } from "@core/open-studio";
export type { PendingCaptures } from "@core/pending-captures";
export type { EditOptions, Transaction } from "@core/edit-session";
export type {
	ClipFrame,
	PluginActions,
	PluginCanvasOverlay,
	PluginCanvasTool,
	PluginClipDecoration,
	PluginClipRenderer,
	PluginEdit,
	PluginEditorState,
	PluginFonts,
	PluginGeneration,
	PluginGenerator,
	PluginKeyframes,
	PluginMergeFields,
	PluginTrackDecoration,
	PluginTrackHeader,
	PluginTrackRows,
	Rect,
	Studio,
	StudioPlugin,
	TrackHeight
} from "@core/plugins";
export type { FontInfo } from "@core/fonts/google-fonts";
export type { EditorState } from "@core/editor-state";
export type { Action, ActionButton, ActionWrapper, Gesture, KeyBinding } from "@core/actions";
export type { OfferedPanel, StudioPanel } from "@core/panels";
export type { ClipChange, ClipUpdate, TransactionChange, TransactionHooks } from "@core/transactions";
export type { CommandResult } from "@core/commands/types";

export const VERSION = pkg.version;
