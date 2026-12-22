import { Switch, Route, Router as WouterRouter } from "wouter";
import { BASE_PATH } from "@/lib/basePath";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OfflineSyncBadge } from "@/components/offline-sync-badge";
import { RestTimerFloating } from "@/components/training/rest-timer";
import { WorkoutOverlay } from "@/components/training/workout-overlay";
import { PlaceNav, SubPage, useZoneAndDay } from "@/components/v5/frame";
import { NoteDialog } from "@/components/v5/note-dialog";
import { RunWalkOverlay } from "@/components/v5/run-walk";
import { useRunWalk } from "@/lib/run-walk-store";
import { useWorkout } from "@/lib/workout-store";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { useAuth, AuthProvider } from "@/hooks/use-auth";
import WeekPage from "@/pages/week";
import LogPage from "@/pages/log";
import ProgressPage from "@/pages/progress";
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

const sub = (Page: ComponentType) =>
  function Framed() {
    return (
      <SubPage>
        <Page />
      </SubPage>
    );
  };
// 在模組層包好，重新繪製時才不會整頁重掛
const SUB = {
  analysis: sub(Dashboard),
  exerciseStats: sub(ExerciseStatsPage),
  exercises: sub(Exercises),
  entries: sub(Entries),
  period: sub(PeriodReportPage),
  report: sub(WeeklyReportPage),
  scoreLab: sub(ScoreLabPage),
  career: sub(Career),
  import: sub(ImportPage),
  export: sub(ExportPage),
  admin: sub(AdminPage),
  notFound: sub(NotFound),
};

function Router() {
  return (
    <Switch>
      <Route path="/" component={WeekPage} />
      <Route path="/log" component={LogPage} />
      <Route path="/progress" component={ProgressPage} />
      <Route path="/settings" component={SettingsPage} />
      <Route path="/analysis" component={SUB.analysis} />
      <Route path="/exercises/:id/stats" component={SUB.exerciseStats} />
      <Route path="/exercises" component={SUB.exercises} />
      <Route path="/entries" component={SUB.entries} />
      <Route path="/report/period" component={SUB.period} />
      <Route path="/report" component={SUB.report} />
      <Route path="/score-lab" component={SUB.scoreLab} />
      <Route path="/career" component={SUB.career} />
      <Route path="/import" component={SUB.import} />
      <Route path="/export" component={SUB.export} />
      <Route path="/admin" component={SUB.admin} />
      <Route component={SUB.notFound} />
    </Switch>
  );
}

/** N＝記一筆；空白鍵＝全螢幕裡的主要按鈕（做完這組、直接下一組、暫停） */
function useShortcuts(onNote: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"]')) return;
      const main = document.querySelector<HTMLButtonElement>(".f-full [data-main]");
      if (e.code === "Space" && main) {
        // 焦點在別的按鈕上時，空白鍵照瀏覽器原本的意思按那個按鈕
        if (el.tagName === "BUTTON" && el !== main) return;
        e.preventDefault();
        if (!e.repeat) main.click();
      } else if (e.key.toLowerCase() === "n" && !document.querySelector(".f-full")) {
        e.preventDefault();
        onNote();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNote]);
}

function AppShell() {
  const { user, isLoggedIn, isWhitelisted, isAdmin, isLoading } = useAuth();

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

  return <Main />;
}

const openNote = { current: () => {} };
const triggerNote = () => openNote.current();

function Main() {
  const [note, setNote] = useState(false);
  openNote.current = () => setNote(true);
  const { open: workoutOpen } = useWorkout();
  const { open: runOpen } = useRunWalk();
  useZoneAndDay();
  useShortcuts(triggerNote);
  const full = workoutOpen || runOpen;
  const page = useRef<HTMLDivElement>(null);
  // 全螢幕開著時，後面的頁面不能被 Tab 到；焦點移進去，空白鍵才會作用在主要按鈕
  useEffect(() => {
    if (!full) return;
    const back = document.activeElement as HTMLElement | null;
    page.current?.setAttribute("inert", "");
    document.querySelector<HTMLElement>(".f-full")?.focus({ preventScroll: true });
    return () => {
      page.current?.removeAttribute("inert");
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, [full]);
  return (
    <div className="f-app">
      <div ref={page} className="contents">
        <Router />
        <PlaceNav onNote={triggerNote} />
      </div>
      <div className="fixed right-3 top-[calc(8px+env(safe-area-inset-top,0px))] z-40"><OfflineSyncBadge /></div>
      {!workoutOpen && !runOpen && <RestTimerFloating />}
      <WorkoutOverlay />
      <RunWalkOverlay />
      <NoteDialog open={note} onOpenChange={setNote} />
    </div>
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
