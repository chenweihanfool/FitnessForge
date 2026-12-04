import type { Express } from "express";
import { storage } from "../storage";
import { createWorkoutEntrySchema, insertWorkoutEntrySchema } from "@shared/schema";

export function registerEntryRoutes(app: Express) {
  // ==================== 运动记录 API ====================

  // 获取所有运动记录
  app.get("/api/entries", async (req, res) => {
    try {
      const entries = await storage.getWorkoutEntries();
      res.json(entries);
    } catch (error) {
      res.status(500).json({ error: "取得記錄列表失敗" });
    }
  });

  app.get("/api/entries/current-week-steps", async (req, res) => {
    try {
      const allExercises = await storage.getExercises();
      const stepsExercise = allExercises.find(e => e.name === '每周平均步数');
      if (!stepsExercise) {
        return res.json(null);
      }

      const TAIPEI_OFFSET = 8 * 60 * 60 * 1000;
      const now = new Date();
      const taipeiTimestamp = now.getTime() + TAIPEI_OFFSET;
      const taipeiDate = new Date(taipeiTimestamp);
      const taipeiDay = taipeiDate.getUTCDay();
      const diffToMonday = taipeiDay === 0 ? 6 : taipeiDay - 1;
      const mondayTaipei = new Date(Date.UTC(
        taipeiDate.getUTCFullYear(), taipeiDate.getUTCMonth(), taipeiDate.getUTCDate() - diffToMonday, 0, 0, 0, 0
      ));
      const weekStart = new Date(mondayTaipei.getTime() - TAIPEI_OFFSET);
      const sundayTaipei = new Date(Date.UTC(
        taipeiDate.getUTCFullYear(), taipeiDate.getUTCMonth(), taipeiDate.getUTCDate() - diffToMonday + 6, 23, 59, 59, 999
      ));
      const weekEnd = new Date(sundayTaipei.getTime() - TAIPEI_OFFSET);

      const entries = await storage.getWorkoutEntries();
      const stepsEntries = entries.filter(e => {
        if (e.exerciseId !== stepsExercise.id) return false;
        const d = new Date(e.date);
        return d >= weekStart && d <= weekEnd;
      });

      if (stepsEntries.length === 0) {
        return res.json(null);
      }

      // 手動輸入永遠優先於系統自動同步值；本週若無手動記錄才採用自動值
      const manualEntries = stepsEntries.filter(e => e.source !== "auto");
      const candidates = manualEntries.length > 0 ? manualEntries : stepsEntries;
      const mostRecent = candidates.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())[0];
      res.json({
        id: mostRecent.id,
        exerciseId: stepsExercise.id,
        value: mostRecent.value,
        dailyAverage: Math.round(mostRecent.value / 7),
        date: mostRecent.date,
        source: mostRecent.source ?? "manual",
        sourceDays: mostRecent.sourceDays ?? null,
      });
    } catch (error) {
      console.error("取得本週步數失敗:", error);
      res.status(500).json({ error: "取得本週步數失敗" });
    }
  });

  // 获取单个运动记录
  app.get("/api/entries/:id", async (req, res) => {
    try {
      const entry = await storage.getWorkoutEntry(req.params.id);
      if (!entry) {
        return res.status(404).json({ error: "記錄不存在" });
      }
      res.json(entry);
    } catch (error) {
      res.status(500).json({ error: "取得記錄失敗" });
    }
  });

  // 创建运动记录
  // body 可帶前端產生的 id（UUID）：離線佇列重送用，同一個 id 已寫入就回 200 與既有那筆，不重複新增
  app.post("/api/entries", async (req, res) => {
    try {
      const { id, ...validatedData } = createWorkoutEntrySchema.parse(req.body);
      if (id) {
        const { entry, created } = await storage.createWorkoutEntryIdempotent(id, validatedData);
        return res.status(created ? 201 : 200).json(entry);
      }
      const entry = await storage.createWorkoutEntry(validatedData);
      res.status(201).json(entry);
    } catch (error) {
      console.error("建立記錄失敗:", error);
      res.status(400).json({ error: "建立記錄失敗，請檢查輸入資料", details: error instanceof Error ? error.message : String(error) });
    }
  });

  // 更新运动记录
  const handleUpdateEntry = async (req: any, res: any) => {
    try {
      const validatedData = insertWorkoutEntrySchema.parse(req.body);
      const entry = await storage.updateWorkoutEntry(req.params.id, validatedData);
      if (!entry) {
        return res.status(404).json({ error: "記錄不存在" });
      }
      res.json(entry);
    } catch (error) {
      console.error("更新記錄失敗:", error);
      res.status(400).json({ error: "更新記錄失敗，請檢查輸入資料", details: error instanceof Error ? error.message : String(error) });
    }
  };
  app.patch("/api/entries/:id", handleUpdateEntry);
  app.put("/api/entries/:id", handleUpdateEntry);

  // 删除运动记录
  app.delete("/api/entries/:id", async (req, res) => {
    try {
      const success = await storage.deleteWorkoutEntry(req.params.id);
      if (!success) {
        return res.status(404).json({ error: "記錄不存在" });
      }
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ error: "刪除記錄失敗" });
    }
  });
}
