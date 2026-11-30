import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { useDb } from "./store";
import "@fontsource/space-grotesk/400.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles.css";

// Handy for poking at the store from the browser console (and for UI tests).
(window as unknown as { glassdb: typeof useDb }).glassdb = useDb;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
