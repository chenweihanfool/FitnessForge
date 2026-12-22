import type { Express } from "express";
import { RUN_WALK_LEVELS } from "@shared/training/run-walk";
import { storage } from "../storage";

async function readSettings() {
  const [settings, { formula, weights }] = await Promise.all([storage.getAllUserSettings(), storage.getScoring()]);
  const level = parseInt(settings["runWalkLevel"] ?? "", 10);
  return {
    strengthWeight: weights.strength,
    cardioWeight: weights.cardio,
    activityWeight: weights.activity,
    scoreFormula: formula,
    // null = 還沒用過跑走教練，前端依最近幾次的跑步比例推一個起點
    runWalkLevel: Number.isInteger(level) ? level : null,
    runWalkDone: parseInt(settings["runWalkDone"] ?? "0", 10) || 0,
  };
}

export function registerSettingsRoutes(app: Express) {
  // ==================== 用户设置 API ====================

  app.get("/api/settings", async (_req, res) => {
    try {
      res.json(await readSettings());
    } catch (error) {
      console.error("取得設定失敗:", error);
      res.status(500).json({ error: "取得設定失敗" });
    }
  });

  // 配分與公式可以只送其中一種
  app.post("/api/settings", async (req, res) => {
    try {
      const { strengthWeight, cardioWeight, activityWeight, scoreFormula } = req.body ?? {};
      if (scoreFormula !== undefined && scoreFormula !== "new" && scoreFormula !== "old") {
        return res.status(400).json({ error: "公式只能是 new 或 old" });
      }
      const hasWeights = strengthWeight !== undefined || cardioWeight !== undefined || activityWeight !== undefined;
      if (!hasWeights && scoreFormula === undefined) return res.status(400).json({ error: "沒有要改的設定" });
      if (hasWeights) {
        const [s, c, a] = [strengthWeight, cardioWeight, activityWeight].map(Number);
        if (![s, c, a].every((n) => Number.isFinite(n) && n >= 0)) {
          return res.status(400).json({ error: "權重必須是非負數" });
        }
        if (Math.abs(s + c + a - 100) > 0.01) {
          return res.status(400).json({ error: "權重總和必須為100" });
        }
        await storage.setUserSetting("strengthWeight", String(s));
        await storage.setUserSetting("cardioWeight", String(c));
        await storage.setUserSetting("activityWeight", String(a));
      }
      if (scoreFormula !== undefined) await storage.setUserSetting("scoreFormula", scoreFormula);
      res.json({ success: true, ...(await readSettings()) });
    } catch (error) {
      console.error("儲存設定失敗:", error);
      res.status(500).json({ error: "儲存設定失敗" });
    }
  });

  // 跑走教練的進度：第幾階、這一階完成幾次
  app.post("/api/settings/run-walk", async (req, res) => {
    try {
      const { level, done } = req.body ?? {};
      if (!Number.isInteger(level) || level < 0 || level >= RUN_WALK_LEVELS.length || !Number.isInteger(done) || done < 0 || done > 99) {
        return res.status(400).json({ error: "跑走進度不正確" });
      }
      await storage.setUserSetting("runWalkLevel", String(level));
      await storage.setUserSetting("runWalkDone", String(done));
      res.json({ success: true, ...(await readSettings()) });
    } catch (error) {
      console.error("儲存跑走進度失敗:", error);
      res.status(500).json({ error: "儲存跑走進度失敗" });
    }
  });
}
