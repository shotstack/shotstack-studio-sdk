/**
 * Edit Class Command History Tests
 *
 * Tests the undo/redo mechanics and command pattern behaviour.
 */

/* eslint-disable max-classes-per-file -- Test helper classes */
/* eslint-disable global-require, @typescript-eslint/no-require-imports -- Jest hoists mock factories
 * before imports/declarations. To share mock classes between mocks (e.g., MockImageSource for instanceof
 * checks), we must use require() at runtime inside the factory. This is the standard Jest pattern. */
import { Edit, type ClipMove } from "@core/edit-session";
import { type EditCommand, type CommandContext, type CommandResult, CommandNoop, CommandSuccess } from "@core/commands/types";
import type { EventEmitter } from "@core/events/event-emitter";
import { EditEvent, InternalEvent } from "@core/events/edit-events";
import * as resolver from "@core/timing/resolver";
import { sec } from "@core/timing/types";
import type { Clip, ResolvedClip } from "@schemas";

// Mock pixi-filters (must be before pixi.js since it extends pixi classes)
jest.mock("pixi-filters", () => ({
	AdjustmentFilter: jest.fn().mockImplementation(() => ({})),
	BloomFilter: jest.fn().mockImplementation(() => ({})),
	GlowFilter: jest.fn().mockImplementation(() => ({})),
	OutlineFilter: jest.fn().mockImplementation(() => ({})),
	DropShadowFilter: jest.fn().mockImplementation(() => ({}))
}));

// Mock pixi.js to prevent WebGL initialization
jest.mock("pixi.js", () => {
	class MockImageSource {
		width = 100;

		height = 100;
	}

	class MockVideoSource {
		width = 100;

		height = 100;

		alphaMode = "premultiply-alpha";
	}

	const createMockContainer = (): Record<string, unknown> => {
		const children: unknown[] = [];
		return {
			children,
			sortableChildren: true,
			sortDirty: false,
			parent: null as unknown,
			label: null as string | null,
			zIndex: 0,
			addChild: jest.fn((child: { parent?: unknown }) => {
				children.push(child);
				if (typeof child === "object" && child !== null) {
					// eslint-disable-next-line no-param-reassign -- Intentional mock of Pixi.js Container behavior
					child.parent = createMockContainer();
				}
				return child;
			}),
			removeChild: jest.fn((child: unknown) => {
				const idx = children.indexOf(child);
				if (idx !== -1) children.splice(idx, 1);
				return child;
			}),
			removeChildAt: jest.fn(),
			getChildByLabel: jest.fn(() => null),
			getChildIndex: jest.fn(() => 0),
			destroy: jest.fn(),
			setMask: jest.fn()
		};
	};

	const createMockGraphics = (): Record<string, unknown> => ({
		fillStyle: {},
		rect: jest.fn().mockReturnThis(),
		fill: jest.fn().mockReturnThis(),
		clear: jest.fn().mockReturnThis(),
		destroy: jest.fn()
	});

	return {
		...require("./helpers/pixi-mock-filters").pixiFilterStubs,
		Container: jest.fn().mockImplementation(createMockContainer),
		Graphics: jest.fn().mockImplementation(createMockGraphics),
		Sprite: jest.fn().mockImplementation(() => ({
			texture: {},
			width: 100,
			height: 100,
			parent: null,
			destroy: jest.fn()
		})),
		Text: jest.fn().mockImplementation(() => ({
			text: "",
			position: { set: jest.fn() },
			destroy: jest.fn()
		})),
		Rectangle: jest.fn().mockImplementation((x: number, y: number, width: number, height: number) => ({ x, y, width, height })),
		Texture: { from: jest.fn() },
		Assets: { load: jest.fn(), unload: jest.fn(), cache: { has: jest.fn().mockReturnValue(false) } },
		ColorMatrixFilter: jest.fn(() => ({ negative: jest.fn() })),
		ImageSource: MockImageSource,
		VideoSource: MockVideoSource
	};
});

jest.mock("@loaders/asset-loader", () => ({
	AssetLoader: jest.fn().mockImplementation(() => ({
		load: jest.fn().mockImplementation(() => {
			const { ImageSource } = require("pixi.js");
			return Promise.resolve({
				source: new ImageSource(),
				width: 100,
				height: 100,
				destroy: jest.fn()
			});
		}),
		unload: jest.fn(),
		getProgress: jest.fn().mockReturnValue(100),
		incrementRef: jest.fn(),
		decrementRef: jest.fn().mockReturnValue(true),
		loadTracker: {
			on: jest.fn(),
			off: jest.fn()
		}
	}))
}));

// Mock LumaMaskController
jest.mock("@core/luma-mask-controller", () => ({
	LumaMaskController: jest.fn().mockImplementation(() => ({
		initialize: jest.fn(),
		update: jest.fn(),
		dispose: jest.fn(),
		cleanupForPlayer: jest.fn(),
		getActiveMaskCount: jest.fn().mockReturnValue(0)
	}))
}));

// Mock TextPlayer font cache
jest.mock("@canvas/players/text-player", () => ({
	TextPlayer: {
		resetFontCache: jest.fn()
	}
}));

// Mock AlignmentGuides
jest.mock("@canvas/system/alignment-guides", () => ({
	AlignmentGuides: jest.fn().mockImplementation(() => ({
		drawCanvasGuide: jest.fn(),
		drawClipGuide: jest.fn(),
		clear: jest.fn()
	}))
}));

/**
 * Simple test command for verifying command mechanics without complex state.
 */
class TestCommand implements EditCommand {
	readonly name: string;

	executeCount = 0;

	undoCount = 0;

	lastContext: CommandContext | undefined;

	constructor(name: string = "TestCommand") {
		this.name = name;
	}

	execute(context?: CommandContext): CommandResult {
		this.executeCount += 1;
		this.lastContext = context;
		return CommandSuccess();
	}

	undo(context?: CommandContext): CommandResult {
		this.undoCount += 1;
		this.lastContext = context;
		return CommandSuccess();
	}
}

/**
 * Async test command for testing async command behavior.
 */
class AsyncTestCommand implements EditCommand {
	readonly name = "AsyncTestCommand";

	executeCount = 0;

	undoCount = 0;

	resolveDelay: number;

	constructor(resolveDelay: number = 10) {
		this.resolveDelay = resolveDelay;
	}

	async execute(): Promise<CommandResult> {
		await new Promise<void>(resolve => {
			setTimeout(resolve, this.resolveDelay);
		});
		this.executeCount += 1;
		return CommandSuccess();
	}

	async undo(): Promise<CommandResult> {
		await new Promise<void>(resolve => {
			setTimeout(resolve, this.resolveDelay);
		});
		this.undoCount += 1;
		return CommandSuccess();
	}
}

/**
 * Command without undo for testing optional undo behavior.
 */
class NoUndoCommand implements EditCommand {
	readonly name = "NoUndoCommand";

	executeCount = 0;

	execute(): CommandResult {
		this.executeCount += 1;
		return CommandSuccess();
	}
	// Intentionally no undo method
}

/**
 * Helper to access private Edit properties for testing.
 */
function getCommandState(edit: Edit): { history: EditCommand[]; index: number } {
	const anyEdit = edit as unknown as { commandHistory: EditCommand[]; commandIndex: number };
	return {
		history: anyEdit.commandHistory,
		index: anyEdit.commandIndex
	};
}

/**
 * Helper to create a mock Canvas with viewport container for tests.
 * Canvas now owns the viewport container. Edit emits events for visual
 * sync; Canvas subscribes and updates visuals. Tests verify events are
 * emitted correctly; Canvas behavior is tested separately.
 */
function createMockCanvas(): {
	getViewportContainer: () => Record<string, unknown>;
	viewportContainer: Record<string, unknown>;
	getZoom: () => number;
} {
	const children: unknown[] = [];
	const viewportContainer: Record<string, unknown> = {
		children,
		sortableChildren: true,
		sortDirty: false,
		parent: null,
		label: "viewport",
		zIndex: 0,
		addChild: jest.fn((child: { parent?: unknown }) => {
			children.push(child);
			return child;
		}),
		removeChild: jest.fn((child: unknown) => {
			const idx = children.indexOf(child);
			if (idx !== -1) children.splice(idx, 1);
			return child;
		}),
		getChildByLabel: jest.fn(() => null),
		destroy: jest.fn(),
		setMask: jest.fn()
	};

	return {
		getViewportContainer: () => viewportContainer,
		viewportContainer,
		getZoom: () => 1
	};
}

