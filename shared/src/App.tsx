import { lazy, Suspense } from "react";
import { useApp } from "./lib/useApp.ts";
import { TabBar } from "./components/TabBar.tsx";
import { Workspace } from "./components/Panes.tsx";
import { FileSidebar } from "./components/FileSidebar.tsx";
import { ContextMenu, DeleteConfirmView, DialogView, Notices, Palette } from "./components/Overlays.tsx";

// Lazy-loaded heavy overlays so initial paint & startup-to-first-prompt stay minimal.
const SettingsView = lazy(() => import("./components/Settings.tsx").then((m) => ({ default: m.SettingsView })));
const FilePreview = lazy(() => import("./components/FilePreview.tsx"));
const CheatSheet = lazy(() => import("./components/CheatSheet.tsx"));
const WorkflowEditor = lazy(() => import("./components/WorkflowEditor.tsx"));

export function App() {
  const s = useApp();
  if (!s.ready) return null;
  const sideRight = s.settings.sidebarSide === "right";
  return (
    <div className="app">
      <TabBar />
      <Notices />
      <div className={"main-shell" + (sideRight ? " sidebar-right" : "")}>
        {!sideRight && <FileSidebar />}
        <Workspace />
        {sideRight && <FileSidebar />}
      </div>
      {s.overlay === "palette" && <Palette />}
      <Suspense fallback={null}>
        {s.overlay === "settings" && <SettingsView />}
        {s.overlay === "cheatsheet" && <CheatSheet />}
        {s.overlay === "workflow-editor" && <WorkflowEditor />}
        {s.preview && <FilePreview />}
      </Suspense>
      <DialogView />
      <DeleteConfirmView />
      <ContextMenu />
    </div>
  );
}
