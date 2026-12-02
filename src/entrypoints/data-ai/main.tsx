import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../ui/styles.css";
import "../../ui/data-ai.css";
import { DataAi } from "../../ui/DataAi";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DataAi />
  </StrictMode>,
);
