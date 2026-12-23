import type { LayoutTier } from "./ui/layout-tier";
import type { PanelPosition } from "./ui/properties-panel";

export interface DesktopLayout {
	/** The selected clip's toolbars */
	toolbars?: "top" | "bottom";
	/** A properties panel docked to a side holds the selected clip's tools in place of the toolbars. Null docks none, as by default. */
	properties?: "left" | "right" | null;
	/** Where plugins' panels open */
	panels?: "left" | "right" | "bottom";
}

export interface TouchLayout {
	/** The properties panel, which holds the toolbars. A phone's opens along the bottom while upright. */
	properties?: "left" | "right" | "bottom";
	/** Where plugins' panels open */
	panels?: "left" | "right" | "bottom";
}

export interface PluginLayouts {
	desktop?: DesktopLayout;
	"touch-wide"?: TouchLayout;
	compact?: TouchLayout;
}

/** Where the editor's parts sit on a tier, with plugins' layouts applied */
export interface Placement {
	toolbars: "top" | "bottom";
	/** Null where no properties panel docks, as on desktop by default */
	properties: PanelPosition | null;
	panels: PanelPosition;
}

const OURS: Record<LayoutTier, Placement> = {
	desktop: { toolbars: "top", properties: null, panels: "right" },
	"touch-wide": { toolbars: "top", properties: "right", panels: "right" },
	compact: { toolbars: "top", properties: "bottom", panels: "bottom" }
};

const isEdge = (value: unknown): value is PanelPosition => value === "left" || value === "right" || value === "bottom";

/** @internal Each tier starts from ours and takes the plugins' layouts in the order they were set. A value it doesn't know keeps the one before. */
export const placement = (layouts: readonly PluginLayouts[], tier: LayoutTier): Placement => {
	const placed = { ...OURS[tier] };
	for (const layout of layouts) {
		const { toolbars, properties, panels }: { toolbars?: unknown; properties?: unknown; panels?: unknown } = layout[tier] ?? {};
		if (tier === "desktop" && (toolbars === "top" || toolbars === "bottom")) placed.toolbars = toolbars;
		if (tier === "desktop" && (properties === null || properties === "left" || properties === "right")) placed.properties = properties;
		if (tier !== "desktop" && isEdge(properties)) placed.properties = properties;
		if (isEdge(panels)) placed.panels = panels;
	}
	return placed;
};