describe("Edit Command History", () => {
	let edit: Edit;
	let events: EventEmitter;
	let emitSpy: jest.SpyInstance;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 1 }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();

		events = edit.getInternalEvents();
		emitSpy = jest.spyOn(events, "emit");
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	describe("executeCommand() behavior", () => {
		it("adds command to history", async () => {
			const cmd = new TestCommand();

			await edit.executeEditCommand(cmd);

			const { history } = getCommandState(edit);
			expect(history).toContain(cmd);
			expect(history.length).toBe(1);
		});

		it("increments commandIndex", async () => {
			const { index: initialIndex } = getCommandState(edit);
			expect(initialIndex).toBe(-1); // Starts at -1

			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(0);

			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(1);

			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(2);
		});

		it("calls command.execute() with context", async () => {
			const cmd = new TestCommand();

			await edit.executeEditCommand(cmd);

			expect(cmd.executeCount).toBe(1);
			expect(cmd.lastContext).toBeDefined();
			// Verify context has expected methods
			expect(typeof cmd.lastContext?.getClips).toBe("function");
			expect(typeof cmd.lastContext?.getTracks).toBe("function");
			expect(typeof cmd.lastContext?.emitEvent).toBe("function");
		});

		it("returns Promise for all commands (queue-based execution)", async () => {
			const cmd = new TestCommand();
			const result = edit.executeEditCommand(cmd);
			expect(result).toBeInstanceOf(Promise);
			await result;
			expect(cmd.executeCount).toBe(1);
		});

		it("returns Promise for async commands", async () => {
			const cmd = new AsyncTestCommand(5);
			const result = edit.executeEditCommand(cmd);

			expect(result).toBeInstanceOf(Promise);
			await result;
			expect(cmd.executeCount).toBe(1);
		});
	});

	describe("undo() method", () => {
		it("calls command.undo() with context", async () => {
			const cmd = new TestCommand();
			await edit.executeEditCommand(cmd);

			await edit.undo();

			expect(cmd.undoCount).toBe(1);
			expect(cmd.lastContext).toBeDefined();
		});

		it("decrements commandIndex after undo", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(1);

			await edit.undo();
			expect(getCommandState(edit).index).toBe(0);

			await edit.undo();
			expect(getCommandState(edit).index).toBe(-1);
		});

		it("emits edit:undo event with command name", async () => {
			const cmd = new TestCommand("MyTestCmd");
			await edit.executeEditCommand(cmd);
			emitSpy.mockClear();

			await edit.undo();

			expect(emitSpy).toHaveBeenCalledWith("edit:undo", { command: "MyTestCmd" });
		});

		it("is no-op when commandIndex is -1 (empty history)", async () => {
			expect(getCommandState(edit).index).toBe(-1);
			emitSpy.mockClear();

			await edit.undo();

			expect(getCommandState(edit).index).toBe(-1);
			expect(emitSpy).not.toHaveBeenCalledWith("edit:undo", expect.anything());
		});

		it("is no-op when command has no undo method", async () => {
			const cmd = new NoUndoCommand();
			await edit.executeEditCommand(cmd);
			const { index: afterExec } = getCommandState(edit);
			emitSpy.mockClear();

			await edit.undo();

			// Index should not change since undo is undefined
			expect(getCommandState(edit).index).toBe(afterExec);
			expect(emitSpy).not.toHaveBeenCalledWith("edit:undo", expect.anything());
		});

		it("allows multiple sequential undos", async () => {
			const cmd1 = new TestCommand("Cmd1");
			const cmd2 = new TestCommand("Cmd2");
			const cmd3 = new TestCommand("Cmd3");

			await edit.executeEditCommand(cmd1);
			await edit.executeEditCommand(cmd2);
			await edit.executeEditCommand(cmd3);

			await edit.undo();
			expect(cmd3.undoCount).toBe(1);
			expect(getCommandState(edit).index).toBe(1);

			await edit.undo();
			expect(cmd2.undoCount).toBe(1);
			expect(getCommandState(edit).index).toBe(0);

			await edit.undo();
			expect(cmd1.undoCount).toBe(1);
			expect(getCommandState(edit).index).toBe(-1);
		});
	});

	describe("redo() method", () => {
		it("increments commandIndex before execute", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			expect(getCommandState(edit).index).toBe(-1);

			await edit.redo();

			expect(getCommandState(edit).index).toBe(0);
		});

		it("calls command.execute() with context", async () => {
			const cmd = new TestCommand();
			await edit.executeEditCommand(cmd);
			await edit.undo();
			cmd.executeCount = 0; // Reset after initial execute

			await edit.redo();

			expect(cmd.executeCount).toBe(1);
			expect(cmd.lastContext).toBeDefined();
		});

		it("emits edit:redo event with command name", async () => {
			const cmd = new TestCommand("MyRedoCmd");
			await edit.executeEditCommand(cmd);
			await edit.undo();
			emitSpy.mockClear();

			await edit.redo();

			expect(emitSpy).toHaveBeenCalledWith("edit:redo", { command: "MyRedoCmd" });
		});

		it("is no-op when at end of history", async () => {
			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(0);
			emitSpy.mockClear();

			await edit.redo();

			expect(getCommandState(edit).index).toBe(0);
			expect(emitSpy).not.toHaveBeenCalledWith("edit:redo", expect.anything());
		});

		it("allows multiple sequential redos", async () => {
			const cmd1 = new TestCommand("Cmd1");
			const cmd2 = new TestCommand("Cmd2");
			const cmd3 = new TestCommand("Cmd3");

			await edit.executeEditCommand(cmd1);
			await edit.executeEditCommand(cmd2);
			await edit.executeEditCommand(cmd3);
			await edit.undo();
			await edit.undo();
			await edit.undo();

			// Reset execute counts
			cmd1.executeCount = 0;
			cmd2.executeCount = 0;
			cmd3.executeCount = 0;

			await edit.redo();
			expect(cmd1.executeCount).toBe(1);
			expect(getCommandState(edit).index).toBe(0);

			await edit.redo();
			expect(cmd2.executeCount).toBe(1);
			expect(getCommandState(edit).index).toBe(1);

			await edit.redo();
			expect(cmd3.executeCount).toBe(1);
			expect(getCommandState(edit).index).toBe(2);
		});
	});

	describe("history truncation", () => {
		it("truncates future commands when executing after undo", async () => {
			const cmdA = new TestCommand("A");
			const cmdB = new TestCommand("B");
			const cmdC = new TestCommand("C");
			const cmdD = new TestCommand("D");

			await edit.executeEditCommand(cmdA);
			await edit.executeEditCommand(cmdB);
			await edit.executeEditCommand(cmdC);
			// History: [A, B, C], index = 2

			await edit.undo(); // index = 1
			await edit.undo(); // index = 0
			// History still [A, B, C], but index = 0

			await edit.executeEditCommand(cmdD);
			// Should truncate B and C, leaving [A, D]

			const { history, index } = getCommandState(edit);
			expect(history.length).toBe(2);
			expect(history[0]).toBe(cmdA);
			expect(history[1]).toBe(cmdD);
			expect(index).toBe(1);
		});

		it("preserves commands before current index", async () => {
			const cmdA = new TestCommand("A");
			const cmdB = new TestCommand("B");
			const cmdC = new TestCommand("C");
			const cmdNew = new TestCommand("New");

			await edit.executeEditCommand(cmdA);
			await edit.executeEditCommand(cmdB);
			await edit.executeEditCommand(cmdC);

			await edit.undo(); // index = 1 (at B)

			await edit.executeEditCommand(cmdNew);

			const { history } = getCommandState(edit);
			expect(history).toContain(cmdA);
			expect(history).toContain(cmdB);
			expect(history).toContain(cmdNew);
			expect(history).not.toContain(cmdC);
		});

		it("clears entire redo stack on new command", async () => {
			const cmd1 = new TestCommand("1");
			const cmd2 = new TestCommand("2");
			const cmd3 = new TestCommand("3");
			const cmd4 = new TestCommand("4");
			const cmdNew = new TestCommand("New");

			await edit.executeEditCommand(cmd1);
			await edit.executeEditCommand(cmd2);
			await edit.executeEditCommand(cmd3);
			await edit.executeEditCommand(cmd4);
			// Undo all the way back
			await edit.undo();
			await edit.undo();
			await edit.undo();
			await edit.undo();
			// index = -1, but history = [1, 2, 3, 4]

			await edit.executeEditCommand(cmdNew);

			const { history, index } = getCommandState(edit);
			expect(history.length).toBe(1);
			expect(history[0]).toBe(cmdNew);
			expect(index).toBe(0);
		});
	});

	describe("commandIndex tracking", () => {
		it("starts at -1 (no commands)", async () => {
			const { index } = getCommandState(edit);
			expect(index).toBe(-1);
		});

		it("equals 0 after first command", async () => {
			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(0);
		});

		it("equals history.length - 1 after multiple commands", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());

			const { history, index } = getCommandState(edit);
			expect(index).toBe(history.length - 1);
			expect(index).toBe(4);
		});

		it("decrements on undo", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(1);

			await edit.undo();
			expect(getCommandState(edit).index).toBe(0);
		});

		it("increments on redo", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			await edit.undo();
			expect(getCommandState(edit).index).toBe(-1);

			await edit.redo();
			expect(getCommandState(edit).index).toBe(0);
		});

		it("resets correctly after truncation", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			// index = 2, history.length = 3

			await edit.undo();
			await edit.undo();
			// index = 0, history.length = 3

			await edit.executeEditCommand(new TestCommand());
			// Should be: index = 1, history.length = 2

			const { history, index } = getCommandState(edit);
			expect(index).toBe(1);
			expect(history.length).toBe(2);
			expect(index).toBe(history.length - 1);
		});
	});

	describe("canUndo / canRedo getters", () => {
		it("are both false on a freshly loaded edit (load is not a command)", () => {
			expect(getCommandState(edit).index).toBe(-1);
			expect(edit.canUndo).toBe(false);
			expect(edit.canRedo).toBe(false);
		});

		it("canUndo turns true after a command; canRedo stays false", async () => {
			await edit.executeEditCommand(new TestCommand());
			expect(edit.canUndo).toBe(true);
			expect(edit.canRedo).toBe(false);
		});

		it("undo turns canRedo on and, back at the start, canUndo off", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			expect(edit.canUndo).toBe(false);
			expect(edit.canRedo).toBe(true);
		});

		it("redo turns canUndo back on and, at the end, canRedo off", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			await edit.redo();
			expect(edit.canUndo).toBe(true);
			expect(edit.canRedo).toBe(false);
		});

		it("both are true mid-stack", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			expect(edit.canUndo).toBe(true);
			expect(edit.canRedo).toBe(true);
		});

		it("a new command after undo truncates redo (canRedo false)", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			await edit.executeEditCommand(new TestCommand());
			expect(edit.canUndo).toBe(true);
			expect(edit.canRedo).toBe(false);
		});

		it("track the underlying commandIndex bounds", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			const { history, index } = getCommandState(edit);
			expect(edit.canUndo).toBe(index >= 0);
			expect(edit.canRedo).toBe(index < history.length - 1);
		});
	});

	describe("state restoration", () => {
		it("undo restores previous state via command.undo()", async () => {
			// Use a command that tracks state changes
			let stateValue = 0;

			const stateCmd: EditCommand = {
				name: "StateCmd",
				execute: () => {
					stateValue = 42;
					return CommandSuccess();
				},
				undo: () => {
					stateValue = 0;
					return CommandSuccess();
				}
			};

			expect(stateValue).toBe(0);
			await edit.executeEditCommand(stateCmd);
			expect(stateValue).toBe(42);

			await edit.undo();
			expect(stateValue).toBe(0);
		});

		it("redo re-applies state change", async () => {
			let stateValue = 0;

			const stateCmd: EditCommand = {
				name: "StateCmd",
				execute: () => {
					stateValue = 100;
					return CommandSuccess();
				},
				undo: () => {
					stateValue = 0;
					return CommandSuccess();
				}
			};

			await edit.executeEditCommand(stateCmd);
			await edit.undo();
			expect(stateValue).toBe(0);

			await edit.redo();
			expect(stateValue).toBe(100);
		});

		it("multiple undo/redo cycles preserve state integrity", async () => {
			const stateHistory: number[] = [];

			const incrementCmd: EditCommand = {
				name: "Increment",
				execute: () => {
					stateHistory.push(stateHistory.length);
					return CommandSuccess();
				},
				undo: () => {
					stateHistory.pop();
					return CommandSuccess();
				}
			};

			// Execute 3 times
			await edit.executeEditCommand(incrementCmd);
			await edit.executeEditCommand(incrementCmd);
			await edit.executeEditCommand(incrementCmd);
			expect(stateHistory).toEqual([0, 1, 2]);

			// Undo twice
			await edit.undo();
			await edit.undo();
			expect(stateHistory).toEqual([0]);

			// Redo once
			await edit.redo();
			expect(stateHistory).toEqual([0, 1]);

			// Undo once
			await edit.undo();
			expect(stateHistory).toEqual([0]);

			// Redo twice
			await edit.redo();
			await edit.redo();
			expect(stateHistory).toEqual([0, 1, 2]);
		});
	});

	describe("edge cases", () => {
		it("handles empty history gracefully", async () => {
			// Verify no errors thrown
			expect(() => edit.undo()).not.toThrow();
			expect(() => edit.redo()).not.toThrow();

			const { history, index } = getCommandState(edit);
			expect(history.length).toBe(0);
			expect(index).toBe(-1);
		});

		it("undo at beginning is idempotent", async () => {
			await edit.executeEditCommand(new TestCommand());
			await edit.undo();
			expect(getCommandState(edit).index).toBe(-1);

			// Multiple undos at beginning should not change state
			await edit.undo();
			await edit.undo();
			await edit.undo();

			expect(getCommandState(edit).index).toBe(-1);
		});

		it("redo at end is idempotent", async () => {
			await edit.executeEditCommand(new TestCommand());
			expect(getCommandState(edit).index).toBe(0);

			// Multiple redos at end should not change state
			await edit.redo();
			await edit.redo();
			await edit.redo();

			expect(getCommandState(edit).index).toBe(0);
		});

		it("mixed undo/redo/execute sequence", async () => {
			const cmdA = new TestCommand("A");
			const cmdB = new TestCommand("B");
			const cmdC = new TestCommand("C");
			const cmdD = new TestCommand("D");
			const cmdE = new TestCommand("E");

			// Execute A, B, C
			await edit.executeEditCommand(cmdA);
			await edit.executeEditCommand(cmdB);
			await edit.executeEditCommand(cmdC);
			expect(getCommandState(edit).history.map(c => c.name)).toEqual(["A", "B", "C"]);

			// Undo to B
			await edit.undo();
			expect(getCommandState(edit).index).toBe(1);

			// Execute D (should truncate C)
			await edit.executeEditCommand(cmdD);
			expect(getCommandState(edit).history.map(c => c.name)).toEqual(["A", "B", "D"]);

			// Undo D and B
			await edit.undo();
			await edit.undo();
			expect(getCommandState(edit).index).toBe(0);

			// Redo B
			await edit.redo();
			expect(getCommandState(edit).index).toBe(1);

			// Execute E (should truncate D)
			await edit.executeEditCommand(cmdE);
			expect(getCommandState(edit).history.map(c => c.name)).toEqual(["A", "B", "E"]);
			expect(getCommandState(edit).index).toBe(2);
		});
	});

	describe("event emission patterns", () => {
		it("undo emits exactly one edit:undo event", async () => {
			await edit.executeEditCommand(new TestCommand("Test"));
			emitSpy.mockClear();

			await edit.undo();

			const undoEvents = emitSpy.mock.calls.filter(call => call[0] === "edit:undo");
			expect(undoEvents.length).toBe(1);
		});

		it("redo emits exactly one edit:redo event", async () => {
			await edit.executeEditCommand(new TestCommand("Test"));
			await edit.undo();
			emitSpy.mockClear();

			await edit.redo();

			const redoEvents = emitSpy.mock.calls.filter(call => call[0] === "edit:redo");
			expect(redoEvents.length).toBe(1);
		});

		it("no-op undo does not emit event", async () => {
			emitSpy.mockClear();

			await edit.undo(); // Empty history

			const undoEvents = emitSpy.mock.calls.filter(call => call[0] === "edit:undo");
			expect(undoEvents.length).toBe(0);
		});

		it("no-op redo does not emit event", async () => {
			await edit.executeEditCommand(new TestCommand());
			emitSpy.mockClear();

			await edit.redo(); // Already at end

			const redoEvents = emitSpy.mock.calls.filter(call => call[0] === "edit:redo");
			expect(redoEvents.length).toBe(0);
		});
	});
});

/**
 * Regression Tests for getPlayerClip/getClip
 *
 * These tests verify that clip lookups return the correct clip based on
 * positional order (as stored in tracks[]) rather than insertion order.
 *
 * Bug: getPlayerClip() was filtering this.clips (insertion order) instead
 * of using this.tracks[][] (position order), causing wrong clips to be
 * returned after move operations.
 */
describe("Edit getPlayerClip regression", () => {
	let edit: Edit;

	beforeEach(async () => {
		// Create edit with two clips on a single track
		// Clip A starts at 0, Clip B starts at 5
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ start: 0, length: 3, fit: "cover", asset: { type: "image", src: "https://example.com/clip-a.jpg" } },
							{ start: 5, length: 3, fit: "cover", asset: { type: "image", src: "https://example.com/clip-b.jpg" } }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	it("returns clips in position order after move reorders them", async () => {
		// Verify initial state - clips should be [A at 0, B at 5]
		const clipA = edit.getClip(0, 0);
		const clipB = edit.getClip(0, 1);

		expect(clipA?.asset).toMatchObject({ src: "https://example.com/clip-a.jpg" });
		expect(clipB?.asset).toMatchObject({ src: "https://example.com/clip-b.jpg" });

		// Store references to the actual Player objects
		const playerA = edit.getPlayerClip(0, 0);
		const playerB = edit.getPlayerClip(0, 1);

		expect(playerA).not.toBeNull();
		expect(playerB).not.toBeNull();
		expect(playerA).not.toBe(playerB);

		// Now move Clip A from start=0 to start=10 (after Clip B)
		// This should reorder the track array so B is at index 0, A is at index 1
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const moveCommand = new MoveClipCommand(0, 0, 0, sec(10)); // Same track, from index 0, to start=10
		edit.executeEditCommand(moveCommand);

		// After the move, the track order should now be [B at 5, A at 10]
		// getClip(0, 0) should now return clip B
		// getClip(0, 1) should now return clip A
		const newClip0 = edit.getClip(0, 0);
		const newClip1 = edit.getClip(0, 1);

		expect(newClip0?.asset).toMatchObject({ src: "https://example.com/clip-b.jpg" });
		expect(newClip1?.asset).toMatchObject({ src: "https://example.com/clip-a.jpg" });

		// getPlayerClip should also return the correct players by position
		const newPlayer0 = edit.getPlayerClip(0, 0);
		const newPlayer1 = edit.getPlayerClip(0, 1);

		// Player references should swap - B is now at index 0, A is now at index 1
		expect(newPlayer0).toBe(playerB);
		expect(newPlayer1).toBe(playerA);
	});

	it("returns correct clips when multiple moves reorder repeatedly", async () => {
		// Add a third clip
		await edit.addClip(0, { start: sec(10), length: sec(3), fit: "cover", asset: { type: "image", src: "https://example.com/clip-c.jpg" } });

		// Initial order: [A at 0, B at 5, C at 10]
		const playerA = edit.getPlayerClip(0, 0);
		const playerB = edit.getPlayerClip(0, 1);
		const playerC = edit.getPlayerClip(0, 2);

		expect(edit.getClip(0, 0)?.asset).toMatchObject({ src: "https://example.com/clip-a.jpg" });
		expect(edit.getClip(0, 1)?.asset).toMatchObject({ src: "https://example.com/clip-b.jpg" });
		expect(edit.getClip(0, 2)?.asset).toMatchObject({ src: "https://example.com/clip-c.jpg" });

		// Move A to start=15 (after C) → order becomes [B, C, A]
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		await edit.executeEditCommand(new MoveClipCommand(0, 0, 0, sec(15)));

		expect(edit.getPlayerClip(0, 0)).toBe(playerB);
		expect(edit.getPlayerClip(0, 1)).toBe(playerC);
		expect(edit.getPlayerClip(0, 2)).toBe(playerA);

		// Move C to start=1 (between original B position) → order becomes [C, B, A]
		await edit.executeEditCommand(new MoveClipCommand(0, 1, 0, sec(1)));

		expect(edit.getPlayerClip(0, 0)).toBe(playerC);
		expect(edit.getPlayerClip(0, 1)).toBe(playerB);
		expect(edit.getPlayerClip(0, 2)).toBe(playerA);
	});
});

/** A move sorts its track by start, with ties and "auto" starts last, so a clip and its matte (always tied) can trade places. */
describe("undoing a move", () => {
	const src = (name: string) => `https://example.com/${name}.jpg`;
	const image = (name: string, start: Clip["start"], length = 2) =>
		({ start, length, fit: "cover", asset: { type: "image", src: src(name) } }) as Clip;
	const matte = (name: string, start: number, length = 2) => ({ start, length, asset: { type: "luma", src: src(name) } }) as Clip;
	const tracks: [string, Clip[]][] = [
		["all-auto starts", [image("a", "auto"), image("b", "auto"), image("c", "auto")]],
		["tied numeric starts", [image("a", 0), image("b", 5), image("c", 5)]]
	];
	const pairs: [string, Clip[]][] = [
		["content first", [image("a", 2, 4), matte("m", 2, 4)]],
		["matte first", [matte("m", 2, 4), image("a", 2, 4)]]
	];
	let edit: Edit;

	const load = async (clips: Clip[]): Promise<void> => {
		edit = new Edit({ timeline: { tracks: [{ clips }] }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
		await edit.load();
	};
	const snapshot = () => edit.getDocument()!.toJSON({ includeIds: true });
	const move = async (clipIndex: number, start: number): Promise<void> => {
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		await edit.executeEditCommand(new MoveClipCommand(0, clipIndex, 0, sec(start)));
	};

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	it.each(tracks)("restores a track with %s, and redo moves the clip again", async (_, clips) => {
		await load(clips);
		const before = snapshot();
		await move(1, 30);
		const moved = snapshot();

		await edit.undo();
		expect(snapshot()).toEqual(before);

		await edit.redo();
		expect(snapshot()).toEqual(moved);
	});

	it.each(tracks)("names the moved clip at its restored index on a track with %s", async (_, clips) => {
		await load(clips);
		await move(1, 30);
		const updated = jest.fn();
		const selected = jest.fn();
		edit.events.on(EditEvent.ClipUpdated, updated);
		edit.events.on(EditEvent.ClipSelected, selected);

		await edit.undo();

		const restored = { trackIndex: 0, clipIndex: 1, clip: { asset: { src: src("b") } } };
		expect(updated.mock.calls[0][0].current).toMatchObject(restored);
		expect(selected.mock.calls[0][0]).toMatchObject(restored);
	});

	it.each(pairs)("restores a clip and its matte, %s, when the first of them moves", async (_, clips) => {
		await load(clips);
		const before = snapshot();
		await move(0, 5);

		await edit.undo();

		expect(snapshot()).toEqual(before);
	});

	it.each(pairs)("restores a clip and its matte, %s, when a start trim moves both", async (_, clips) => {
		await load(clips);
		const before = snapshot();
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		const clipIndex = clips.findIndex(clip => clip.asset?.type !== "luma");
		await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 0, clipIndex }], sec(3), sec(3)));

		await edit.undo();

		expect(snapshot()).toEqual(before);
	});

	it("leaves an earlier edit to the moved clip undoable", async () => {
		await load(pairs[0][1]);
		const before = snapshot();
		const id = edit.getDocument()!.getClipId(0, 0)!;
		const config = () => ({ ...structuredClone(edit.getDocument()!.getClipById(id)!.clip), id }) as ResolvedClip;
		const initial = config();
		edit.updateClipInDocument(id, { scale: 0.5 });
		edit.resolveClip(id);
		edit.commitClipUpdate(id, initial, config());
		await move(0, 3);

		await edit.undo();
		await edit.undo();

		expect(snapshot()).toEqual(before);
	});
});

