import type { Player } from "@canvas/players/player";

/** A track's clips from the bottom up. The render draws a later start on top, and of clips that start together, the last in the list. */
export const drawOrder = (track: readonly Player[]): Player[] => [...track].sort((a, b) => a.getStart() - b.getStart());
