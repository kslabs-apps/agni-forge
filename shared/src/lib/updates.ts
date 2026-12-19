// App updates (specs/plan.md, 6). Rust checks, downloads and installs (src-tauri/src/updates.rs)
// and owns the state, the same for every window; ks-utility's Updates section and pop-up show it
// (ks-utility typescript/src/updatesSection.ts). This file joins the two.
import { showUpdateDialog, type UpdatesDriver, type UpdatesOptions, type UpdatesState } from "ks-utility";
import { tk } from "./i18n.ts";
import { api, onUpdateState } from "./tauri.ts";

export interface Updates extends UpdatesDriver {
  /** Once, when the window is drawn: reads the state and runs the automatic check (off at first).
   * True when this window should open the pop-up now. */
  start(): Promise<boolean>;
  /** Reads the state again, after a command that answers with something else. */
  refresh(): Promise<void>;
}

/** `install`: what Install in the pop-up does; the app asks first when a command runs. */
export function createUpdates(install: () => Promise<void>): Updates {
  let state: UpdatesState = { version: "", automatic: false, status: "idle", update: null, progress: null, message: null, rolledBack: null };
  const listeners = new Set<() => void>();
  const set = (next: UpdatesState) => {
    state = next;
    for (const f of listeners) f();
  };
  const apply = async (command: Promise<UpdatesState>) => set(await command);
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setAutomatic: (on) => apply(api.updateSetAutomatic(on)),
    checkNow: () => apply(api.updateCheck()),
    install,
    notNow: () => apply(api.updateNotNow()),
    openNotes: () => api.updateOpenNotes(),
    openStorePage: () => {},
    dismissRolledBack: () => apply(api.updateDismissRolledBack()),
    refresh: () => apply(api.updateState()),
    async start() {
      await onUpdateState(set);
      set(await api.updateState());
      return api.updateOpened();
    },
  };
}

export const updatesOptions = (): UpdatesOptions => ({ t: tk, document: document as unknown as UpdatesOptions["document"] });

export const openUpdateDialog = (driver: UpdatesDriver) => showUpdateDialog(driver, updatesOptions());

/** A window-wide dialog is open: the update pop-up, or a question of the app. */
export const modalOpen = () => document.querySelector("dialog[open]") !== null;
