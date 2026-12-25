import "./canvas/openEarly.ts"; // Must stay first.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AppLayout } from "./components/AppLayout.tsx";
import { AuthPage } from "./pages/AuthPage.tsx";
import { BoardPage } from "./pages/BoardPage.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { JoinPage } from "./pages/JoinPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { WorkspacePage } from "./pages/WorkspacePage.tsx";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<AuthPage key="login" mode="login" />} />
        <Route path="/register" element={<AuthPage key="register" mode="register" />} />
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/workspaces/:workspaceId" element={<WorkspacePage />} />
          <Route path="/share/:token" element={<JoinPage />} />
        </Route>
        <Route element={<AppLayout full />}>
          <Route path="/boards/:boardId" element={<BoardPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