describe("moving a clip among auto starts", () => {
	const src = (name: string) => `https://example.com/${name}.jpg`;
	const image = (name: string, start: Clip["start"], length: number) => ({ start, length, asset: { type: "image", src: src(name) } }) as Clip;
	let edit: Edit;

	const load = async (...tracks: Clip[][]): Promise<void> => {
		edit = new Edit({ timeline: { tracks: tracks.map(clips => ({ clips })) }, output: { size: { width: 1920, height: 1080 }, format: "mp4" } });
		await edit.load();
	};
	const find = (name: string) => {
		const doc = edit.getDocument()!;
		const at = doc
			.getTracks()
			.flatMap((track, trackIndex) => track.clips.map((clip, clipIndex) => ({ clip, trackIndex, clipIndex })))
			.find(({ clip }) => (clip.asset as { src?: string }).src === src(name))!;
		return { ...at, id: doc.getClipId(at.trackIndex, at.clipIndex)! };
	};
	// Each clip on the track in document order, with where it plays
	const played = (track = 0): [string, number][] =>
		edit
			.getDocument()!
			.getTracks()
			[track].clips.map((clip, index) => [
				(clip.asset as { src: string }).src.replace(/^.*\/|\.jpg$/g, ""),
				Math.round(edit.getPlayerClip(track, index)!.getStart() * 1e6) / 1e6
			]);

	afterEach(() => {
		edit.dispose();
	});

	it("keeps the order when a drag moves a clip a little and passes nothing", async () => {
		await load([image("a", 1, 2), image("b", "auto", 2), image("c", "auto", 2)]);

		await edit.moveClipById(find("a").id, 0, sec(0.5));

		expect(played()).toEqual([
			["a", 0.5],
			["b", 2.5],
			["c", 4.5]
		]);
	});

	it("puts a clip dragged past others where it plays, and the auto starts follow the new order", async () => {
		await load([image("a", 1, 2), image("b", "auto", 2), image("c", 8, 1)]);

		await edit.moveClipById(find("a").id, 0, sec(9.5));

		expect(played()).toEqual([
			["b", 0],
			["c", 8],
			["a", 9.5]
		]);
	});

	it("puts a clip moved from another track where it plays", async () => {
		await load([image("a", 0, 1), image("b", "auto", 1), image("c", 5, 1)], [image("x", 0, 1)]);

		await edit.moveClipById(find("x").id, 0, sec(3));

		expect(played()).toEqual([
			["a", 0],
			["b", 1],
			["x", 3],
			["c", 5]
		]);
	});

	it("puts a clip moved onto an auto start after it, though the auto start sums to a float above", async () => {
		// 0.1 + 0.2 resolves to 0.30000000000000004
		await load([image("a", 0.1, 0.2), image("b", "auto", 1)], [image("x", 0, 1)]);

		await edit.moveClipById(find("x").id, 0, sec(0.3));

		expect(played()).toEqual([
			["a", 0.1],
			["b", 0.3],
			["x", 0.3]
		]);
	});

	it("puts a clip moved with a push before the clip it pushed", async () => {
		await load([image("a", 0, 2), image("p", 2, 2)], [image("x", 0, 1)]);
		const { MoveClipWithPushCommand } = await import("@core/commands/move-clip-with-push-command");

		await edit.executeEditCommand(new MoveClipWithPushCommand(1, 0, 0, sec(2), sec(1)));

		expect(played()).toEqual([
			["a", 0],
			["x", 2],
			["p", 3]
		]);
	});

	it.each<[string, number, number, [string, number][]]>([
		[
			"a",
			2,
			1,
			[
				["a", 2],
				["b", 3],
				["c", 5]
			]
		],
		[
			"b",
			3.5,
			1.5,
			[
				["a", 1],
				["b", 3.5],
				["c", 5]
			]
		]
	])("trims the start of %s without moving its end or reordering the track", async (name, start, length, expected) => {
		await load([image("a", 1, 2), image("b", "auto", 2), image("c", "auto", 2)]);
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");

		await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 0, clipIndex: find(name).clipIndex }], sec(start), sec(length)));

		expect(played()).toEqual(expected);
	});
});

/**
 * Track Reordering Z-Index Regression Tests
 *
 * These tests verify that when clips are moved between tracks, the canvas
 * container's sortDirty flag is set to trigger PixiJS z-index re-sorting.
 *
 */
describe("Track Reordering Z-Index", () => {
	let edit: Edit;
	let mockCanvas: ReturnType<typeof createMockCanvas>;

	beforeEach(async () => {
		// Create edit with clips on two different tracks
		// Track 0 (top): image clip
		// Track 1 (bottom): video clip
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "image", src: "https://example.com/image.jpg" } }]
					},
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "video", src: "https://example.com/video.mp4", transcode: false } }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});

		// Attach mock canvas so getContainer() works (Canvas now owns the viewport container)
		mockCanvas = createMockCanvas();
		edit.setCanvas(mockCanvas as unknown as Parameters<typeof edit.setCanvas>[0]);

		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	it("emits PlayerMovedBetweenTracks event when moving clip to different track", async () => {
		// Spy on event emission
		const emitSpy = jest.spyOn(edit.getInternalEvents(), "emit");

		// Move clip from track 1 to track 0
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const moveCommand = new MoveClipCommand(1, 0, 0, sec(0)); // From track 1, index 0 → track 0
		edit.executeEditCommand(moveCommand);

		// Verify PlayerMovedBetweenTracks event was emitted (Canvas subscribes and sets sortDirty)
		expect(emitSpy).toHaveBeenCalledWith(
			InternalEvent.PlayerMovedBetweenTracks,
			expect.objectContaining({
				fromTrackIndex: 1,
				toTrackIndex: 0
			})
		);
	});

	it("player layer updates correctly when moving between tracks", async () => {
		// Get initial player on track 1
		const player = edit.getPlayerClip(1, 0);
		expect(player).toBeDefined();
		expect(player?.layer).toBe(2); // Track 1 = layer 2 (trackIdx + 1)

		// Move clip from track 1 to track 0
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const moveCommand = new MoveClipCommand(1, 0, 0, sec(6)); // Move to track 0, after existing clip
		edit.executeEditCommand(moveCommand);

		// Player should now have layer 1 (track 0 = layer 1)
		expect(player?.layer).toBe(1);
	});

	it("emits PlayerMovedBetweenTracks event on undo when moving clip back to original track", async () => {
		// Move clip from track 1 to track 0
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const moveCommand = new MoveClipCommand(1, 0, 0, sec(6));
		edit.executeEditCommand(moveCommand);

		// Spy on event emission after the first move
		const emitSpy = jest.spyOn(edit.getInternalEvents(), "emit");

		// Undo the move (MoveClipCommand.undo is async, wait for it)
		await edit.undo();
		await new Promise(resolve => {
			setTimeout(resolve, 0);
		});

		// Verify PlayerMovedBetweenTracks event was emitted again (clip moved back)
		expect(emitSpy).toHaveBeenCalledWith(
			InternalEvent.PlayerMovedBetweenTracks,
			expect.objectContaining({
				fromTrackIndex: 0,
				toTrackIndex: 1
			})
		);
	});
});

/**
 * AddTrackCommand Z-Index Regression Tests
 *
 * These tests verify that when a new track is inserted between existing tracks,
 * only clips AFTER the insertion point have their layers shifted.
 *
 * Bug: AddTrackCommand.execute() used `clip.layer >= this.trackIdx` which shifted
 * ALL clips including those at the insertion point. Since layer = trackIndex + 1,
 * Track 0 clips (layer=1) were incorrectly shifted when inserting at index 1.
 *
 * Fix: Changed condition to `clip.layer > this.trackIdx` so clips on tracks
 * BEFORE the insertion point are not affected.
 */
describe("AddTrackCommand Z-Index", () => {
	let edit: Edit;
	let mockCanvas: ReturnType<typeof createMockCanvas>;

	beforeEach(async () => {
		// Create edit with clips on two tracks
		// Track 0 (top): image clip
		// Track 1 (bottom): video clip
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "image", src: "https://example.com/image.jpg" } }]
					},
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "video", src: "https://example.com/video.mp4", transcode: false } }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});

		// Attach mock canvas so getContainer() works (Canvas now owns the viewport container)
		mockCanvas = createMockCanvas();
		edit.setCanvas(mockCanvas as unknown as Parameters<typeof edit.setCanvas>[0]);

		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	it("does not shift Track 0 layer when inserting at index 1", async () => {
		// Get initial layers
		const track0Player = edit.getPlayerClip(0, 0);
		const track1Player = edit.getPlayerClip(1, 0);

		expect(track0Player?.layer).toBe(1); // Track 0 = layer 1
		expect(track1Player?.layer).toBe(2); // Track 1 = layer 2

		// Insert new track at index 1 (between Track 0 and Track 1)
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const addTrackCommand = new AddTrackCommand(1);
		edit.executeEditCommand(addTrackCommand);

		// Track 0 should NOT be affected (layer stays 1)
		expect(track0Player?.layer).toBe(1);

		// Old Track 1 is now Track 2 (layer becomes 3)
		expect(track1Player?.layer).toBe(3);
	});

	it("updates track count when adding track", async () => {
		const initialTracks = edit.getTracks().length;

		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const addTrackCommand = new AddTrackCommand(1);
		edit.executeEditCommand(addTrackCommand);

		expect(edit.getTracks().length).toBe(initialTracks + 1);
	});

	it("document track count is restored on undo", async () => {
		const initialDocTracks = edit.getDocument()?.getTrackCount() ?? 0;

		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const addTrackCommand = new AddTrackCommand(1);
		edit.executeEditCommand(addTrackCommand);

		expect(edit.getDocument()?.getTrackCount()).toBe(initialDocTracks + 1);

		await edit.undo();

		// Document track count is restored (source of truth)
		expect(edit.getDocument()?.getTrackCount()).toBe(initialDocTracks);
	});

	it("restores layers correctly on undo", async () => {
		const track0Player = edit.getPlayerClip(0, 0);
		const track1Player = edit.getPlayerClip(1, 0);

		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const addTrackCommand = new AddTrackCommand(1);
		edit.executeEditCommand(addTrackCommand);

		// After add: Track 0 stays layer 1, old Track 1 becomes layer 3
		expect(track0Player?.layer).toBe(1);
		expect(track1Player?.layer).toBe(3);

		// Undo should restore original layers
		await edit.undo();

		expect(track0Player?.layer).toBe(1);
		expect(track1Player?.layer).toBe(2);
	});
});

/**
 * Output Settings Command Fail-Fast Tests
 *
 * Verifies that output settings commands throw on missing context
 * rather than silently failing (fail-fast principle).
 */
describe("Output Settings Commands fail-fast", () => {
	it("SetOutputSizeCommand throws when context is undefined", async () => {
		const { SetOutputSizeCommand } = await import("@core/commands/set-output-size-command");
		const cmd = new SetOutputSizeCommand(800, 600);
		expect(() => cmd.execute(undefined)).toThrow("requires context");
		expect(() => cmd.undo(undefined)).toThrow("requires context");
	});

	it("SetOutputFpsCommand throws when context is undefined", async () => {
		const { SetOutputFpsCommand } = await import("@core/commands/set-output-fps-command");
		const cmd = new SetOutputFpsCommand(24);
		expect(() => cmd.execute(undefined)).toThrow("requires context");
		expect(() => cmd.undo(undefined)).toThrow("requires context");
	});

	it("SetTimelineBackgroundCommand throws when context is undefined", async () => {
		const { SetTimelineBackgroundCommand } = await import("@core/commands/set-timeline-background-command");
		const cmd = new SetTimelineBackgroundCommand("#ff0000");
		expect(() => cmd.execute(undefined)).toThrow("requires context");
		expect(() => cmd.undo(undefined)).toThrow("requires context");
	});
});

