import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { JoinGate } from "./roleplay/JoinPage";
import { startTheme } from "./theme/theme";
import "./theme/tokens.css";
import "./styles.css";
import { applyStoredCampaignWorkbenchPreferences } from "./components/rpg/play/campaignWorkbenchPreferences";

startTheme();
applyStoredCampaignWorkbenchPreferences();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <JoinGate>
      <App />
    </JoinGate>
  </React.StrictMode>,
);
