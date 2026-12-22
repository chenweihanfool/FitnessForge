import { Switch, Route, Link, Router as WouterRouter, useLocation } from "wouter";
import { BASE_PATH } from "@/lib/basePath";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { VersionHistoryDialog } from "@/components/version-history-dialog";
import { QuickLogDialog } from "@/components/quick-log-dialog";
import { MobileBottomNav } from "@/components/mobile-bottom-nav";
import { OfflineSyncBadge } from "@/components/offline-sync-badge";
import { RestTimerFloating } from "@/components/training/rest-timer";
import { WorkoutOverlay } from "@/components/training/workout-overlay";
import { Plus, Home } from "lucide-react";
import { useWorkout } from "@/lib/workout-store";
import { changelog } from "@/data/changelog";
import { useState } from "react";
import { useAuth, AuthProvider } from "@/hooks/use-auth";
import TodayPage from "@/pages/today";
import Dashboard from "@/pages/dashboard";
import Exercises from "@/pages/exercises";
import ExerciseStatsPage from "@/pages/exercise-stats";
import Entries from "@/pages/entries";
import Career from "@/pages/career";
import WeeklyReportPage from "@/pages/weekly-report";
import ScoreLabPage from "@/pages/score-lab";
import PeriodReportPage from "@/pages/period-report";
import ImportPage from "@/pages/import";
import ExportPage from "@/pages/export";
import SettingsPage from "@/pages/settings";
import AdminPage from "@/pages/admin";
import LoginPage from "@/pages/login";
import NotFound from "@/pages/not-found";

function Router() {
  return (
    <Switch>
      <Route path="/" component={TodayPage} />
      <Route path="/analysis" component={Dashboard} />
      <Route path="/exercises/:id/stats" component={ExerciseStatsPage} />
      <Route path="/exercises" component={Exercises} />
      <Route path="/entries" component={Entries} />
      <Route path="/report/period" component={PeriodReportPage} />
      <Route path="/report" component={WeeklyReportPage} />
      <Route path="/score-lab" component={ScoreLabPage} />
      <Route path="/career" component={Career} />
      <Route path="/import" component={ImportPage} />
      <Route path="/export" component={ExportPage} />
      <Route path="/settings" component={SettingsPage} />
      <Route path="/admin" component={AdminPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function AppShell() {
  const [showChangelog, setShowChangelog] = useState(false);
  const [showQuickLog, setShowQuickLog] = useState(false);
  const [, setLocation] = useLocation();
  const { open: workoutOpen } = useWorkout();
  const latestVersion = changelog[0]?.version ?? "";
  const { user, isLoggedIn, isWhitelisted, isAdmin, isLoading } = useAuth();

  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-muted-foreground text-sm animate-pulse">載入中…</div>
      </div>
    );
  }

  if (!isLoggedIn) {
    return <LoginPage />;
  }

  if (!isWhitelisted && !isAdmin) {
    return <LoginPage isWhitelistDenied username={user?.username} />;
  }

  return (
    <SidebarProvider style={style as React.CSSProperties}>
      <div className="flex h-screen w-full">
        <AppSidebar />
        <div className="flex flex-col flex-1 overflow-hidden">
          <header className="flex h-14 items-center justify-between gap-4 border-b bg-background px-4 lg:px-6 shrink-0">
            <div className="flex items-center gap-2">
              <SidebarTrigger data-testid="button-sidebar-toggle" />
              <Button size="icon" variant="ghost" data-testid="button-home" asChild>
                <Link href="/">
                  <Home className="h-4 w-4" />
                </Link>
              </Button>
              <button
                onClick={() => setShowChangelog(true)}
                data-testid="button-version-badge"
                className="focus:outline-none"
              >
                <Badge variant="outline" className="font-mono text-xs cursor-pointer no-default-active-elevate">
                  {latestVersion}
                </Badge>
              </button>
            </div>
            <div className="flex items-center gap-2">
              <OfflineSyncBadge />
              <Button
                size="icon"
                variant="default"
                className="hidden md:inline-flex"
                data-testid="button-quick-add"
                onClick={() => setShowQuickLog(true)}
              >
                <Plus className="h-4 w-4" />
              </Button>
              <ThemeToggle />
            </div>
          </header>
          <main className="flex-1 overflow-auto p-4 lg:p-6">
            <Router />
          </main>
          <MobileBottomNav onQuickAdd={() => setShowQuickLog(true)} />
        </div>
      </div>

      {!workoutOpen && <RestTimerFloating />}
      <WorkoutOverlay />

      <VersionHistoryDialog entries={changelog} open={showChangelog} onOpenChange={setShowChangelog} />

      <QuickLogDialog
        open={showQuickLog}
        onOpenChange={setShowQuickLog}
        onSelectExercise={(exerciseId) => setLocation(`/entries?addExercise=${exerciseId}`)}
      />
    </SidebarProvider>
  );
}

export default function App() {
  return (
    <WouterRouter base={BASE_PATH}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <AuthProvider>
            <AppShell />
            <Toaster />
          </AuthProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </WouterRouter>
  );
}
