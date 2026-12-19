// What the window does after "Install" in the update pop-up (Rust's `updates.rs` does the work).

export interface UpdateSteps {
  /** Whether a command runs in any terminal of any window. Let it fail: `mayQuit` then asks. */
  busy(): Promise<boolean>;
  /** The question "Quit and update?"; false: keep the app open. */
  ask(): Promise<boolean>;
  /** False: there is nothing to install, and the pop-up says why. */
  download(): Promise<boolean>;
  /** The person kept the app open after the download. */
  keepOpen(): Promise<void>;
  /** The milliseconds the app stays before it must quit; null when nothing was installed. */
  install(): Promise<number | null>;
}

/** Whether the app may quit for the update: nothing runs, or the person said so. A look that failed
 * proves nothing, so it asks too. */
async function mayQuit(steps: Pick<UpdateSteps, "busy" | "ask">): Promise<boolean> {
  let busy = true;
  try {
    busy = await steps.busy();
  } catch {
    // Unknown counts as running.
  }
  return !busy || steps.ask();
}

/**
 * Looks for a running command, downloads, looks once more, and only then installs. The second look
 * cannot come later: once `install` has answered, ks-utility's swap script waits for the app to quit
 * and installs then, with no way to call it off. Saying no leaves everything as it was. Answers when
 * the app saves and quits, in milliseconds from now; null when it stays open.
 */
export async function updateThenQuit(steps: UpdateSteps): Promise<number | null> {
  if (!(await mayQuit(steps))) return null;
  if (!(await steps.download())) return null;
  if (!(await mayQuit(steps))) {
    await steps.keepOpen();
    return null;
  }
  return steps.install();
}
