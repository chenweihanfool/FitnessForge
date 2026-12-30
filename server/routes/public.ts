import type { Express } from "express";
import { storage } from "../storage";
import { summaryKeyGuard } from "../summaryKey";
import { resolveStepsWeek } from "@shared/training/steps-sync";

export function registerPublicRoutes(app: Express) {
  // ── Steps auto-sync endpoint (no login, protected by secret header) ───────
  // Called by an external automation (Health Sync → Google Drive → Claude) that
  // computes this week's average daily steps from however many days of data are
  // actually available so far. Stored as a 'auto' source entry so it only acts as
  // a default — any manual entry for the week always takes precedence (see
  // /api/entries/current-week-steps above).
  // 選填 weekStart（台北週一 YYYY-MM-DD）：補算剛結束的那一週；省略＝本週。
  app.post("/api/public/steps-auto-sync", async (req, res) => {
    const secret = process.env.STEPS_SYNC_SECRET;
    if (!secret || req.headers["x-steps-sync-secret"] !== secret) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const dailyAverageSteps = Number(req.body?.dailyAverageSteps);
      const daysAvailable = Number(req.body?.daysAvailable);
      if (!Number.isFinite(dailyAverageSteps) || dailyAverageSteps <= 0 || !Number.isFinite(daysAvailable) || daysAvailable <= 0) {
        return res.status(400).json({ error: "dailyAverageSteps 和 daysAvailable 必須是正數" });
      }

      const week = resolveStepsWeek(req.body?.weekStart, new Date());
      if ("error" in week) return res.status(400).json({ error: week.error });
      const { start: weekStart, end: weekEnd } = week;

      const allExercises = await storage.getExercises();
      const stepsExercise = allExercises.find(e => e.name === "每周平均步数");
      if (!stepsExercise) {
        return res.status(404).json({ error: "找不到「每週平均步數」運動類型，請先在運動管理建立" });
      }

      const entries = await storage.getWorkoutEntries();

      // Delete any manual entries for this week — auto-sync should always take precedence
      const manualEntries = entries.filter(e => {
        if (e.exerciseId !== stepsExercise.id || e.source === "auto") return false;
        const d = new Date(e.date);
        return d >= weekStart && d <= weekEnd;
      });
      // 過去的週若有手動記錄，代表使用者自己定案了：不刪、不覆蓋
      if (week.isPast && manualEntries.length > 0) {
        return res.json({ success: true, skipped: "manual", weekStart: week.weekStart });
      }
      for (const manual of manualEntries) {
        await storage.deleteWorkoutEntry(manual.id);
      }

      const existingAuto = entries.find(e => {
        if (e.exerciseId !== stepsExercise.id || e.source !== "auto") return false;
        const d = new Date(e.date);
        return d >= weekStart && d <= weekEnd;
      });

      const weeklyTotal = Math.round(dailyAverageSteps * 7);
      const payload = {
        exerciseId: stepsExercise.id,
        value: weeklyTotal,
        weightFactor: 1,
        source: "auto" as const,
        sourceDays: daysAvailable,
      };

      const saved = existingAuto
        ? await storage.updateWorkoutEntry(existingAuto.id, payload)
        : await storage.createWorkoutEntry({ ...payload, date: week.entryDate.toISOString() });

      res.json({ success: true, entry: saved, weekStart: week.weekStart, dailyAverageSteps, daysAvailable });
    } catch (error) {
      console.error("步數自動同步失敗:", error);
      res.status(500).json({ error: "步數自動同步失敗" });
    }
  });

  // ── Life-score endpoint (x-summary-key) ──────────────────────────────────
  // Returns aggregate workout metrics for the Life Integration System.
  // Called nightly by local Claude to compute the unified life score.
  app.get('/api/public/life-score', summaryKeyGuard, async (_req, res) => {
    try {
      const summary = await storage.getPublicLifeScore();
      res.json({ ...summary, timestamp: new Date().toISOString() });
    } catch (error) {
      console.error('Error in /api/public/life-score:', error);
      res.status(500).json({ message: String(error) });
    }
  });

  // ── Public summary endpoint (no auth) ─────────────────────────────────────
  // Compact weekly score / trend / muscle-group breakdown for external
  // dashboards (Aiportal's system-overview cards).
  app.get('/api/public/summary', summaryKeyGuard, async (_req, res) => {
    try {
      const summary = await storage.getPublicSummary();
      res.json({ ...summary, updatedAt: new Date().toISOString() });
    } catch (error) {
      console.error('Error in /api/public/summary:', error);
      res.status(500).json({ message: String(error) });
    }
  });
}
