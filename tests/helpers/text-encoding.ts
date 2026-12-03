import { TextDecoder, TextEncoder } from "node:util";
import { deserialize, serialize } from "node:v8";

// jsdom omits all three, and a real Edit needs them: the canvas package's font parser at load, the document when it copies clips
Object.assign(globalThis, { TextDecoder, TextEncoder, structuredClone: <T>(value: T): T => deserialize(serialize(value)) });