describe("AttachLumaCommand", () => {
	let edit: Edit;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							// Content clip
							{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: 5 },
							// Image to be transformed to luma
							{ asset: { type: "image", src: "https://example.com/luma.png" }, start: 0, length: 3 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
	});

	it("attaches luma with single undo operation", async () => {
		const { AttachLumaCommand } = await import("@core/commands/attach-luma-command");

		// Initial state
		expect(edit.getClip(0, 1)?.asset?.type).toBe("image");

		// Attach luma
		const command = new AttachLumaCommand(0, 1, 0, 0);
		await edit.executeEditCommand(command);

		// Verify attachment
		const lumaClip = edit.getClip(0, 1);
		expect(lumaClip?.asset?.type).toBe("luma");
		expect(lumaClip?.start).toBe(0);
		expect(lumaClip?.length).toBe(5); // Synced to content

		// Single undo should reverse everything
		await edit.undo();

		// Verify restoration
		const restoredClip = edit.getClip(0, 1);
		expect(restoredClip?.asset?.type).toBe("image");
		expect(restoredClip?.start).toBe(0);
		expect(restoredClip?.length).toBe(3); // Original timing restored
	});

	it("establishes luma→content relationship", async () => {
		const { AttachLumaCommand } = await import("@core/commands/attach-luma-command");

		const contentPlayer = edit.getPlayerClip(0, 0);

		// Attach luma
		const command = new AttachLumaCommand(0, 1, 0, 0);
		await edit.executeEditCommand(command);

		// Get luma player after transformation
		const lumaPlayer = edit.getPlayerClip(0, 1);

		// Verify relationship exists
		if (lumaPlayer?.clipId && contentPlayer?.clipId) {
			const relationship = edit.getContentClipIdForLuma(lumaPlayer.clipId);
			expect(relationship).toBe(contentPlayer.clipId);
		} else {
			fail("Failed to get clip IDs");
		}
	});

	it("redo re-attaches correctly", async () => {
		const { AttachLumaCommand } = await import("@core/commands/attach-luma-command");

		// Attach
		const command = new AttachLumaCommand(0, 1, 0, 0);
		await edit.executeEditCommand(command);
		expect(edit.getClip(0, 1)?.asset?.type).toBe("luma");

		// Undo
		await edit.undo();
		expect(edit.getClip(0, 1)?.asset?.type).toBe("image");

		// Redo
		await edit.redo();
		const redoneClip = edit.getClip(0, 1);
		expect(redoneClip?.asset?.type).toBe("luma");
		expect(redoneClip?.start).toBe(0);
		expect(redoneClip?.length).toBe(5);
	});

	it("clears relationship on undo", async () => {
		const { AttachLumaCommand } = await import("@core/commands/attach-luma-command");

		// Attach
		const command = new AttachLumaCommand(0, 1, 0, 0);
		await edit.executeEditCommand(command);

		const lumaPlayer = edit.getPlayerClip(0, 1);
		const lumaClipId = lumaPlayer?.clipId;

		// Verify relationship exists
		if (lumaClipId) {
			expect(edit.getContentClipIdForLuma(lumaClipId)).toBeTruthy();
		}

		// Undo
		await edit.undo();

		// Verify relationship cleared (note: after undo, clipId changes back)
		const restoredPlayer = edit.getPlayerClip(0, 1);
		if (restoredPlayer?.clipId) {
			expect(edit.getContentClipIdForLuma(restoredPlayer.clipId)).toBeNull();
		}
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// AddTrackCommand with clips payload (atomic track + clips creation)
// ─────────────────────────────────────────────────────────────────────────────

describe("AddTrackCommand with clips payload", () => {
	let edit: Edit;
	let mockCanvas: ReturnType<typeof createMockCanvas>;

	const newClip = {
		start: 0,
		length: 3,
		fit: "contain" as const,
		asset: { type: "image" as const, src: "https://example.com/new.jpg" }
	};

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "image", src: "https://example.com/image.jpg" } }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});

		mockCanvas = createMockCanvas();
		edit.setCanvas(mockCanvas as unknown as Parameters<typeof edit.setCanvas>[0]);

		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	it("creates a new track at the insertion index with all its clips in one atomic command", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const trackCountBefore = edit.getTracks().length;

		const command = new AddTrackCommand(0, { clips: [newClip] } as unknown as ConstructorParameters<typeof AddTrackCommand>[1]);
		await edit.executeEditCommand(command);

		const tracks = edit.getTracks();
		expect(tracks.length).toBe(trackCountBefore + 1);
		expect(tracks[0].length).toBe(1);
	});

	it("a single undo step removes the entire new track and its clips", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const trackCountBefore = edit.getTracks().length;
		const originalClipCount = edit.getTracks()[0].length;

		const command = new AddTrackCommand(0, { clips: [newClip] } as unknown as ConstructorParameters<typeof AddTrackCommand>[1]);
		await edit.executeEditCommand(command);

		await edit.undo();

		const tracks = edit.getTracks();
		expect(tracks.length).toBe(trackCountBefore);
		expect(tracks[0].length).toBe(originalClipCount);
	});

	it("a single undo step removes a multi-clip new track atomically", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const trackCountBefore = edit.getTracks().length;

		const multiClipTrack = {
			clips: [
				{ start: 0, length: 3, fit: "contain", asset: { type: "image", src: "https://example.com/a.jpg" } },
				{ start: 3, length: 2, fit: "contain", asset: { type: "image", src: "https://example.com/b.jpg" } },
				{ start: 5, length: 4, fit: "contain", asset: { type: "image", src: "https://example.com/c.jpg" } }
			]
		};
		const command = new AddTrackCommand(0, multiClipTrack as unknown as ConstructorParameters<typeof AddTrackCommand>[1]);
		await edit.executeEditCommand(command);
		expect(edit.getTracks()[0].length).toBe(3);

		await edit.undo();

		// The whole track plus all 3 clips gone in one undo step — no stranded empty track.
		expect(edit.getTracks().length).toBe(trackCountBefore);
	});

	it("redo restores the track and all its clips atomically", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const trackCountBefore = edit.getTracks().length;

		const command = new AddTrackCommand(0, { clips: [newClip] } as unknown as ConstructorParameters<typeof AddTrackCommand>[1]);
		await edit.executeEditCommand(command);
		await edit.undo();
		await edit.redo();

		const tracks = edit.getTracks();
		expect(tracks.length).toBe(trackCountBefore + 1);
		expect(tracks[0].length).toBe(1);
	});

	it("creates an empty track when no payload is provided (legacy behaviour preserved)", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");
		const trackCountBefore = edit.getTracks().length;

		await edit.executeEditCommand(new AddTrackCommand(0));

		expect(edit.getTracks().length).toBe(trackCountBefore + 1);
		// New top track is empty.
		expect(edit.getTracks()[0].length).toBe(0);
	});

	it("does NOT mutate the caller's input track or its clips", async () => {
		const { AddTrackCommand } = await import("@core/commands/add-track-command");

		const inputClip = { ...newClip };
		const inputTrack = { clips: [inputClip] };

		await edit.executeEditCommand(new AddTrackCommand(0, inputTrack as unknown as ConstructorParameters<typeof AddTrackCommand>[1]));

		// The caller's clip object must be untouched — no `id` field added on it.
		expect((inputClip as { id?: string }).id).toBeUndefined();
		// The caller's track.clips array must contain the same reference.
		expect(inputTrack.clips[0]).toBe(inputClip);
	});
});

// ─────────────────────────────────────────────────────────────────────────────
// AddTracksCommand (atomic multi-track compound)
// ─────────────────────────────────────────────────────────────────────────────

describe("AddTracksCommand", () => {
	let edit: Edit;
	let mockCanvas: ReturnType<typeof createMockCanvas>;

	const trackA = {
		clips: [{ start: 0, length: 5, fit: "cover" as const, asset: { type: "image" as const, src: "https://example.com/a.jpg" } }]
	};
	const trackB = {
		clips: [{ start: 0, length: 3, fit: "cover" as const, asset: { type: "image" as const, src: "https://example.com/b.jpg" } }]
	};

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ start: 0, length: 5, fit: "cover", asset: { type: "image", src: "https://example.com/image.jpg" } }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});

		mockCanvas = createMockCanvas();
		edit.setCanvas(mockCanvas as unknown as Parameters<typeof edit.setCanvas>[0]);

		await edit.load();
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	it("inserts every track in source order", async () => {
		const { AddTracksCommand } = await import("@core/commands/add-tracks-command");
		const trackCountBefore = edit.getTracks().length;

		await edit.executeEditCommand(new AddTracksCommand(0, [trackA, trackB] as unknown as ConstructorParameters<typeof AddTracksCommand>[1]));

		const tracks = edit.getTracks();
		expect(tracks.length).toBe(trackCountBefore + 2);
		// Source order preserved: trackA at 0, trackB at 1.
		expect((tracks[0][0].clipConfiguration.asset as { src?: string }).src).toBe("https://example.com/a.jpg");
		expect((tracks[1][0].clipConfiguration.asset as { src?: string }).src).toBe("https://example.com/b.jpg");
	});

	it("a single undo step removes EVERY inserted track atomically", async () => {
		const { AddTracksCommand } = await import("@core/commands/add-tracks-command");
		const trackCountBefore = edit.getTracks().length;

		await edit.executeEditCommand(new AddTracksCommand(0, [trackA, trackB] as unknown as ConstructorParameters<typeof AddTracksCommand>[1]));
		expect(edit.getTracks().length).toBe(trackCountBefore + 2);

		// One undo — all pasted tracks gone.
		await edit.undo();

		expect(edit.getTracks().length).toBe(trackCountBefore);
	});

	it("redo restores all inserted tracks atomically", async () => {
		const { AddTracksCommand } = await import("@core/commands/add-tracks-command");
		const trackCountBefore = edit.getTracks().length;

		await edit.executeEditCommand(new AddTracksCommand(0, [trackA, trackB] as unknown as ConstructorParameters<typeof AddTracksCommand>[1]));
		await edit.undo();
		await edit.redo();

		expect(edit.getTracks().length).toBe(trackCountBefore + 2);
	});

	it("handles a single-track input (length 1) as one atomic insertion", async () => {
		const { AddTracksCommand } = await import("@core/commands/add-tracks-command");
		const trackCountBefore = edit.getTracks().length;

		await edit.executeEditCommand(new AddTracksCommand(0, [trackA] as unknown as ConstructorParameters<typeof AddTracksCommand>[1]));
		expect(edit.getTracks().length).toBe(trackCountBefore + 1);

		await edit.undo();
		expect(edit.getTracks().length).toBe(trackCountBefore);
	});

	it("preserves multi-clip tracks atomically (one undo removes track + all its clips)", async () => {
		const { AddTracksCommand } = await import("@core/commands/add-tracks-command");
		const trackCountBefore = edit.getTracks().length;

		const multiClipTrack = {
			clips: [
				{ start: 0, length: 2, fit: "cover" as const, asset: { type: "image" as const, src: "https://example.com/c1.jpg" } },
				{ start: 2, length: 2, fit: "cover" as const, asset: { type: "image" as const, src: "https://example.com/c2.jpg" } },
				{ start: 4, length: 2, fit: "cover" as const, asset: { type: "image" as const, src: "https://example.com/c3.jpg" } }
			]
		};

		await edit.executeEditCommand(new AddTracksCommand(0, [multiClipTrack] as unknown as ConstructorParameters<typeof AddTracksCommand>[1]));
		expect(edit.getTracks()[0].length).toBe(3);

		await edit.undo();
		expect(edit.getTracks().length).toBe(trackCountBefore);
	});
});

/**
 * Canvas double-click intent detection.
 *
 * Rules under test (see Edit.setupIntentListeners):
 *  - First click on an unselected clip selects it; does not start the dblclick timer.
 *  - Two clicks on an already-selected clip within DoubleClickThresholdMs emit CanvasClipDoubleClicked.
 *  - Two clicks on an already-selected clip outside the threshold do not.
 *  - Clicking the background between clicks clears the timer.
 */
describe("Edit canvas dblclick intent", () => {
	let edit: Edit;
	let events: EventEmitter;
	let nowSpy: jest.SpyInstance;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1 },
							{ asset: { type: "image", src: "https://example.com/b.jpg" }, start: 1, length: 1 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		events = edit.getInternalEvents();
		nowSpy = jest.spyOn(performance, "now");
	});

	afterEach(() => {
		nowSpy.mockRestore();
		edit.dispose();
	});

	it("does not emit dblclick when first selecting a clip", () => {
		const playerA = edit.getPlayerClip(0, 0);
		if (!playerA) throw new Error("playerA missing");

		const dblclickFired = jest.fn();
		events.on(InternalEvent.CanvasClipDoubleClicked, dblclickFired);

		nowSpy.mockReturnValue(1000);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA });
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA });

		expect(dblclickFired).not.toHaveBeenCalled();
	});

	it("emits dblclick on two clicks of an already-selected clip within threshold", () => {
		const playerA = edit.getPlayerClip(0, 0);
		if (!playerA) throw new Error("playerA missing");

		const dblclickFired = jest.fn();
		events.on(InternalEvent.CanvasClipDoubleClicked, dblclickFired);

		// Initial selection — does not start the timer.
		nowSpy.mockReturnValue(1000);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA });

		// First click after selection — starts the timer.
		nowSpy.mockReturnValue(1100);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA });

		// Second click within 500ms — dblclick.
		nowSpy.mockReturnValue(1400);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA });

		expect(dblclickFired).toHaveBeenCalledTimes(1);
		expect(dblclickFired).toHaveBeenCalledWith({ player: playerA });
	});

	it("does not emit dblclick when the two clicks straddle the threshold", () => {
		const playerA = edit.getPlayerClip(0, 0);
		if (!playerA) throw new Error("playerA missing");

		const dblclickFired = jest.fn();
		events.on(InternalEvent.CanvasClipDoubleClicked, dblclickFired);

		nowSpy.mockReturnValue(1000);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // selects
		nowSpy.mockReturnValue(1100);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // arms timer
		nowSpy.mockReturnValue(1700);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // 600ms later — too slow

		expect(dblclickFired).not.toHaveBeenCalled();
	});

	it("does not emit dblclick when selection switches between clicks", () => {
		const playerA = edit.getPlayerClip(0, 0);
		const playerB = edit.getPlayerClip(0, 1);
		if (!playerA || !playerB) throw new Error("players missing");

		const dblclickFired = jest.fn();
		events.on(InternalEvent.CanvasClipDoubleClicked, dblclickFired);

		nowSpy.mockReturnValue(1000);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // selects A
		nowSpy.mockReturnValue(1100);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // arms timer on A
		nowSpy.mockReturnValue(1150);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerB }); // selects B — clears timer
		nowSpy.mockReturnValue(1200);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerB }); // arms timer on B (first after select)

		expect(dblclickFired).not.toHaveBeenCalled();
	});

	it("clears the dblclick timer when the background is clicked", () => {
		const playerA = edit.getPlayerClip(0, 0);
		if (!playerA) throw new Error("playerA missing");

		const dblclickFired = jest.fn();
		events.on(InternalEvent.CanvasClipDoubleClicked, dblclickFired);

		nowSpy.mockReturnValue(1000);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // selects
		nowSpy.mockReturnValue(1100);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // arms
		events.emit(InternalEvent.CanvasBackgroundClicked); // clears selection AND timer
		nowSpy.mockReturnValue(1150);
		events.emit(InternalEvent.CanvasClipClicked, { player: playerA }); // first click on (now unselected) — selects, no dblclick

		expect(dblclickFired).not.toHaveBeenCalled();
	});
});

/**
 * SelectionHandles fall-through dismiss.
 *
 * The selection outline has an expanded hitArea (rotation-zone margin) that absorbs
 * clicks the user perceives as "outside the clip". Pixi may also route the click
 * straight to the stage if no descendant catches it. In both cases, the user means
 * "dismiss" — SelectionHandles forwards an InternalEvent.CanvasBackgroundClicked
 * so the existing clear-selection cascade runs.
 */
