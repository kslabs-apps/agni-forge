// What the window does before, during and after "Download and install" (Rust's `updates.rs`, ks-utility's
// update store).
import { INSTALL_QUIT_AFTER_MS, MAC_QUIT_AFTER_MS } from "ks-utility";

/** Rust's message for a version that was put back before because it did not start; Retry installs it anyway. */
export const PREVIOUSLY_FAILED = "update.previouslyFailed";

/** The note when the person kept the app open after the download. */
export const NOT_INSTALLED = "update.notInstalled";

export interface UpdateSteps {
  /** Whether a command runs in any terminal of any window. Let it fail: `mayQuit` then asks. */
  busy(): Promise<boolean>;
  /** The question "Quit and update?"; false: keep the app open. */
  ask(): Promise<boolean>;
  download(): Promise<void>;
  install(): Promise<string>;
}

/** Whether the app may quit for the update: nothing runs, or the person said so. A look that failed
 * proves nothing, so it asks too. */
export async function mayQuit(steps: Pick<UpdateSteps, "busy" | "ask">): Promise<boolean> {
  let busy = true;
  try {
    busy = await steps.busy();
  } catch {
    // Unknown counts as running.
  }
  return !busy || steps.ask();
}

/**
 * Downloads, looks once more for a running command, and only then installs. The second look cannot come
 * later: once `install` has answered, ks-utility's swap script waits for the app to quit and installs
 * then, with no way to call it off. Saying no leaves everything as it was.
 */
export async function downloadThenInstall(steps: UpdateSteps): Promise<string> {
  await steps.download();
  if (!(await mayQuit(steps))) throw { code: NOT_INSTALLED, params: {} };
  return steps.install();
}

/** When the app saves and quits, in milliseconds from now; `null` when it stays open: an update
 * that was refused, or failed, changed nothing. */
export function quitDelay(opened: string | null): number | null {
  switch (opened) {
    case "installing":
      return INSTALL_QUIT_AFTER_MS;
    case "macos-closes":
      return MAC_QUIT_AFTER_MS;
    case "windows":
      return 1000;
    default:
      return null;
  }
}
