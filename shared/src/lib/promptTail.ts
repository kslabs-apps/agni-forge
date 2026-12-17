/**
 * Whether what stands after the cursor means the cursor is at the end of the input. `after` is the rest of the
 * cursor's row, without cells that were never written; `below` is the text of the rows that continue this one ("" when
 * none does). PSReadLine (and cmd) erase by writing spaces, so blanks are the end too. A longer line that wrapped
 * before it was erased leaves the row below marked as a continuation, with nothing but blanks in it (FG-032).
 * Four or more leading spaces are the gap before a prompt drawn on the right.
 */
export function tailIsEnd(after: string, below: string): boolean {
  if (after.length === 0 || /^\s{4,}\S/.test(after)) return true;
  return after.trim() === "" && below.trim() === "";
}
