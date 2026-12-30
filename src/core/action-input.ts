/** @internal A JSON Schema. The list of actions leaves out what is undefined in it. */
export interface Schema {
	type?: string | string[];
	description?: string;
	examples?: unknown[];
	[keyword: string]: unknown;
}

/** @internal */
export const number = (description?: string, minimum?: number, maximum?: number): Schema => ({ type: "number", description, minimum, maximum });
/** @internal */
export const text = (description?: string): Schema => ({ type: "string", description });
/** @internal */
export const flag = (description?: string): Schema => ({ type: "boolean", description });
/** @internal */
export const choice = (values: readonly unknown[], description?: string): Schema => ({ enum: values, description });
/** @internal */
export const list = (items: Schema, description?: string): Schema => ({ type: "array", items, description });
/** @internal */
export const anyOf = (forms: readonly Schema[]): Schema => ({ anyOf: forms });
/** @internal */
export const orNull = (schema: Schema): Schema => ({ ...schema, type: [schema.type as string, "null"] });

/** @internal An object. A name that ends in ? can be left out. */
export const object = (given: Record<string, Schema>, description?: string): Schema => ({
	type: "object",
	properties: Object.fromEntries(Object.entries(given).map(([name, schema]) => [name.replace("?", ""), schema])),
	required: Object.keys(given).filter(name => !name.endsWith("?")),
	description
});

/** @internal A payload, and one that the action takes */
export const takes = (given: Record<string, Schema>, example: object): Schema => ({ ...object(given), examples: [example] });

// What the words of several actions share

/** @internal */
export const ID = text();
/** @internal */
export const NEW_ID = text("An id of your choice for the new clip: letters, digits, - and _");
/** @internal */
export const IN_VIDEO = "Seconds from the start of the video";
/** @internal */
export const IN_CLIP = "Seconds from the start of the clip, not of the video";
/** @internal */
export const NO_GAPS = "on a main track that the layout keeps without gaps";
/** @internal */
export const START = `${IN_VIDEO}; ${NO_GAPS} it only sets the order of the clips`;
/** @internal */
export const PATH = "A path in a clip of Shotstack's edit format, such as opacity, offset.x or asset.volume";
/** @internal */
export const UNITS =
	"In the edit format's units: opacity and volume go from 0 to 1, offset.x 0.5 is half the output's width to the right, offset.y 0.5 half its height up, and angles are in degrees.";
/** @internal */
export const CLIP =
	"As in Shotstack's edit format: an asset, a start and a length, both in seconds, and more. Text is a rich-text asset. An image or a video fills the output, cropped, unless it has another fit, a scale, or a width and a height.";