describe("SelectionHandles fall-through dismiss", () => {
	// Import lazily so the pixi.js mock is in effect before SelectionHandles' module load.
	// eslint-disable-next-line @typescript-eslint/no-require-imports -- jest pixi mock setup
	const { SelectionHandles } = require("@core/ui/selection-handles") as typeof import("@core/ui/selection-handles");
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { Pointer } = require("@inputs/pointer") as typeof import("@inputs/pointer");

	let edit: Edit;
	let handles: InstanceType<typeof SelectionHandles>;
	let outline: object;
	let fakeStage: object;
	let unrelatedContainer: object;
	let emitSpy: jest.SpyInstance;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 1, width: 100, height: 100 }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();

		const player = edit.getPlayerClip(0, 0);
		if (!player) throw new Error("player missing");

		handles = new SelectionHandles(edit);
		// Reach into private fields for surgical testing; the public API requires a full
		// Pixi Application mount which is overkill for verifying one branch of onPointerDown.
		const handlesAny = handles as unknown as { outline: object; app: { stage: object }; selectedPlayer: typeof player };
		outline = handlesAny.outline;
		fakeStage = { __label: "stage" };
		handlesAny.app = { stage: fakeStage };
		handlesAny.selectedPlayer = player;
		unrelatedContainer = { __label: "unrelated" };

		emitSpy = jest.spyOn(edit.getInternalEvents(), "emit");
	});

	afterEach(() => {
		edit.dispose();
		jest.clearAllMocks();
	});

	function fireFallThroughClick(target: object): void {
		const event = {
			button: Pointer.ButtonLeftClick,
			target,
			globalX: -1000,
			globalY: -1000,
			getLocalPosition: () => ({ x: -1000, y: -1000 })
		};
		// onPointerDown is private; invoke via bracket access for the test.
		(handles as unknown as { onPointerDown: (e: unknown) => void }).onPointerDown(event);
	}

	it("restores the original enum token when undoing a canvas resize", async () => {
		const config = edit.getEdit();
		config.merge = [{ find: "FIT", replace: "cover" }];
		config.timeline.tracks[0].clips[0].fit = "{{ FIT }}" as never;
		await edit.loadEdit(config);
		const clipId = edit.getClipId(0, 0);
		if (!clipId) throw new Error("clip missing");

		const drag = handles as unknown as {
			selectedPlayer: ReturnType<Edit["getPlayerClip"]>;
			selectedClipId: string;
			initialClipConfiguration: ResolvedClip;
			commit: (initial: ResolvedClip, moved: { width: number }, resized: boolean) => void;
		};
		drag.selectedClipId = clipId;
		drag.selectedPlayer = edit.getPlayerClip(0, 0);
		expect(edit.getResolvedClip(0, 0)?.fit).toBe("cover");
		fireFallThroughClick(unrelatedContainer);
		edit.updateClipInDocument(clipId, { width: 200 });
		drag.commit(drag.initialClipConfiguration, { width: 200 }, true);
		expect(edit.getDocumentClip(0, 0)).toMatchObject({ width: 200, fit: "contain" });
		const saved = () => edit.getEdit().timeline.tracks[0].clips[0];
		expect(saved().fit).toBe("contain");

		await edit.undo();
		expect(edit.getDocumentClip(0, 0)).toMatchObject({ width: 100, fit: "{{ FIT }}" });
		expect(saved()).toMatchObject({ width: 100, fit: "{{ FIT }}" });
		expect(edit.getResolvedClip(0, 0)?.fit).toBe("cover");
		await edit.redo();
		expect(saved()).toMatchObject({ width: 200, fit: "contain" });
	});

	function backgroundEmits(): unknown[] {
		return emitSpy.mock.calls.filter(call => call[0] === InternalEvent.CanvasBackgroundClicked);
	}

	it("emits CanvasBackgroundClicked when the outline absorbs a click outside any gesture zone", () => {
		fireFallThroughClick(outline);
		expect(backgroundEmits()).toHaveLength(1);
	});

	it("emits CanvasBackgroundClicked when the click target is the stage (no descendant caught it)", () => {
		fireFallThroughClick(fakeStage);
		expect(backgroundEmits()).toHaveLength(1);
	});

	it("does not emit dismiss when the target is an unrelated container", () => {
		fireFallThroughClick(unrelatedContainer);
		expect(backgroundEmits()).toHaveLength(0);
	});

	it("does not start move or resize gestures that would flatten keyframed offsets", () => {
		const player = edit.getPlayerClip(0, 0)!;
		player.clipConfiguration.offset = {
			x: [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" }],
			y: 0
		};
		const event = { getLocalPosition: jest.fn() };
		const guardedHandles = handles as unknown as {
			startDrag: (value: unknown) => void;
			startCornerResize: (value: unknown, corner: "topLeft") => void;
			startEdgeResize: (value: unknown, edge: "left") => void;
			isDragging: boolean;
			scaleDirection: string | null;
			edgeDragDirection: string | null;
		};

		guardedHandles.startDrag(event);
		guardedHandles.startCornerResize(event, "topLeft");
		guardedHandles.startEdgeResize(event, "left");

		expect(event.getLocalPosition).not.toHaveBeenCalled();
		expect(guardedHandles.isDragging).toBe(false);
		expect(guardedHandles.scaleDirection).toBeNull();
		expect(guardedHandles.edgeDragDirection).toBeNull();
	});

	it("does not start rotation when its angle is keyframed", () => {
		const player = edit.getPlayerClip(0, 0)!;
		player.clipConfiguration.transform = {
			rotate: { angle: [{ from: 0, to: 90, start: 0, length: 1, interpolation: "linear" }] }
		};
		const guardedHandles = handles as unknown as {
			startRotation: (event: unknown, corner: "topLeft") => void;
			isRotating: boolean;
		};

		guardedHandles.startRotation({ globalX: 0, globalY: 0 }, "topLeft");

		expect(guardedHandles.isRotating).toBe(false);
	});
});

describe("Keyboard movement keyframe safety", () => {
	it("does not replace keyframed offsets with a scalar nudge", () => {
		const calculateMoveOffset = jest.fn();
		const setUpdatedClip = jest.fn();
		const fakeEdit = {
			getSelectedClipInfo: () => ({ player: { calculateMoveOffset }, trackIndex: 0, clipIndex: 0 }),
			getResolvedClip: () => ({
				offset: { x: [{ from: 0, to: 1, start: 0, length: 1, interpolation: "linear" }], y: 0 }
			}),
			setUpdatedClip
		} as unknown as Edit;

		Edit.prototype.moveSelectedClip.call(fakeEdit, 1, 0);

		expect(calculateMoveOffset).not.toHaveBeenCalled();
		expect(setUpdatedClip).not.toHaveBeenCalled();
	});
});

describe("commitClipUpdate validation", () => {
	let edit: Edit;
	let warnSpy: jest.SpyInstance;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 1 }]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
		warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
	});

	afterEach(() => {
		warnSpy.mockRestore();
		edit.dispose();
		jest.clearAllMocks();
	});

	it("skips history commit when media asset src is empty (no ZodError)", () => {
		const resolved = edit.getResolvedClip(0, 0);
		expect(resolved).toBeTruthy();
		const clipId = resolved!.id;
		const initial = structuredClone(resolved!) as typeof resolved & { id: string };
		const finalConfig = structuredClone(resolved!) as typeof resolved & {
			id: string;
			fit?: string;
			asset: { type: string; src: string };
		};
		finalConfig.asset.src = "";
		finalConfig.fit = "contain";

		expect(() => edit.commitClipUpdate(clipId, initial!, finalConfig!)).not.toThrow();

		const { history, index } = getCommandState(edit);
		expect(history).toHaveLength(0);
		expect(index).toBe(-1);
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("skipping invalid clip"), expect.anything());
	});

	it("commits valid fit updates to history", () => {
		const resolved = edit.getResolvedClip(0, 0);
		expect(resolved).toBeTruthy();
		const clipId = resolved!.id;
		const initial = structuredClone(resolved!);
		const finalConfig = structuredClone(resolved!) as typeof resolved & { fit?: string };
		finalConfig!.fit = "contain";

		expect(() => edit.commitClipUpdate(clipId, initial!, finalConfig!)).not.toThrow();

		const { history, index } = getCommandState(edit);
		expect(history).toHaveLength(1);
		expect(index).toBe(0);
	});
});

describe("TrimClipStartCommand", () => {
	let edit: Edit;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "video", src: "https://example.com/video.mp4", trim: 0.5 }, start: 1, length: 4 },
							{ asset: { type: "luma", src: "https://example.com/luma.mp4" }, start: 1, length: 4 }
						]
					},
					{ clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 1, length: 4 }] }
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	// Equal starts leave the content/luma order on the track unspecified
	const clipOfType = (type: string) => [0, 1].map(i => edit.getClip(0, i)).find(clip => clip?.asset?.type === type);

	it("cuts the clip and its luma as one undo step", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		const historyBefore = getCommandState(edit).history.length;

		await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 0, clipIndex: 0, trim: 1.5 }], sec(2), sec(3)));

		expect(getCommandState(edit).history).toHaveLength(historyBefore + 1);
		expect(clipOfType("video")).toMatchObject({ start: 2, length: 3, asset: { trim: 1.5 } });
		expect(clipOfType("luma")).toMatchObject({ start: 2, length: 3, asset: { trim: 1 } });

		await edit.undo();
		expect(clipOfType("video")).toMatchObject({ start: 1, length: 4, asset: { trim: 0.5 } });
		expect(clipOfType("luma")).toMatchObject({ start: 1, length: 4 });
		expect(clipOfType("luma")?.asset).not.toHaveProperty("trim");

		await edit.redo();
		expect(clipOfType("video")).toMatchObject({ start: 2, length: 3, asset: { trim: 1.5 } });
		expect(clipOfType("luma")).toMatchObject({ start: 2, length: 3, asset: { trim: 1 } });
	});

	it("leaves an image without a trim", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		expect(edit.getPlayerClip(1, 0)?.getStartTrim(1)).toBeNull();

		await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 1, clipIndex: 0 }], sec(2), sec(3)));

		expect(edit.getClip(1, 0)).toMatchObject({ start: 2, length: 3 });
		expect(edit.getClip(1, 0)?.asset).not.toHaveProperty("trim");
	});

	it("reports both errors when a failed trim can't be rolled back", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const { ResizeClipCommand } = await import("@core/commands/resize-clip-command");
		jest.spyOn(ResizeClipCommand.prototype, "execute").mockImplementation(() => {
			throw new Error("resize failed");
		});
		jest.spyOn(MoveClipCommand.prototype, "undo").mockRejectedValue(new Error("undo failed"));

		const trim = edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 1, clipIndex: 0 }], sec(2), sec(3)));

		await expect(trim).rejects.toThrow(/resize failed.*undo failed/);
	});

	it("records nothing when no step applies", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const { ResizeClipCommand } = await import("@core/commands/resize-clip-command");
		jest.spyOn(MoveClipCommand.prototype, "execute").mockReturnValue(CommandNoop("unchanged"));
		jest.spyOn(ResizeClipCommand.prototype, "execute").mockReturnValue(CommandNoop("unchanged"));
		const historyBefore = getCommandState(edit).history.length;

		const result = await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 1, clipIndex: 0 }], sec(2), sec(3)));

		expect(result.status).toBe("noop");
		expect(getCommandState(edit).history).toHaveLength(historyBefore);
	});

	it("disposes its steps", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const dispose = jest.spyOn(MoveClipCommand.prototype, "dispose");
		const command = new TrimClipStartCommand([{ trackIndex: 1, clipIndex: 0 }], sec(2), sec(3));
		await edit.executeEditCommand(command);

		command.dispose();

		expect(dispose).toHaveBeenCalled();
	});
});

describe("an auto-length clip", () => {
	let edit: Edit;

	beforeEach(async () => {
		// Node can't probe media; every source here lasts 20 s
		jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(20);
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "video", src: "https://example.com/video.mp4", trim: 2 }, start: 0, length: "auto" },
							{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: "auto", length: 2 }
						]
					},
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 2 },
							{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 4, length: 2 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	it("loads the clip after it where its media ends", () => {
		expect(edit.getPlayerClip(0, 1)!.getStart()).toBe(18);
		expect(edit.totalDuration).toBe(20);
	});

	it.each([
		["moved", (e: Edit) => e.moveClipById(e.getClipId(1, 0)!, 1, sec(1))],
		[
			"trimmed",
			async (e: Edit) => {
				const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
				return e.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 1, clipIndex: 0 }], sec(1), sec(1)));
			}
		],
		["deleted", (e: Edit) => e.deleteClip(1, 0)],
		["updated", (e: Edit) => e.updateClip(1, 0, { opacity: 0.5 })]
	])("keeps its media's length when another clip is %s", async (_, change) => {
		expect(edit.getPlayerClip(0, 0)!.getLength()).toBe(18);

		await change(edit);

		expect(edit.getPlayerClip(0, 0)!.getLength()).toBe(18);
		expect(edit.getResolvedClip(0, 0)!.length).toBe(18);
	});

	it("announces a load once and records no history", async () => {
		const loaded = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4" }, start: 0, length: "auto" }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		const sources: string[] = [];
		loaded.events.on("edit:changed", ({ source }) => sources.push(source));

		await loaded.load();

		expect(sources).toEqual(["load"]);
		expect(getCommandState(loaded).history).toHaveLength(0);
		loaded.dispose();
	});

	it("loads its matte at its media's length", async () => {
		const loaded = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "video", src: "https://example.com/video.mp4", trim: 2 }, start: 0, length: "auto" },
							{ asset: { type: "luma", src: "https://example.com/luma.mp4" }, start: 0, length: 18 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});

		await loaded.load();

		expect(loaded.getDocument()!.getClip(0, 1)!.length).toBe(18);
		loaded.dispose();
	});
});

describe("an auto-length clip added after load", () => {
	const src = "https://example.com/added.mp4";
	let edit: Edit;
	let reportedDuration: jest.SpyInstance;

	beforeEach(async () => {
		// Node can't load media; every video here loads and reports 20 s
		const { VideoPlayer } = await import("@canvas/players/video-player");
		jest.spyOn(VideoPlayer.prototype, "load").mockResolvedValue();
		reportedDuration = jest.spyOn(VideoPlayer.prototype, "getSourceDuration").mockReturnValue(20);
		edit = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "image", src: "https://example.com/image.jpg" }, start: 0, length: 2 }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	it("takes its media's length once its player has loaded", async () => {
		const sources: string[] = [];
		edit.events.on("edit:changed", ({ source }) => sources.push(source));
		const timelineUpdated = jest.fn();
		edit.events.on("timeline:updated", timelineUpdated);

		await edit.addTrack(0, { clips: [{ asset: { type: "video", src, trim: 2 }, start: 0, length: "auto" }] });
		await edit.whenSettled();

		expect(edit.getPlayerClip(0, 0)!.getLength()).toBe(18);
		expect(edit.getResolvedClip(0, 0)!.length).toBe(18);
		expect(edit.totalDuration).toBe(18);
		expect(timelineUpdated).toHaveBeenCalled();
		expect(edit.getDocumentClip(0, 0)!.length).toBe("auto");
		expect(getCommandState(edit).history).toHaveLength(1);
		expect(sources).toEqual(["addTrack"]);
	});

	it("gives a second clip on its src that length straight away", async () => {
		await edit.addTrack(0, { clips: [{ asset: { type: "video", src, trim: 2 }, start: 0, length: "auto" }] });
		await edit.whenSettled();
		reportedDuration.mockReturnValue(null);

		await edit.addClip(0, { asset: { type: "video", src }, start: 20, length: "auto" });

		expect(edit.getPlayerClip(0, 1)!.getLength()).toBe(20);
	});

	it("stays at the placeholder when its player reports no duration", async () => {
		reportedDuration.mockReturnValue(null);

		await edit.addClip(0, { asset: { type: "video", src }, start: 2, length: "auto" });
		await edit.whenSettled();

		expect(edit.getPlayerClip(0, 1)!.getLength()).toBe(3);
	});

	it("takes a length its player reported on load without probing, and resolves once", async () => {
		const probe = jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(null);
		const loaded = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "video", src, trim: 2 }, start: 0, length: "auto" }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		let updates = 0;
		loaded.events.on("timeline:updated", () => {
			updates += 1;
		});

		await loaded.load();

		expect(loaded.getPlayerClip(0, 0)!.getLength()).toBe(18);
		expect(probe).not.toHaveBeenCalled();
		expect(updates).toBe(1);
		loaded.dispose();
	});
});

