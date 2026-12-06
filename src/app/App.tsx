// ╔══════════════════════════════════════╗
// ║  Nexis Lens                          ║
// ║  Ryan Wetzstein · 2026               ║
// ╚══════════════════════════════════════╝

import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { GlassBackdrop, ResizeHandles, ThemeProvider } from "@nexis/design";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useKeybindings } from "@/modules/commands/keymap";
import { GestureController } from "@/modules/gestures/GestureController";
import { ArmedRing, GestureHud } from "@/modules/gestures/GestureHud";
import { GestureSimulator } from "@/modules/gestures/GestureSimulator";
import { TrackingOverlay } from "@/modules/gestures/TrackingOverlay";
import { Overview } from "@/modules/overview/Overview";
import { SettingsDialog } from "@/modules/settings/SettingsDialog";
import { Sidebar } from "@/modules/shell/Sidebar";
import { Stage } from "@/modules/shell/Stage";
import { StatusBar } from "@/modules/shell/StatusBar";
import { TitleBar } from "@/modules/shell/TitleBar";
import { useAppCommands } from "@/modules/shell/useAppCommands";
import { useUi } from "@/modules/shell/uiStore";
import { TabBar } from "@/modules/tabs/TabBar";
import { Welcome } from "@/modules/welcome/Welcome";
import { useWorkspace } from "@/modules/workspace/store";

function Shell() {
  useKeybindings();
  useAppCommands();
  const workspace = useWorkspace((s) => s.workspace);
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const presenting = useUi((s) => s.presenting);

  return (
    // data-app-shell + GlassBackdrop: window glass (design R6.10). The chrome
    // turns to glass over the backdrop; documents keep an opaque ground (Stage).
    <div data-app-shell className="relative flex h-full flex-col bg-background text-foreground">
      <GlassBackdrop />
      {!presenting && <TitleBar />}
      <div className="flex min-h-0 flex-1">
        {workspace && sidebarOpen && <Sidebar />}
        <main className="zoom-content relative flex min-w-0 flex-1 flex-col">
          {workspace ? (
            <>
              <TabBar />
              <Stage />
            </>
          ) : (
            <Welcome />
          )}
          <Overview />
          <ArmedRing />
          <GestureHud />
        </main>
      </div>
      {!presenting && <StatusBar />}
      <GestureController />
      <GestureSimulator />
      <TrackingOverlay />
      <SettingsDialog />
    </div>
  );
}

export default function App() {
  return (
    // Window glass on by default; Settings → Appearance turns it off or changes it.
    <ThemeProvider defaultMode="system" defaultGlassChrome="regular">
      {/* The package animates with `m` components, which need LazyMotion's
          features (design SCAFFOLDING.md); without it every gliding pill freezes.
          Not strict: Lens's own pieces still use motion.* */}
      <LazyMotion features={domAnimation}>
        <MotionConfig reducedMotion="user" transition={{ duration: 0.2 }}>
          <TooltipProvider>
            <Shell />
            <Toaster position="top-right" />
            <ResizeHandles />
          </TooltipProvider>
        </MotionConfig>
      </LazyMotion>
    </ThemeProvider>
  );
}
