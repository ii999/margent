import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles.css";
import "./ios-panels.css";
import "./windows.css";
import "./reader/views/views.css";

const root = document.getElementById("root");
if (root === null) {
  throw new Error("The page has no element with the ID root.");
}
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
