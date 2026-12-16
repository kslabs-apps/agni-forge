// What the window does after "Download and install" (Rust's `updates.rs`, ks-utility's update store).
import { INSTALL_QUIT_AFTER_MS, MAC_QUIT_AFTER_MS } from "ks-utility";

/** Rust's message for a version that was put back before because it did not start; Retry installs it anyway. */
export const PREVIOUSLY_FAILED = "update.previouslyFailed";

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
