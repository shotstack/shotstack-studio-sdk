import pkg from "../package.json";

export { Edit } from "@core/edit-session";
export { Canvas } from "@canvas/shotstack-canvas";
export type { PinchTarget } from "@canvas/canvas-gestures";
export { Controls } from "@core/inputs/controls";
export { VideoExporter, ExportError } from "@core/export";
export type { ExportBlobOptions, ExportIssue, ExportIssueCode, ExportPhase } from "@core/export";
export { Timeline } from "@timeline/index";
export { UIController } from "@core/ui/ui-controller";
export { mergeFields } from "@core/merge/merge-fields-plugin";
export { keyframeMarkers } from "@core/ui/keyframe-markers-plugin";
export { generation } from "@core/generation/generation-plugin";
export { selectionHandles } from "@core/ui/selection-handles-plugin";
export { assetButtons } from "@core/ui/asset-buttons-plugin";
export { canvasSettings } from "@core/ui/canvas-settings-plugin";
export { canvasZoom } from "@core/ui/canvas-zoom-plugin";
export { clipToolbars } from "@core/ui/clip-toolbars-plugin";
export { propertiesPanel } from "@core/ui/properties-panel-plugin";
export { panelDock } from "@core/ui/panel-dock-plugin";
export { transport } from "@timeline/components/toolbar/transport-plugin";
export { actionBar } from "@timeline/components/action-bar/action-bar-plugin";
export { clipMenu } from "@timeline/components/clip/clip-menu-plugin";
export { WebGLUnsupportedError } from "@core/webgl-support";

export type { UIControllerOptions, ToolbarButtonConfig } from "@core/ui/ui-controller";
export type { TimelineOptions } from "@timeline/index";
export type { DuckLevels } from "@core/audio/duck-levels";
export type { AssetGenerationRequest, AssetGeneratorHandler, AssetGeneratorOptions, ClipGenerationState } from "@core/generation/asset-generator";
export type { GenerationStatus } from "@core/generation/generation-status";
export type { GenerationModelDefinition } from "@core/generation/model-catalogue";
export type { EditConfig } from "@core/schemas";
export type { PendingCaptures } from "@core/pending-captures";
export type { EditOptions, Transaction } from "@core/edit-session";
export type {
	ClipFrame,
	PluginActions,
	PluginAreas,
	PluginButton,
	PluginCanvasOverlay,
	PluginCanvasTool,
	PluginClipDecoration,
	PluginClipRenderer,
	PluginClipRow,
	PluginClipStatus,
	PluginContext,
	PluginEdit,
	PluginEditorState,
	PluginFonts,
	PluginGeneration,
	PluginGenerator,
	PluginKeyframes,
	PluginMergeFields,
	PluginPanel,
	PluginTrackDecoration,
	PluginTrackHeader,
	Rect,
	StudioPlugin
} from "@core/plugins";
export type {
	AreaButton,
	AreaCompletion,
	AreaDecoration,
	AreaItem,
	AreaPanel,
	AreaTool,
	AreaView,
	ButtonArea,
	CompletionArea,
	FieldArea,
	ToolArea,
	ViewArea
} from "@core/areas";
export type { LayoutTier } from "@core/ui/layout-tier";
export type { DesktopLayout, Placement, PluginLayouts, TouchLayout } from "@core/layouts";
export type { EditorState } from "@core/editor-state";
export type { Action, ActionWrapper, Gesture, KeyBinding } from "@core/actions";
export type { ClipChange, ClipUpdate, TransactionChange, TransactionHooks } from "@core/transactions";
export type { CommandResult } from "@core/commands/types";

export const VERSION = pkg.version;
