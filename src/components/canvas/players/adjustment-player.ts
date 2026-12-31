import type { Edit } from "@core/edit-session";
import type { Size } from "@layouts/geometry";
import type { ResolvedClip } from "@schemas";
import * as pixi from "pixi.js";

import { Player, PlayerType } from "./player";

/** A clip whose picture is everything on the tracks beneath it, so its filters and movement act on them all. */
export class AdjustmentPlayer extends Player {
	private backdrop: pixi.RenderTexture | null = null;
	private target: pixi.RenderTarget | null = null;

	constructor(edit: Edit, clipConfiguration: ResolvedClip) {
		super(edit, clipConfiguration, PlayerType.Adjustment);
	}

	public override async load(): Promise<void> {
		await super.load();
		this.backdrop ??= pixi.RenderTexture.create({ ...this.edit.size, antialias: true });
		// Firefox draws masked clips blank on the frame that adds a target's stencil, so it has one from the start.
		this.target ??= new pixi.RenderTarget({ colorTextures: [this.backdrop], stencil: true, depth: true });
		this.contentContainer.addChild(new pixi.Sprite(this.backdrop));
		// It covers the frame, so taking clicks would leave nothing beneath it selectable.
		this.getContainer().eventMode = "none";
		this.configureKeyframes();
	}

	/** Draws the tracks beneath into this clip's picture, in output pixels whatever the editor's zoom. */
	public drawBackdrop(renderer: pixi.Renderer): void {
		const track = this.getContainer().parent;
		const frame = track?.parent;
		if (!frame || !this.backdrop || !this.target) return;

		const { width, height } = this.edit.size;
		this.backdrop.resize(width, height);
		const above = frame.children.filter(child => child.visible && child.zIndex >= track.zIndex);
		for (const child of above) child.visible = false;
		// Drawing with a `transform` loses any zoom or pan pixi has yet to work into the container's matrix.
		frame.updateLocalTransform();
		renderer.render({ container: frame, target: this.target, transform: new pixi.Matrix(), clearColor: [0, 0, 0, 0] });
		for (const child of above) child.visible = true;
	}

	public override getSize(): Size {
		const { width, height } = this.clipConfiguration;
		return width && height ? { width, height } : this.edit.size;
	}

	public override getContentSize(): Size {
		return this.edit.size;
	}

	public override dispose(): void {
		super.dispose();
		this.target?.destroy();
		this.target = null;
		this.backdrop?.destroy(true);
		this.backdrop = null;
	}
}
