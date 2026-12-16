/**
 * Whether what stands after the cursor means the cursor is at the end of the input. `after` is the rest of the
 * cursor's row, without cells that were never written; `nextWrapped` says the row below continues this one.
 * PSReadLine (and cmd) erase by writing spaces, so a blank rest is the end too, unless the line goes on below.
 * Four or more leading spaces are the gap before a prompt drawn on the right.
 */
export function tailIsEnd(after: string, nextWrapped: boolean): boolean {
  if (after.length === 0 || /^\s{4,}\S/.test(after)) return true;
  return after.trim() === "" && !nextWrapped;
}