describe("undoing a trim of an auto-length clip", () => {
	let edit: Edit;

	beforeEach(async () => {
		// Node can't probe media; every source here lasts 20 s
		jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(20);
		edit = new Edit({
			timeline: {
				tracks: [{ clips: [{ asset: { type: "video", src: "https://example.com/video.mp4", trim: 2 }, start: 5, length: "auto" }] }]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	const timing = (): number[] => [edit.getPlayerClip(0, 0)!.getStart(), edit.getPlayerClip(0, 0)!.getLength()];

	it("restores the measured length after a start-handle trim", async () => {
		const { TrimClipStartCommand } = await import("@core/commands/trim-clip-start-command");
		await edit.executeEditCommand(new TrimClipStartCommand([{ trackIndex: 0, clipIndex: 0, trim: 5 }], sec(8), sec(15)));
		expect(timing()).toEqual([8, 15]);

		await edit.undo();

		expect(timing()).toEqual([5, 18]);
		expect(edit.totalDuration).toBe(23);
	});

	it("restores the measured length after an end-handle trim", async () => {
		const { ResizeClipCommand } = await import("@core/commands/resize-clip-command");
		await edit.executeEditCommand(new ResizeClipCommand(0, 0, sec(4)));
		expect(timing()).toEqual([5, 4]);

		await edit.undo();

		expect(timing()).toEqual([5, 18]);
		expect(edit.totalDuration).toBe(23);
	});
});

describe("Edit.load with lumas", () => {
	const photo = { asset: { type: "image", src: "https://example.com/photo.jpg" }, start: 5, length: 3.583 } as Clip;
	const luma = (start: number, length: number) => ({ asset: { type: "luma", src: "https://example.com/wipe.mp4" }, start, length }) as Clip;

	async function load(clips: Clip[]) {
		const edit = new Edit({ timeline: { tracks: [{ clips }] }, output: { size: { width: 1920, height: 1080 }, format: "mp4", fps: 25 } });
		await edit.load();
		const id = (index: number) => edit.getDocument()!.getClipId(0, index)!;
		const timings = edit.getEdit().timeline.tracks[0].clips.map(({ start, length }) => [start, length]);
		const masked = clips.map((_, index) => edit.getContentClipIdForLuma(id(index)) === id(0));
		edit.dispose();
		return { timings, masked };
	}

	it("keeps lumas that cover part of a clip at their own times, paired with it", async () => {
		const { timings, masked } = await load([photo, luma(5, 0.5), luma(8.083, 0.5)]);

		expect(timings).toEqual([
			[5, 3.583],
			[5, 0.5],
			[8.083, 0.5]
		]);
		expect(masked).toEqual([false, true, true]);
	});

	it("snaps a luma within a frame of its clip's start and end onto it", async () => {
		const { timings } = await load([photo, luma(5.001, 3.58)]);

		expect(timings[1]).toEqual([5, 3.583]);
	});

	it("keeps a luma that starts with its clip but ends a frame or more early", async () => {
		const { timings } = await load([photo, luma(5, 3.5)]);

		expect(timings[1]).toEqual([5, 3.5]);
	});
});

describe("Edit.trimClipToPlayhead", () => {
	let edit: Edit;

	const VIDEO = "https://example.com/video.mp4";
	const CONTENT = "https://example.com/content.mp4";
	const MATTE = "https://example.com/matte.mp4";
	const FIRST_MATTE = "https://example.com/first-matte.mp4";

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{ clips: [{ asset: { type: "video", src: VIDEO, trim: 1 }, start: 2, length: 6 }] },
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/first.jpg" }, start: 0, length: 2 },
							{ asset: { type: "luma", src: FIRST_MATTE }, start: 0, length: 2 },
							{ asset: { type: "video", src: CONTENT, trim: 1 }, start: 4, length: 6 },
							{ asset: { type: "luma", src: MATTE }, start: 4, length: 6 }
						]
					},
					{ clips: [{ asset: { type: "image", src: "https://example.com/lead.jpg" }, start: 0, length: 4, alias: "lead" }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/follower.jpg" }, start: 0, length: "alias://lead" }] }
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	const historyLength = (): number => getCommandState(edit).history.length;
	const snapshot = (): string => JSON.stringify(edit.getDocument()!.toJSON({ includeIds: true }));
	const clipWith = (src: string): Clip =>
		edit
			.getDocument()!
			.getTracks()
			.flatMap(track => track.clips)
			.find(clip => (clip.asset as { src?: string }).src === src)!;

	it("trims the start of a clip with its own matte, not the first matte on the track, and keeps the clip selected", async () => {
		edit.selectClip(1, 2);
		edit.playbackTime = 6;
		const before = historyLength();
		const untouched = JSON.stringify(clipWith(FIRST_MATTE));

		await edit.trimClipToPlayhead(1, 2, "start");

		expect(historyLength()).toBe(before + 1);
		expect(clipWith(CONTENT)).toMatchObject({ start: 6, length: 4, asset: { trim: 3 } });
		expect(clipWith(MATTE)).toMatchObject({ start: 6, length: 4, asset: { trim: 2 } });
		expect(JSON.stringify(clipWith(FIRST_MATTE))).toBe(untouched);
		const selected = edit.getSelectedClipInfo()!;
		expect(edit.getClip(selected.trackIndex, selected.clipIndex)?.asset).toMatchObject({ src: CONTENT });

		await edit.undo();
		expect(clipWith(CONTENT)).toMatchObject({ start: 4, length: 6, asset: { trim: 1 } });
		expect(clipWith(MATTE)).toMatchObject({ start: 4, length: 6 });
		expect(clipWith(MATTE).asset).not.toHaveProperty("trim");
	});

	describe("a clip and its matte", () => {
		const orders = ["content first", "matte first"];

		// Replaces the shared edit with one track holding the pair; resolves with the content clip's index
		const loadPair = async (order: string): Promise<number> => {
			const content = { asset: { type: "image", src: "https://example.com/content.jpg" }, start: 40, length: 6 } as Clip;
			const matte = { asset: { type: "luma", src: MATTE }, start: 40, length: 6 } as Clip;
			edit.dispose();
			edit = new Edit({
				timeline: { tracks: [{ clips: order === "content first" ? [content, matte] : [matte, content] }] },
				output: { size: { width: 1920, height: 1080 }, format: "mp4" }
			});
			await edit.load();
			edit.playbackTime = 43;
			return order === "content first" ? 0 : 1;
		};

		it.each(orders)("leaves the clip, not its matte, selected after a start trim is undone (%s)", async order => {
			const index = await loadPair(order);
			edit.selectClip(0, index);
			await edit.trimClipToPlayhead(0, index, "start");

			await edit.undo();

			const selected = edit.getSelectedClipInfo()!;
			expect(edit.getClip(selected.trackIndex, selected.clipIndex)?.asset?.type).toBe("image");
		});

		it.each(orders)("undoes a start trim and an earlier edit back to the original document (%s)", async order => {
			const index = await loadPair(order);
			const before = snapshot();
			const id = edit.getDocument()!.getClipId(0, index)!;
			const config = () => ({ ...structuredClone(edit.getDocument()!.getClipById(id)!.clip), id }) as ResolvedClip;
			const initial = config();
			edit.updateClipInDocument(id, { scale: 0.5 });
			edit.resolveClip(id);
			edit.commitClipUpdate(id, initial, config());
			await edit.trimClipToPlayhead(0, index, "start");

			await edit.undo();
			await edit.undo();

			expect(snapshot()).toBe(before);
		});
	});

	it("trims the end of a clip with its matte as one step, and redoes it", async () => {
		edit.playbackTime = 7;
		const before = historyLength();
		const untouched = JSON.stringify(clipWith(FIRST_MATTE));

		await edit.trimClipToPlayhead(1, 2, "end");

		expect(historyLength()).toBe(before + 1);
		expect(clipWith(CONTENT)).toMatchObject({ start: 4, length: 3 });
		expect(clipWith(MATTE)).toMatchObject({ start: 4, length: 3 });
		expect(JSON.stringify(clipWith(FIRST_MATTE))).toBe(untouched);

		await edit.undo();
		expect(clipWith(CONTENT)).toMatchObject({ start: 4, length: 6 });
		expect(clipWith(MATTE)).toMatchObject({ start: 4, length: 6 });

		await edit.redo();
		expect(clipWith(CONTENT)).toMatchObject({ start: 4, length: 3 });
		expect(clipWith(MATTE)).toMatchObject({ start: 4, length: 3 });
	});

	it("rolls the clip back when its matte can't be trimmed", async () => {
		const { ResizeClipCommand } = await import("@core/commands/resize-clip-command");
		const { execute } = ResizeClipCommand.prototype;
		let calls = 0;
		jest.spyOn(ResizeClipCommand.prototype, "execute").mockImplementation(function run(this: InstanceType<typeof ResizeClipCommand>, context) {
			calls += 1;
			if (calls === 2) throw new Error("matte failed");
			return execute.call(this, context);
		});
		edit.playbackTime = 7;
		const before = snapshot();
		const history = historyLength();

		await expect(edit.trimClipToPlayhead(1, 2, "end")).rejects.toThrow("matte failed");

		expect(snapshot()).toBe(before);
		expect(historyLength()).toBe(history);
	});

	it.each<[string, (target: Edit) => unknown, [number, number, "start" | "end"], number, string]>([
		["the playhead is before the clip", () => undefined, [0, 0, "start"], 1, "Move the playhead inside the clip"],
		["the playhead is less than a frame inside the start", () => undefined, [0, 0, "end"], 2.01, "Move the playhead inside the clip"],
		[
			"its length is an alias",
			target => target.getDocument()!.updateClip(0, 0, { length: "alias://lead" }),
			[0, 0, "end"],
			4,
			"This clip's timing is linked, so it can't be trimmed"
		],
		[
			"its start is an alias, whatever the playhead",
			target => target.getDocument()!.updateClip(0, 0, { start: "alias://lead" }),
			[0, 0, "start"],
			1,
			"This clip's timing is linked, so it can't be trimmed"
		],
		[
			"a merge field sets its matte's start, whatever the playhead",
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(1, 3)!, "start", { placeholder: "{{ START }}", resolvedValue: "4" }),
			[1, 2, "end"],
			12,
			"This clip's timing is linked, so it can't be trimmed"
		],
		[
			"a merge field sets its in-point",
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(0, 0)!, "asset.trim", { placeholder: "{{ TRIM }}", resolvedValue: "1" }),
			[0, 0, "start"],
			4,
			"This clip's timing is linked, so it can't be trimmed"
		],
		[
			"a merge field sets its matte's length",
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(1, 3)!, "length", { placeholder: "{{ LEN }}", resolvedValue: "6" }),
			[1, 2, "end"],
			7,
			"This clip's timing is linked, so it can't be trimmed"
		]
	])("refuses without recording history when %s", async (_, setup, [trackIdx, clipIdx, edge], playhead, message) => {
		setup(edit);
		edit.playbackTime = playhead;
		const before = snapshot();
		const history = historyLength();

		expect(edit.getTrimRefusal(trackIdx, clipIdx, edge)).toBe(message);
		await expect(edit.trimClipToPlayhead(trackIdx, clipIdx, edge)).resolves.toEqual({ status: "noop", message });

		expect(snapshot()).toBe(before);
		expect(historyLength()).toBe(history);
	});

	it.each<["start" | "end", number]>([
		["start", 4],
		["end", 5]
	])("reports no refusal for a %s trim that would go through, and changes nothing", (edge, at) => {
		edit.playbackTime = at;
		const before = snapshot();
		const history = historyLength();

		expect(edit.getTrimRefusal(0, 0, edge)).toBeNull();

		expect(snapshot()).toBe(before);
		expect(historyLength()).toBe(history);
	});

	it("reports the refusal at the time it is given, not the playhead", () => {
		edit.playbackTime = 0;

		expect(edit.getTrimRefusal(0, 0, "start")).toBe("Move the playhead inside the clip");
		expect(edit.getTrimRefusal(0, 0, "start", 4)).toBeNull();
	});

	it("trims at the time it is given, not the playhead", async () => {
		edit.playbackTime = 0;

		const result = await edit.trimClipToPlayhead(0, 0, "end", 5);

		expect(result.status).toBe("success");
		expect(edit.getClip(0, 0)).toMatchObject({ start: 2, length: 3 });
	});

	it("reports a missing clip's refusal", () => {
		expect(edit.getTrimRefusal(9, 0, "start")).toBe("No clip at track 9, index 0");
	});

	it("accepts a playhead exactly one frame inside the clip", async () => {
		edit.playbackTime = 2 + 1 / edit.getOutputFps();

		const result = await edit.trimClipToPlayhead(0, 0, "end");

		expect(result.status).toBe("success");
	});

	it("lets clips timed to its alias follow the edge", async () => {
		edit.playbackTime = 2;

		await edit.trimClipToPlayhead(2, 0, "end");
		expect(edit.getPlayerClip(3, 0)!.getLength()).toBe(2);

		await edit.undo();
		expect(edit.getPlayerClip(3, 0)!.getLength()).toBe(4);
	});

	it.each<["start" | "end", object]>([
		["start", { start: 9, length: 14, asset: { trim: 6 } }],
		["end", { start: 5, length: 4 }]
	])("stores numbers for an auto length when trimming the %s, and restores its media's length on undo", async (edge, stored) => {
		jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(20);
		const auto = new Edit({
			timeline: { tracks: [{ clips: [{ asset: { type: "video", src: VIDEO, trim: 2 }, start: 5, length: "auto" }] }] },
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await auto.load();

		auto.playbackTime = 9;
		await auto.trimClipToPlayhead(0, 0, edge);
		expect(auto.getDocument()!.getClip(0, 0)).toMatchObject(stored);

		await auto.undo();
		expect(auto.getDocument()!.getClip(0, 0)).toMatchObject({ start: 5, length: "auto", asset: { trim: 2 } });
		expect(auto.getPlayerClip(0, 0)!.getLength()).toBe(18);
		expect(auto.totalDuration).toBe(23);
		auto.dispose();
	});

	it.each<["start" | "end", number]>([
		["start", 5],
		["end", 3]
	])("stores a number for an end length when trimming the %s, and restores it on undo", async (edge, length) => {
		const ending = new Edit({
			timeline: {
				tracks: [
					{ clips: [{ asset: { type: "image", src: "https://example.com/bed.jpg" }, start: 0, length: 10 }] },
					{ clips: [{ asset: { type: "image", src: "https://example.com/tail.jpg" }, start: 2, length: "end" }] }
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await ending.load();

		ending.playbackTime = 5;
		await ending.trimClipToPlayhead(1, 0, edge);
		expect(ending.getDocument()!.getClip(1, 0)).toMatchObject({ length });

		await ending.undo();
		expect(ending.getDocument()!.getClip(1, 0)).toMatchObject({ start: 2, length: "end" });
		expect(ending.getPlayerClip(1, 0)!.getLength()).toBe(8);
		ending.dispose();
	});

	it.each<["start" | "end"]>([["start"], ["end"]])("trims the %s once when a repeat call is queued behind a busy command", async edge => {
		let release!: () => void;
		const gate = new Promise<void>(resolve => {
			release = resolve;
		});
		const busy: EditCommand = {
			name: "busy",
			execute: async () => {
				await gate;
				return CommandNoop("held");
			}
		};
		const held = edit.executeEditCommand(busy);
		edit.playbackTime = 4;
		const before = historyLength();

		const first = edit.trimClipToPlayhead(0, 0, edge);
		const second = edit.trimClipToPlayhead(0, 0, edge);
		release();
		await held;

		await expect(first).resolves.toMatchObject({ status: "success" });
		await expect(second).resolves.toEqual({ status: "noop", message: "Move the playhead inside the clip" });
		expect(historyLength()).toBe(before + 1);
		expect(edit.getClip(0, 0)).toMatchObject(
			edge === "start" ? { start: 4, length: 4, asset: { trim: 3 } } : { start: 2, length: 2, asset: { trim: 1 } }
		);
	});

	it("reports a missing clip", async () => {
		await expect(edit.trimClipToPlayhead(9, 0, "start")).resolves.toEqual({ status: "noop", message: "No clip at track 9, index 0" });
	});
});

describe("Edit.moveClipWithMatte", () => {
	let edit: Edit;

	const url = (name: string) => `https://example.com/${name}.jpg`;
	const image = (name: string, start: number, length: number, extra: Record<string, unknown> = {}) =>
		({ asset: { type: "image", src: url(name) }, start, length, ...extra }) as Clip;
	const matte = (name: string, start: number, length: number) => ({ asset: { type: "luma", src: url(name) }, start, length }) as Clip;
	const loadAt = async (fps: 24 | 25 | 30 | 60, ...tracks: Clip[][]): Promise<void> => {
		edit = new Edit({
			timeline: { tracks: tracks.map(clips => ({ clips })) },
			output: { size: { width: 1920, height: 1080 }, format: "mp4", fps }
		});
		await edit.load();
	};
	const load = (...tracks: Clip[][]): Promise<void> => loadAt(30, ...tracks);
	const clipNamed = (name: string) =>
		edit
			.getDocument()!
			.getTracks()
			.flatMap((track, trackIndex) => track.clips.map((clip, clipIndex) => ({ clip, trackIndex, clipIndex })))
			.find(({ clip }) => (clip.asset as { src?: string }).src === url(name))!;
	const snapshot = (): string => JSON.stringify(edit.getDocument()!.toJSON({ includeIds: true }));
	// Each clip on the first track in document order, with where it plays
	const played = (): [string, number][] =>
		edit
			.getDocument()!
			.getTracks()[0]
			.clips.map((clip, index) => [
				(clip.asset as { src: string }).src.replace(/^.*\/|\.jpg$/g, ""),
				Math.round(edit.getPlayerClip(0, index)!.getStart() * 1e6) / 1e6
			]);
	const historyLength = (): number => getCommandState(edit).history.length;
	const nudge = (name: string, direction: -1 | 1 = 1) => {
		const { trackIndex, clipIndex } = clipNamed(name);
		return edit.moveClipWithMatte(trackIndex, clipIndex, { kind: "nudge", direction });
	};
	const frame = 0.033333;

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	it.each<[string, -1 | 1, number]>([
		["later", 1, 2.033333],
		["earlier", -1, 1.966667]
	])("nudges a clip a frame %s, rounded to a microsecond, as one undo step", async (_, direction, start) => {
		await load([image("a", 2, 1)]);
		const original = snapshot();
		const before = historyLength();

		const result = await edit.moveClipWithMatte(0, 0, { kind: "nudge", direction });

		expect(result.status).toBe("success");
		expect(clipNamed("a").clip.start).toBe(start);
		expect(historyLength()).toBe(before + 1);
		await edit.undo();
		expect(snapshot()).toBe(original);
	});

	describe("on the frame grid", () => {
		it.each<[24 | 30 | 60]>([[24], [30], [60]])("closes a one-second gap in exactly %i nudges, then has no room for another", async fps => {
			await loadAt(fps, [image("a", 0, 1), image("b", 2, 1)]);

			// Queued together, each is planned from the clip the one before left
			const results = await Promise.all(Array.from({ length: fps }, () => nudge("a")));

			expect(results.map(({ status }) => status)).toEqual(Array(fps).fill("success"));
			expect(clipNamed("a").clip.start).toBe(1);
			await expect(nudge("a")).resolves.toEqual({ status: "noop", message: "There's no room to move this clip" });
		});

		it("moves a clip by exactly 0.04 at 25 fps", async () => {
			await loadAt(25, [image("a", 0, 1)]);

			await nudge("a");

			expect(clipNamed("a").clip.start).toBe(0.04);
		});

		it("keeps a start between frames the same distance from the grid", async () => {
			await load([image("a", 2.01, 1)]);

			await nudge("a");

			expect(clipNamed("a").clip.start).toBe(2.043333);
		});
	});

	it("moves a clip with its own matte, not the first matte on the track, keeps the clip selected, and reverses in one step", async () => {
		await load([image("first", 0, 2), matte("first-matte", 0, 2), image("mine", 4, 3), matte("my-matte", 4, 3)]);
		// Loading snaps a matte to its clip's timing; an offset only comes from editing it
		await edit.updateClip(0, 3, { start: 4.5 });
		edit.selectClip(0, 2);
		const untouched = JSON.stringify(clipNamed("first-matte").clip);
		const original = snapshot();
		const before = historyLength();

		await edit.moveClipWithMatte(0, 2, { kind: "nudge", direction: 1 });

		expect(historyLength()).toBe(before + 1);
		expect(clipNamed("mine").clip.start).toBeCloseTo(4 + frame, 6);
		expect(clipNamed("my-matte").clip.start).toBeCloseTo(4.5 + frame, 6);
		expect(JSON.stringify(clipNamed("first-matte").clip)).toBe(untouched);
		const selected = edit.getSelectedClipInfo()!;
		expect(edit.getClip(selected.trackIndex, selected.clipIndex)?.asset).toMatchObject({ src: url("mine") });

		await edit.undo();
		expect(snapshot()).toBe(original);
		await edit.redo();
		expect(clipNamed("mine").clip.start).toBeCloseTo(4 + frame, 6);
		expect(clipNamed("my-matte").clip.start).toBeCloseTo(4.5 + frame, 6);
	});

	describe("with a matte selected", () => {
		const selectedAsset = () => {
			const selected = edit.getSelectedClipInfo()!;
			return edit.getClip(selected.trackIndex, selected.clipIndex)?.asset;
		};

		it("nudges its clip with it, keeps the matte selected as the same Player, and reverses in one step per nudge", async () => {
			await load([image("a", 2, 3), matte("a-matte", 2, 3)]);
			edit.selectClip(0, 1);
			const { player } = edit.getSelectedClipInfo()!;
			const original = snapshot();
			const before = historyLength();

			await edit.moveClipWithMatte(0, 1, { kind: "nudge", direction: 1 });
			const once = snapshot();
			const { trackIndex, clipIndex } = edit.getSelectedClipInfo()!;
			await edit.moveClipWithMatte(trackIndex, clipIndex, { kind: "nudge", direction: 1 });

			expect(clipNamed("a").clip.start).toBe(2.066667);
			expect(clipNamed("a-matte").clip.start).toBe(2.066667);
			expect(historyLength()).toBe(before + 2);
			expect(selectedAsset()).toMatchObject({ type: "luma" });
			expect(edit.getSelectedClipInfo()!.player).toBe(player);

			await edit.undo();
			expect(snapshot()).toBe(once);
			expect(edit.getSelectedClipInfo()!.player).toBe(player);
			await edit.undo();
			expect(snapshot()).toBe(original);
			expect(edit.getSelectedClipInfo()!.player).toBe(player);
		});

		it("keeps the matte selected as the same Player when its clip's move is rolled back", async () => {
			const { MoveClipCommand } = await import("@core/commands/move-clip-command");
			const { execute } = MoveClipCommand.prototype;
			let calls = 0;
			jest.spyOn(MoveClipCommand.prototype, "execute").mockImplementation(function run(this: InstanceType<typeof MoveClipCommand>, context) {
				calls += 1;
				return calls === 2 ? CommandNoop("matte refused") : execute.call(this, context);
			});
			await load([image("a", 2, 3), matte("a-matte", 2, 3)]);
			await edit.updateClip(0, 1, { start: 2.5 });
			edit.selectClip(0, 1);
			const { player } = edit.getSelectedClipInfo()!;
			const before = snapshot();
			const history = historyLength();

			await expect(edit.moveClipWithMatte(0, 1, { kind: "nudge", direction: 1 })).resolves.toEqual({ status: "noop", message: "matte refused" });

			expect(snapshot()).toBe(before);
			expect(historyLength()).toBe(history);
			expect(edit.getSelectedClipInfo()!.player).toBe(player);
		});

		it("moves its clip a track with it, dropping the track that empties", async () => {
			await load([image("top", 0, 2)], [image("mid", 4, 2), matte("mid-matte", 4, 2)]);
			edit.selectClip(1, 1);

			await edit.moveClipWithMatte(1, 1, { kind: "track", direction: -1 });

			expect(edit.getDocument()!.getTracks()).toHaveLength(1);
			expect([clipNamed("mid").trackIndex, clipNamed("mid-matte").trackIndex]).toEqual([0, 0]);
			expect(selectedAsset()).toMatchObject({ type: "luma" });
		});

		it.each<[string, Clip[][], [number, number, ClipMove]]>([
			["is at the start", [[image("a", 0, 2), matte("a-matte", 0, 2)]], [0, 1, { kind: "nudge", direction: -1 }]],
			["is on the top track", [[image("a", 0, 2), matte("a-matte", 0, 2)]], [0, 1, { kind: "track", direction: -1 }]],
			["has a neighbour in the way", [[image("a", 0, 2), matte("a-matte", 0, 2), image("b", 2, 2)]], [0, 1, { kind: "nudge", direction: 1 }]]
		])("refuses a move as it does its clip's when the pair %s", async (_, tracks, [trackIdx, clipIdx, move]) => {
			await load(...tracks);

			const refusal = edit.getMoveRefusal(trackIdx, clipIdx, move);

			expect(refusal).not.toBeNull();
			expect(refusal).toBe(edit.getMoveRefusal(trackIdx, 0, move));
		});

		it("moves a matte with no clip to mask on its own", async () => {
			await load([matte("lone", 2, 3)]);

			await edit.moveClipWithMatte(0, 0, { kind: "nudge", direction: 1 });

			expect(clipNamed("lone").clip.start).toBeCloseTo(2 + frame, 6);
		});
	});

	describe("with a matte before its clip", () => {
		const offset = async (clipStart: number, matteStart: number) => {
			await load([image("a", clipStart, 3), matte("a-matte", clipStart, 3)]);
			// Loading snaps a matte to its clip's timing; an offset only comes from editing it
			const at = clipNamed("a-matte");
			await edit.updateClip(at.trackIndex, at.clipIndex, { start: matteStart });
		};

		it("refuses a nudge earlier that would take the matte before the start", async () => {
			await offset(0.02, 0);
			const before = snapshot();
			const history = historyLength();

			await expect(nudge("a", -1)).resolves.toEqual({ status: "noop", message: "This clip is already at the start" });

			expect(snapshot()).toBe(before);
			expect(historyLength()).toBe(history);
		});

		it("stops a nudge earlier where the matte reaches the start, keeping the pair's distance", async () => {
			await offset(0.05, 0.02);

			await nudge("a", -1);

			expect([clipNamed("a").clip.start, clipNamed("a-matte").clip.start]).toEqual([0.03, 0]);
		});
	});

	it("clamps a nudge earlier to the start when the clip is under a frame from it", async () => {
		await load([image("a", 0.01, 1)]);

		await edit.moveClipWithMatte(0, 0, { kind: "nudge", direction: -1 });

		expect(clipNamed("a").clip.start).toBe(0);
	});

	it.each<[string, -1 | 1, number]>([
		["up", -1, 0],
		["down", 1, 1]
	])("moves a clip and its matte together one track %s, dropping the track it empties", async (_, direction, track) => {
		await load([image("top", 0, 2)], [image("mid", 4, 2), matte("mid-matte", 4, 2)], [image("bottom", 0, 2)]);
		const original = snapshot();
		const before = historyLength();

		await edit.moveClipWithMatte(1, 0, { kind: "track", direction });

		expect(edit.getDocument()!.getTracks()).toHaveLength(2);
		expect([clipNamed("mid").trackIndex, clipNamed("mid-matte").trackIndex]).toEqual([track, track]);
		expect(historyLength()).toBe(before + 1);

		await edit.undo();
		expect(snapshot()).toBe(original);
	});

	it("rolls the clip back when its matte can't move", async () => {
		const { MoveClipCommand } = await import("@core/commands/move-clip-command");
		const { execute } = MoveClipCommand.prototype;
		let calls = 0;
		jest.spyOn(MoveClipCommand.prototype, "execute").mockImplementation(function run(this: InstanceType<typeof MoveClipCommand>, context) {
			calls += 1;
			if (calls === 2) throw new Error("matte failed");
			return execute.call(this, context);
		});
		await load([image("a", 2, 3), matte("a-matte", 2, 3)]);
		await edit.updateClip(0, 1, { start: 2.5 });
		const before = snapshot();
		const history = historyLength();

		await expect(edit.moveClipWithMatte(0, 0, { kind: "nudge", direction: 1 })).rejects.toThrow("matte failed");

		expect(snapshot()).toBe(before);
		expect(historyLength()).toBe(history);
	});

	it.each<[string, Clip[]]>([
		["content first", [image("a", 2, 3), matte("a-matte", 2, 3)]],
		["matte first", [matte("a-matte", 2, 3), image("a", 2, 3)]]
	])("undoes a nudge and an earlier edit back to the original document (%s)", async (_, clips) => {
		await load(clips);
		const original = snapshot();
		const { clipIndex } = clipNamed("a");
		const id = edit.getDocument()!.getClipId(0, clipIndex)!;
		const config = () => ({ ...structuredClone(edit.getDocument()!.getClipById(id)!.clip), id }) as ResolvedClip;
		const initial = config();
		edit.updateClipInDocument(id, { scale: 0.5 });
		edit.resolveClip(id);
		edit.commitClipUpdate(id, initial, config());
		await nudge("a");

		await edit.undo();
		await edit.undo();

		expect(snapshot()).toBe(original);
	});

	it("nudges earlier with the auto starts behind it in order, undoes back to the original document and redoes the same", async () => {
		await load([image("a", 1, 2), image("b", "auto" as never, 2), image("c", "auto" as never, 2)]);
		const original = snapshot();

		await nudge("a", -1);
		const nudged = played();
		await edit.undo();
		expect(snapshot()).toBe(original);
		await edit.redo();

		expect(nudged).toEqual([
			["a", 0.966667],
			["b", 2.966667],
			["c", 4.966667]
		]);
		expect(played()).toEqual(nudged);
	});

	it("nudges later with the auto starts behind it until the last of them would reach a fixed start", async () => {
		await load([image("a", 1, 2), image("b", "auto" as never, 2), image("c", 5.05, 1)]);

		await expect(nudge("a")).resolves.toMatchObject({ status: "success" });
		expect(played()).toEqual([
			["a", 1.033333],
			["b", 3.033333],
			["c", 5.05]
		]);
		await expect(nudge("a")).resolves.toEqual({ status: "noop", message: "There's no room to move this clip" });
	});

	it("nudges the matte of an auto start behind the clip by the same distance, as one undo step", async () => {
		await load([image("a", 1, 2), image("b", "auto" as never, 2), matte("b-matte", 3, 2)]);
		const original = snapshot();

		await nudge("a", -1);

		expect(played()).toEqual([
			["a", 0.966667],
			["b", 2.966667],
			["b-matte", 2.966667]
		]);
		await edit.undo();
		expect(snapshot()).toBe(original);
	});

	it("keeps the matte of an auto start behind its clip when the clip's start sums to a float above the matte's", async () => {
		await loadAt(24, [image("a", 0.25, 4.2), image("b", "auto" as never, 2), matte("b-matte", 4.45, 2)]);

		await nudge("a");

		expect(played()).toEqual([
			["a", 0.291667],
			["b", 4.491667],
			["b-matte", 4.491667]
		]);
	});

	const linked = "This clip's timing is linked, so it can't be moved";
	it.each<[string, Clip[][], (target: Edit) => void, [number, number, ClipMove], string]>([
		["a nudge at the start", [[image("a", 0, 2)]], () => undefined, [0, 0, { kind: "nudge", direction: -1 }], "This clip is already at the start"],
		[
			"the top track",
			[[image("a", 0, 2)], [image("b", 0, 2)]],
			() => undefined,
			[0, 0, { kind: "track", direction: -1 }],
			"This clip is already on the top track"
		],
		[
			"the bottom track",
			[[image("a", 0, 2)], [image("b", 0, 2)]],
			() => undefined,
			[1, 0, { kind: "track", direction: 1 }],
			"This clip is already on the bottom track"
		],
		[
			"a neighbour a nudge would overlap",
			[[image("a", 0, 2), image("b", 2, 2)]],
			() => undefined,
			[0, 0, { kind: "nudge", direction: 1 }],
			"There's no room to move this clip"
		],
		[
			"a neighbour the nudge back would overlap",
			[[image("a", 0, 2), image("b", 2, 2)]],
			() => undefined,
			[0, 1, { kind: "nudge", direction: -1 }],
			"There's no room to move this clip"
		],
		[
			"a clip on the track it would move to",
			[[image("a", 0, 2)], [image("b", 1, 2)]],
			() => undefined,
			[1, 0, { kind: "track", direction: -1 }],
			"There's no room to move this clip"
		],
		["an auto start", [[image("a", "auto" as never, 2)]], () => undefined, [0, 0, { kind: "nudge", direction: 1 }], linked],
		[
			"an auto start moved to another track",
			[[image("a", "auto" as never, 2)], [image("b", 0, 2)]],
			() => undefined,
			[0, 0, { kind: "track", direction: 1 }],
			linked
		],
		[
			"an alias start",
			[[image("lead", 0, 4, { alias: "lead" })], [image("b", "alias://lead" as never, 2)]],
			() => undefined,
			[1, 0, { kind: "nudge", direction: 1 }],
			linked
		],
		[
			"a merge field on its matte's start",
			[[image("a", 2, 3), matte("a-matte", 2, 3)]],
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(0, 1)!, "start", { placeholder: "{{ START }}", resolvedValue: "2" }),
			[0, 0, { kind: "nudge", direction: 1 }],
			linked
		],
		[
			"a merge field on the start of an auto start's matte behind it",
			[[image("a", 0, 2), image("b", "auto" as never, 2), matte("b-matte", 2, 2)]],
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(0, 2)!, "start", { placeholder: "{{ START }}", resolvedValue: "2" }),
			[0, 0, { kind: "nudge", direction: 1 }],
			linked
		]
	])("refuses without recording history for %s", async (_, tracks, setup, [trackIdx, clipIdx, move], message) => {
		await load(...tracks);
		setup(edit);
		const before = snapshot();
		const history = historyLength();

		expect(edit.getMoveRefusal(trackIdx, clipIdx, move)).toBe(message);
		await expect(edit.moveClipWithMatte(trackIdx, clipIdx, move)).resolves.toEqual({ status: "noop", message });

		expect(snapshot()).toBe(before);
		expect(historyLength()).toBe(history);
	});

	it.each(["alias://lead", "auto", "end"])("nudges a clip whose length is %s, leaving the length as it was", async length => {
		await load([image("lead", 0, 4, { alias: "lead" })], [image("b", 0, length as never)]);

		await expect(nudge("b")).resolves.toMatchObject({ status: "success" });

		expect(clipNamed("b").clip).toMatchObject({ start: frame, length });
	});

	it("lets a clip move while its own matte overlaps it, and meet a neighbour exactly", async () => {
		await load([image("a", 0, 2), image("b", 2.033333, 2), matte("b-matte", 2.033333, 2)]);

		expect(edit.getMoveRefusal(0, 1, { kind: "nudge", direction: -1 })).toBeNull();
		expect(edit.getMoveRefusal(0, 0, { kind: "nudge", direction: 1 })).toBeNull();
	});

	it("reports a missing clip", async () => {
		await load([image("a", 0, 2)]);

		expect(edit.getMoveRefusal(9, 0, { kind: "track", direction: 1 })).toBe("No clip at track 9, index 0");
		await expect(edit.moveClipWithMatte(9, 0, { kind: "track", direction: 1 })).resolves.toEqual({
			status: "noop",
			message: "No clip at track 9, index 0"
		});
	});
});

describe("SplitClipCommand", () => {
	let edit: Edit;

	beforeEach(async () => {
		edit = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{
								asset: { type: "video", src: "https://example.com/video.mp4", trim: 2, speed: 2 },
								start: 5,
								length: 6,
								transition: { in: "fade", out: "fade" }
							},
							{ asset: { type: "luma", src: "https://example.com/luma.mp4" }, start: 5, length: 6 },
							{ asset: { type: "image", src: "https://example.com/after.jpg" }, start: "auto", length: 2 }
						]
					},
					{ clips: [{ asset: { type: "image", src: "{{ IMG }}" }, start: 0, length: 4, alias: "photo" }] },
					{
						clips: [
							{
								asset: { type: "image", src: "https://example.com/keyframed.jpg" },
								start: 0,
								length: 4,
								offset: { x: [{ start: 0, length: 4, from: 0, to: 0.4 }] },
								opacity: [
									{ start: 0, length: 1, from: 0, to: 1 },
									{ start: 3, length: 1, from: 0, to: 1 }
								]
							}
						]
					},
					{
						clips: [
							{
								asset: { type: "video", src: "https://example.com/ramp.mp4", trim: 2, speed: [{ start: 0, length: 6, from: 1, to: 3 }] },
								start: 0,
								length: 6
							}
						]
					}
				]
			},
			merge: [{ find: "IMG", replace: "https://example.com/image.jpg" }],
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await edit.load();
	});

	afterEach(() => {
		jest.restoreAllMocks();
		edit.dispose();
	});

	const snapshot = (): string => JSON.stringify(edit.getDocument()!.toJSON({ includeIds: true }));
	const idAt = (trackIdx: number, clipIdx: number): string => edit.getDocument()!.getClipId(trackIdx, clipIdx)!;

	it("splits a clip and its luma at the playhead as one undo step", async () => {
		edit.playbackTime = 8;
		const historyBefore = getCommandState(edit).history.length;

		const result = await edit.splitClip(0, 0);

		expect(result.status).toBe("success");
		expect(getCommandState(edit).history).toHaveLength(historyBefore + 1);
		const [first, second, lumaFirst, lumaSecond, after] = edit.getDocument()!.getClipsInTrack(0);
		expect(first).toMatchObject({ start: 5, length: 3, asset: { type: "video", trim: 2 }, transition: { in: "fade" } });
		expect(first.transition).not.toHaveProperty("out");
		expect(second).toMatchObject({ start: 8, length: 3, asset: { type: "video", trim: 5 }, transition: { out: "fade" } });
		expect(second.transition).not.toHaveProperty("in");
		expect(lumaFirst).toMatchObject({ start: 5, length: 3, asset: { type: "luma" } });
		expect(lumaSecond).toMatchObject({ start: 8, length: 3, asset: { type: "luma", trim: 3 } });
		expect(after).toMatchObject({ start: "auto" });
		expect(edit.getContentClipIdForLuma(idAt(0, 3))).toBe(idAt(0, 1));
	});

	it("splits inside a fade in, keeping the in on the first half and the out on the second", async () => {
		await expect(edit.splitClip(0, 0, 5.5)).resolves.toEqual({ status: "success" });

		const [first, second] = edit.getDocument()!.getClipsInTrack(0);
		expect(first.transition).toStrictEqual({ in: "fade" });
		expect(second.transition).toStrictEqual({ out: "fade" });
	});

	it("pairs each luma half with its own content half on the timeline", async () => {
		const { TimelineStateManager } = await import("@timeline/timeline-state");
		await edit.splitClip(0, 0, 8);

		const state = new TimelineStateManager(edit);

		expect(state.findAttachedLuma(0, 0)).toEqual({ trackIndex: 0, clipIndex: 2 });
		expect(state.findAttachedLuma(0, 1)).toEqual({ trackIndex: 0, clipIndex: 3 });
	});

	it("undoes to the original document and redoes with the same ids", async () => {
		const before = snapshot();
		await edit.splitClip(0, 0, 8);
		const after = snapshot();
		const secondId = idAt(0, 1);

		await edit.undo();
		expect(snapshot()).toBe(before);
		expect(edit.getLumasForClip(edit.getPlayerClip(0, 0)!).map(luma => luma.clipId)).toEqual([idAt(0, 1)]);

		await edit.redo();
		expect(idAt(0, 1)).toBe(secondId);
		expect(snapshot()).toBe(after);
		expect(edit.getContentClipIdForLuma(idAt(0, 3))).toBe(secondId);
	});

	it("keeps the following auto-start clip in place and the duration unchanged", async () => {
		const duration = edit.totalDuration;

		await edit.splitClip(0, 0, 8);

		expect(edit.getClip(0, 4)).toMatchObject({ start: 11, length: 2 });
		expect(edit.totalDuration).toBe(duration);
	});

	it("keeps an auto-start clip's halves joined when an earlier clip shortens", async () => {
		const auto = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "image", src: "https://example.com/a.jpg" }, start: 0, length: 4 },
							{ asset: { type: "image", src: "https://example.com/b.jpg" }, start: "auto", length: 4 },
							{ asset: { type: "image", src: "https://example.com/c.jpg" }, start: "auto", length: 2 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await auto.load();
		const timing = (): number[][] => auto.getTracks()[0].map(player => [player.getStart(), player.getEnd()]);

		await auto.splitClip(0, 1, 6);
		await auto.updateClip(0, 0, { length: 3 });

		expect(timing()).toEqual([
			[0, 3],
			[3, 5],
			[5, 7],
			[7, 9]
		]);
		auto.dispose();
	});

	it.each([6, 10])("splits at %ss, where a fade's window ends", async time => {
		expect(edit.canSplitClip(0, 0, time)).toBe(true);
		await expect(edit.splitClip(0, 0, time)).resolves.toEqual({ status: "success" });
	});

	it("copies merge bindings to the second half, but not the alias", async () => {
		await edit.splitClip(1, 0, 1);

		const [first, second] = edit.getDocument()!.toJSON().timeline.tracks[1].clips;
		expect(first).toMatchObject({ alias: "photo", start: 0, length: 1, asset: { src: "{{ IMG }}" } });
		expect(second).toMatchObject({ start: 1, length: 3, asset: { src: "{{ IMG }}" } });
		expect(second).not.toHaveProperty("alias");
		expect(edit.getDocument()!.getClipBindings(idAt(1, 1))?.get("asset.src")).toEqual({
			placeholder: "{{ IMG }}",
			resolvedValue: "https://example.com/image.jpg"
		});
	});

	it("gives an auto-length second half, and the clip undo restores, their media's length", async () => {
		jest.spyOn(resolver, "probeMediaDuration").mockResolvedValue(20);
		const auto = new Edit({
			timeline: {
				tracks: [
					{
						clips: [
							{ asset: { type: "video", src: "https://example.com/video.mp4", trim: 2 }, start: 5, length: "auto" },
							{ asset: { type: "image", src: "https://example.com/after.jpg" }, start: "auto", length: 2 }
						]
					}
				]
			},
			output: { size: { width: 1920, height: 1080 }, format: "mp4" }
		});
		await auto.load();
		const timing = (): number[][] => auto.getTracks()[0].map(player => [player.getStart(), player.getLength()]);

		await auto.splitClip(0, 0, 8);
		expect(timing()).toEqual([
			[5, 3],
			[8, 15],
			[23, 2]
		]);

		await auto.undo();
		expect(timing()).toEqual([
			[5, 18],
			[23, 2]
		]);
		expect(auto.totalDuration).toBe(25);
		auto.dispose();
	});

	it("redoes with the same ids, so selection and merge bindings follow the halves", async () => {
		edit.selectClip(1, 0);
		await edit.splitClip(1, 0, 1);
		const ids = [idAt(1, 0), idAt(1, 1)];
		expect(edit.getSelectedClipInfo()).toMatchObject({ trackIndex: 1, clipIndex: 0 });

		edit.selectClip(1, 1);
		await edit.undo();
		expect(edit.getSelectedClipInfo()).toBeNull();

		await edit.redo();
		expect([idAt(1, 0), idAt(1, 1)]).toEqual(ids);
		expect(edit.getDocument()!.toJSON().timeline.tracks[1].clips[1]).toMatchObject({ start: 1, length: 3, asset: { src: "{{ IMG }}" } });
		expect(edit.getDocument()!.getClipBindings(ids[1])?.get("asset.src")).toMatchObject({ placeholder: "{{ IMG }}" });
		expect(edit.getSelectedClipInfo()).toBeNull();
	});

	it.each<[string, (target: Edit) => unknown, [number, number, number], string]>([
		["the playhead is outside the clip", () => undefined, [0, 0, 2], "Move the playhead inside the clip"],
		["the time is not a number", () => undefined, [1, 0, Number.NaN], "Move the playhead inside the clip"],
		["the clip is a luma", () => undefined, [0, 1, 8], "This clip type can't be split"],
		[
			"another clip starts at its alias",
			target => target.getDocument()!.updateClip(0, 2, { start: "alias://photo" }),
			[1, 0, 1],
			"Another clip is linked to this one"
		],
		[
			"another clip starts at its luma's alias",
			target => {
				target.getDocument()!.updateClip(0, 1, { alias: "matte" });
				target.getDocument()!.updateClip(0, 2, { start: "alias://matte" });
			},
			[0, 0, 8],
			"Another clip is linked to this one"
		],
		[
			"it is generating",
			target => jest.spyOn(target, "getClipGenerationState").mockReturnValue({ status: "generating" }),
			[1, 0, 1],
			"Wait for the clip to finish generating"
		],
		[
			"a merge field sets its start",
			target =>
				target.getDocument()!.setClipBinding(target.getDocument()!.getClipId(1, 0)!, "start", { placeholder: "{{ START }}", resolvedValue: "0" }),
			[1, 0, 1],
			"This clip's timing is linked, so it can't be split"
		]
	])("refuses without recording history when %s", async (_, setup, [trackIdx, clipIdx, time], message) => {
		setup(edit);
		const historyBefore = getCommandState(edit).history.length;

		expect(edit.canSplitClip(trackIdx, clipIdx, time)).toBe(false);
		expect(edit.getSplitRefusal(trackIdx, clipIdx, time)).toBe(message);
		await expect(edit.splitClip(trackIdx, clipIdx, time)).resolves.toEqual({ status: "noop", message });
		expect(getCommandState(edit).history).toHaveLength(historyBefore);
	});

	it("splits keyframes into the halves, and undoes and redoes them", async () => {
		const before = snapshot();

		await edit.splitClip(2, 0, 2);
		const after = snapshot();

		const [first, second] = edit.getDocument()!.getClipsInTrack(2);
		expect(first).toMatchObject({
			length: 2,
			offset: { x: [{ start: 0, length: 2, from: 0, to: 0.2 }] },
			opacity: [
				{ start: 0, length: 1, from: 0, to: 1 },
				{ start: 1, length: 1, from: 1, to: 0.5, interpolation: "linear" }
			]
		});
		expect(second).toMatchObject({
			start: 2,
			length: 2,
			offset: { x: [{ start: 0, length: 2, from: 0.2, to: 0.4 }] },
			opacity: [
				{ start: 0, length: 1, from: 0.5, to: 0, interpolation: "linear" },
				{ start: 1, length: 1, from: 0, to: 1 }
			]
		});

		await edit.undo();
		expect(snapshot()).toBe(before);

		await edit.redo();
		expect(snapshot()).toBe(after);
	});

	it("resumes an animated-speed video at the source frame the ramp reached", async () => {
		await edit.splitClip(3, 0, 3);

		const [first, second] = edit.getDocument()!.getClipsInTrack(3);
		expect(first.asset).toMatchObject({ trim: 2, speed: [{ start: 0, length: 3, from: 1, to: 2 }] });
		// 1 + t/3 integrates to 4.5 source seconds over the first 3 s
		expect(second.asset).toMatchObject({ speed: [{ start: 0, length: 3, from: 2, to: 3 }] });
		expect((second.asset as { trim: number }).trim).toBeCloseTo(6.5, 9);
	});

	it("reports a splittable clip", () => {
		expect(edit.canSplitClip(1, 0, 1)).toBe(true);
		expect(edit.getSplitRefusal(1, 0, 1)).toBeNull();
	});
});
