import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installGlobalErrorCapture } from "./lib/errorContext";
import "./styles/app.css";

installGlobalErrorCapture();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
