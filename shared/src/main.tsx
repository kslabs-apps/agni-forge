import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { App } from "./App.tsx";
import { app } from "./lib/app.ts";
import { errorText } from "./lib/i18n.ts";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

const started = app.start();
started.catch((e) => {
  document.body.textContent = errorText(e);
  console.error(e);
});

// Only a DEV build with the self-test has this; anywhere else the bundler drops it (vite.config.ts).
if (__KS_SELFTEST__) void import("./lib/selftest.ts").then((m) => started.then(m.runSelfTest, m.startFailed));
