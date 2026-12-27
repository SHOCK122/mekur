import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App.js";
import { ensureTemporal } from "./lib/temporal.js";
import "./index.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

const root = ReactDOM.createRoot(rootElement);
// If it can't be fetched, the app still opens; what needs it fails on its
// own, and says so.
void ensureTemporal()
  .catch(() => {})
  .then(() =>
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    )
  );
