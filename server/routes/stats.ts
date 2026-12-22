import type { Express } from "express";
import { parsePeriodKey } from "@shared/training/period-report";
import { storage } from "../storage";

export function registerStatsRoutes(app: Express) {
  // ==================== 统计和分析 API ====================

  // 获取当前周统计和排名
  app.get("/api/stats/ranking", async (req, res) => {
    try {
      const rankingData = await storage.getRankingData();
      res.json(rankingData);
    } catch (error) {
      res.status(500).json({ error: "取得排名資料失敗" });
    }
  });

  // 本週步數活動量加成（動態門檻）
  app.get("/api/stats/steps-bonus", async (_req, res) => {
    try {
      res.json(await storage.getStepsBonus());
    } catch (error) {
      console.error("取得步數加成失敗:", error);
      res.status(500).json({ error: "取得步數加成失敗" });
    }
  });

  // 获取排名详情（前后2名）
  app.get("/api/stats/ranking-detail", async (req, res) => {
    try {
      const metric = req.query.metric as string;
      if (!metric || !['total', 'strength', 'cardio', 'activity'].includes(metric)) {
        return res.status(400).json({ error: "無效的metric參數，必須是total、strength、cardio或activity之一" });
      }
      const detail = await storage.getRankingDetail(metric as 'total' | 'strength' | 'cardio' | 'activity');
      res.json(detail);
    } catch (error) {
      res.status(500).json({ error: "取得排名詳情失敗" });
    }
  });

  // 获取所有周趋势数据
  app.get("/api/stats/trends", async (req, res) => {
    try {
      const trends = await storage.getAllWeeklyStats();
      res.json(trends);
    } catch (error) {
      res.status(500).json({ error: "取得趨勢資料失敗" });
    }
  });

  // 获取本周详细统计
  app.get("/api/stats/current-week-details", async (req, res) => {
    try {
      const details = await storage.getCurrentWeekDetails();
      res.json(details);
    } catch (error) {
      res.status(500).json({ error: "取得本週詳細資料失敗" });
    }
  });

  // 获取本周分类统计
  app.get("/api/stats/category-breakdown", async (req, res) => {
    try {
      const rankingData = await storage.getRankingData();
      const weekStart = new Date(rankingData.currentWeek.weekStart);
      const weekEnd = new Date(rankingData.currentWeek.weekEnd);
      const weeklyStats = await storage.getWeeklyStats(weekStart, weekEnd);
      
      const rawSum = weeklyStats.strengthValue + weeklyStats.cardioValue + weeklyStats.activityValue;
      const breakdown = [
        {
          category: "力量",
          value: weeklyStats.strengthValue,
          percentage: rawSum > 0 
            ? (weeklyStats.strengthValue / rawSum) * 100 
            : 0,
        },
        {
          category: "有氧",
          value: weeklyStats.cardioValue,
          percentage: rawSum > 0 
            ? (weeklyStats.cardioValue / rawSum) * 100 
            : 0,
        },
        {
          category: "活动量",
          value: weeklyStats.activityValue,
          percentage: rawSum > 0 
            ? (weeklyStats.activityValue / rawSum) * 100 
            : 0,
        },
      ]
        .filter(item => item.value > 0) // 只返回有值的分类
        .sort((a, b) => b.value - a.value); // 按基准值降序排序
      
      res.json(breakdown);
    } catch (error) {
      res.status(500).json({ error: "取得分類統計失敗" });
    }
  });

  // 获取特定运动类型的周平均值
  app.get("/api/stats/exercise-average/:exerciseId", async (req, res) => {
    try {
      const average = await storage.getExerciseWeeklyAverage(req.params.exerciseId);
      res.json({ average });
    } catch (error) {
      res.status(500).json({ error: "取得運動週平均值失敗" });
    }
  });

  // 获取本周各运动类型进度和推荐
  app.get("/api/stats/weekly-progress", async (req, res) => {
    try {
      const progress = await storage.getWeeklyProgress();
      res.json(progress);
    } catch (error) {
      res.status(500).json({ error: "取得本週進度失敗" });
    }
  });

  // 获取本周每日贡献度热点图数据
  app.get("/api/stats/daily-contributions", async (req, res) => {
    try {
      const contributions = await storage.getDailyContributions();
      res.json(contributions);
    } catch (error) {
      res.status(500).json({ error: "取得每日貢獻度失敗" });
    }
  });

  // 获取指定日期的锻炼记录
  app.get("/api/stats/entries-by-date", async (req, res) => {
    try {
      const { date } = req.query;
      if (!date || typeof date !== 'string') {
        return res.status(400).json({ error: "缺少日期參數" });
      }
      const entries = await storage.getEntriesByDate(date);
      res.json(entries);
    } catch (error) {
      res.status(500).json({ error: "取得當日鍛鍊記錄失敗" });
    }
  });

  // 获取指定周的详细数据
  app.get("/api/stats/week-details", async (req, res) => {
    try {
      const { weekStart } = req.query;
      
      if (!weekStart || typeof weekStart !== 'string') {
        return res.status(400).json({ error: "缺少weekStart參數" });
      }

      // 验证日期格式
      const date = new Date(weekStart);
      if (isNaN(date.getTime())) {
        return res.status(400).json({ error: "weekStart日期格式無效" });
      }

      const details = await storage.getWeekDetails(weekStart);
      res.json(details);
    } catch (error) {
      console.error("取得週詳細資料失敗:", error);
      res.status(500).json({ error: "取得週詳細資料失敗" });
    }
  });

  // 週報告；沒帶 weekStart 就給最近一個已結束的週
  app.get("/api/stats/weekly-report", async (req, res) => {
    try {
      const { weekStart } = req.query;
      if (weekStart !== undefined && (typeof weekStart !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart))) {
        return res.status(400).json({ error: "weekStart 必須是 YYYY-MM-DD" });
      }
      const report = await storage.getWeeklyReport(weekStart as string | undefined);
      res.json(report);
    } catch (error) {
      console.error("產生週報告失敗:", error);
      res.status(500).json({ error: "產生週報告失敗" });
    }
  });

  // 月／季回顧；沒帶 key 就給最近一個已結束的期間
  app.get("/api/stats/period-report", async (req, res) => {
    try {
      const { type, key } = req.query;
      if (type !== "month" && type !== "quarter") {
        return res.status(400).json({ error: "type 必須是 month 或 quarter" });
      }
      if (key !== undefined && (typeof key !== "string" || !parsePeriodKey(type, key))) {
        return res.status(400).json({ error: type === "month" ? "key 必須是 YYYY-MM" : "key 必須是 YYYY-Qn" });
      }
      res.json(await storage.getPeriodReport(type, key as string | undefined));
    } catch (error) {
      console.error("產生月／季回顧失敗:", error);
      res.status(500).json({ error: "產生月／季回顧失敗" });
    }
  });

  // 5.0 新公式試算：跟現行每週總分、名次、疲勞判定並列（不套用）
  app.get("/api/stats/score-comparison", async (_req, res) => {
    try {
      res.json(await storage.getScoreComparison());
    } catch (error) {
      console.error("產生新舊公式比較失敗:", error);
      res.status(500).json({ error: "產生新舊公式比較失敗" });
    }
  });

  // 肌群歷史（每週達成率、進步判定、區間比較、連續達標）
  app.get("/api/stats/muscle-history", async (_req, res) => {
    try {
      res.json(await storage.getMuscleHistory());
    } catch (error) {
      console.error("產生肌群歷史失敗:", error);
      res.status(500).json({ error: "產生肌群歷史失敗" });
    }
  });

  // 获取生涯全览数据
  app.get("/api/stats/career-overview", async (req, res) => {
    try {
      const overview = await storage.getCareerOverview();
      res.json(overview);
    } catch (error) {
      console.error("取得生涯全覽失敗:", error);
      res.status(500).json({ error: "取得生涯全覽失敗" });
    }
  });

  // 获取本周各肌群训练统计
  app.get("/api/stats/muscle-group-weekly", async (req, res) => {
    try {
      const stats = await storage.getMuscleGroupWeeklyStats();
      res.json(stats);
    } catch (error) {
      console.error("取得肌群週統計失敗:", error);
      res.status(500).json({ error: "取得肌群週統計失敗" });
    }
  });

  // 获取肌群历史统计数据
  app.get("/api/stats/muscle-group-history", async (req, res) => {
    try {
      const history = await storage.getWeeklyMuscleStatsHistory();
      res.json(history);
    } catch (error) {
      console.error("取得肌群歷史統計失敗:", error);
      res.status(500).json({ error: "取得肌群歷史統計失敗" });
    }
  });

  // 获取肌群平均值统计
  app.get("/api/stats/muscle-group-averages", async (req, res) => {
    try {
      const averages = await storage.getMuscleGroupAverages();
      res.json(averages);
    } catch (error) {
      console.error("取得肌群平均值失敗:", error);
      res.status(500).json({ error: "取得肌群平均值失敗" });
    }
  });
}
