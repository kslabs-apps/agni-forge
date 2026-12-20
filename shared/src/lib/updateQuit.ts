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

/** How long the quit waits for the session to be saved: a save that hangs must not keep the app open. */
export const SAVE_LIMIT_MS = 3000;

export interface QuitSteps {
  /** Keeps this window's layout. */
  save(): Promise<void>;
  /** Ends the app (Rust: every window's layout, the programs, then the process). */
  quit(): Promise<void>;
}

/**
 * After `updateThenQuit` answered with a time: once it is over, saves and ends the app. Whatever the
 * save does (fails, hangs), the app ends, because ks-utility's swap script waits for that and gives
 * up after two minutes (Karya Code's CD-016). Called before anything else that could fail.
 */
export function quitAfterUpdate(delay: number, steps: QuitSteps): void {
  setTimeout(() => {
    const saved = steps.save().catch(() => {});
    const limit = new Promise<void>((done) => setTimeout(done, SAVE_LIMIT_MS));
    void Promise.race([saved, limit]).then(() => steps.quit());
  }, delay);
}
