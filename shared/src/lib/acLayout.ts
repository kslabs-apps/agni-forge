// Where the autocomplete popup goes inside a pane (FG-015). It always fits the pane's width, however
// narrow, and takes the side of the cursor with more room, with a height that keeps it inside.

export interface PopupGeometry {
  width: number;
  left: number;
  top: number;
  maxHeight: number;
  above: boolean;
}

const MARGIN = 8;
/** The narrowest useful popup; a pane narrower than this gets one as wide as the pane (FG-033). */
const MIN_WIDTH = 96;
const ROW = 30;
const CHROME = 28;
const FIX_ROW = 46;
const FIX_CHROME = 52;
const FIX_LINE = 16;
/** The widest fixed-width character at the command's 12px (Menlo, Cascadia and Consolas are all below it). */
const FIX_CHAR = 7.4;
const FIX_MAX = 380;

function popupWidth(hostW: number): number {
  return Math.min(hostW, Math.max(MIN_WIDTH, Math.min(380, hostW - 2 * MARGIN)));
}

function place(rect: { left: number; top: number; cellHeight: number }, hostW: number, hostH: number, wanted: number, cap = wanted): PopupGeometry {
  const width = popupWidth(hostW);
  const margin = Math.min(MARGIN, (hostW - width) / 2);
  const left = Math.min(Math.max(margin, rect.left), hostW - width - margin);
  const below = hostH - (rect.top + rect.cellHeight) - 4 - MARGIN;
  const above = rect.top - 4 - MARGIN;
  const placeAbove = below < wanted && above > below;
  const room = placeAbove ? above : below;
  // `cap` > `wanted`: the content may be taller than the estimate (Hindi text wraps more); it gets all the room up to the cap.
  const maxHeight = Math.max(56, Math.min(cap, room));
  const top = placeAbove ? Math.max(MARGIN, rect.top - 4 - maxHeight) : rect.top + rect.cellHeight + 4;
  return { width, left, top, maxHeight, above: placeAbove };
}

export function popupGeometry(rect: { left: number; top: number; cellHeight: number }, hostW: number, hostH: number, items: number): PopupGeometry {
  return place(rect, hostW, hostH, Math.min(256, Math.max(1, items) * ROW + CHROME));
}

/**
 * The fix-it drop-down (a title, a key line, and per row a description and its command): above the cursor when
 * there is no room below it (FG-021). A command is shown whole, so a long one takes more lines (FG-025).
 */
export function fixMenuGeometry(rect: { left: number; top: number; cellHeight: number }, hostW: number, hostH: number, commands: readonly string[]): PopupGeometry {
  const width = popupWidth(hostW);
  const perLine = Math.max(8, Math.floor((width - 20) / FIX_CHAR));
  const more = commands.reduce((n, c) => n + Math.max(0, Math.ceil(c.length / perLine) - 1), 0);
  return place(rect, hostW, hostH, Math.min(FIX_MAX, Math.max(1, commands.length) * FIX_ROW + more * FIX_LINE + FIX_CHROME), FIX_MAX);
}
