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
export type { AssetGenerationRequest, AssetGeneratorHandler, ClipGenerationState } from "@core/generation/asset-generator";
export type { GenerationStatus } from "@core/generation/generation-status";
export type { GenerationModelCatalogueResponse, GenerationModelDefinition } from "@core/generation/model-catalogue";
export type { Clip, EditConfig, ResolvedClip } from "@core/schemas";
export type { EditEventMap } from "@core/events/edit-events";
export type { Cut } from "@core/editing/cuts";
export type { ClipDescription } from "@core/editing/describe";
export type { StudioFiles } from "@core/editing/files";
export type { Adjustment, Filter, TextStyle } from "@core/editing/look";
export type { MainTrack } from "@core/editing/main-track";
export type { Motion, SlowMotion, StudioMotion, WordMotion } from "@core/editing/motion";
export type { Layout, LayoutStudio, OpenEditor, OpenStudioOptions } from "@core/open-studio";
export type { PendingCaptures } from "@core/pending-captures";
export type { EditOptions, Transaction } from "@core/edit-session";
export type {
	ClipFrame,
	PluginCanvasOverlay,
	PluginCanvasTool,
	PluginClipDecoration,
	PluginClipRenderer,
	PluginGenerator,
	PluginTrackDecoration,
	PluginTrackHeader,
	PluginTrackRows,
	Rect,
	Studio,
	StudioActions,
	StudioEdit,
	StudioEditorState,
	StudioFonts,
	StudioGeneration,
	StudioKeyframes,
	StudioMergeFields,
	StudioPlugin,
	TrackHeight
} from "@core/plugins";
export type { FontInfo } from "@core/fonts/google-fonts";
export type { EditorState } from "@core/editor-state";
export type { ClipActionPayloads, ClipRules, Live } from "@core/editing/clip-changes";
export type { Action, ActionButton, ActionWrapper, Gesture, KeyBinding } from "@core/actions";
export type { OfferedPanel, PluginPanel } from "@core/panels";
export type { ClipChange, ClipUpdate, TransactionChange, TransactionHooks } from "@core/transactions";
export type { CommandResult } from "@core/commands/types";

export const VERSION = pkg.version;
