import {
  type Exercise,
  type InsertExercise,
  insertExerciseSchema,
  type WorkoutEntry,
  type InsertWorkoutEntry,
  type WorkoutEntryWithExercise,
  type WeeklyStats,
  type RankingData,
  type RankingDetailResponse,
  exercises,
  workoutEntries,
  weeklyMuscleStats,
  userSettings,
  users,
  whitelist,
  type User,
  type WhitelistEntry,
} from "@shared/schema";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, and, gte, lte, lt, ne, desc, sql, sum, count, isNull } from "drizzle-orm";
import { Pool } from "pg";
import { calculateBaseline, splitBaselineByCategory } from "@shared/baseline";
import { displayLabel } from "@shared/labels";
import { accumulateMuscleTotals, computeMuscleCompositeScore, computeBalanceScore, computeCoverageScore, applyActivityBonusPoints } from "@shared/muscleGroupStats";
import { computeMilestones } from "@shared/training/milestones";
import { buildMuscleDays, MUSCLE_DAYS_WINDOW, type MuscleDay } from "@shared/training/muscle-days";
import { buildMuscleHistory, type MuscleHistory } from "@shared/training/muscle-history";
import { buildScoreComparison, type ScoreComparison, measureEntries, scoreMeasured, type ScoreFormula, type ScoreWeights } from "@shared/training/week-score";
import { buildWeekBoard, type WeekBoard } from "@shared/training/week-board";
import { evaluateRollingStepsBonus, evaluateStepsBonus, toStepsBonusDetail, weeklyDailySteps, type StepsBonusDetail } from "@shared/training/steps-bonus";
import { dayIndexToDate, keyToDayIndex, taipeiDayIndex } from "@shared/training/time";
import { buildWeeklyReport, STEPS_EXERCISE_NAME, summarizeWeeklyReport, type WeeklyReport } from "@shared/training/weekly-report";
import { buildPeriodReport, summarizePeriodReport, type PeriodReport, type PeriodType } from "@shared/training/period-report";


// importExercises 的實作邏輯跟用哪個 storage 實作無關——只透過
// IStorage 本身既有的 getExercises/createExercise/updateExercise 三支方法
// 操作，兩個 class 各自的 importExercises 都直接委派到這裡，不重複寫兩份。
// 以 name 比對既有運動：找得到就整份覆蓋更新（不是 partial patch，JSON 裡
// 沒寫到的欄位會被 insertExerciseSchema 的 zod 預設值蓋掉，所以匯出的 JSON
// 要嘛帶齊全部欄位、要嘛只調整已有欄位再原樣送回，不要手動砍欄位），找不到
// 就新建。單筆驗證失敗只跳過那一筆、記進 errors，不會讓整批中斷。
async function importExercisesImpl(
  storage: Pick<IStorage, 'getExercises' | 'createExercise' | 'updateExercise'>,
  items: unknown[],
): Promise<{ created: number; updated: number; errors: string[] }> {
  const existing = await storage.getExercises();
  const byName = new Map(existing.map((e) => [e.name, e]));

  let created = 0;
  let updated = 0;
  const errors: string[] = [];

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    const label = raw && typeof raw === 'object' && 'name' in raw ? String((raw as any).name) : `#${i}`;
    const parsed = insertExerciseSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(`${label}：${parsed.error.issues.map((iss) => iss.message).join('; ')}`);
      continue;
    }
    const match = byName.get(parsed.data.name);
    if (match) {
      await storage.updateExercise(match.id, parsed.data);
      updated++;
    } else {
      const newExercise = await storage.createExercise(parsed.data);
      byName.set(newExercise.name, newExercise);
      created++;
    }
  }

  return { created, updated, errors };
}

export interface IStorage {
  // 运动类型 CRUD
  getExercises(): Promise<Exercise[]>;
  getExercise(id: string): Promise<Exercise | undefined>;
  createExercise(exercise: InsertExercise): Promise<Exercise>;
  updateExercise(id: string, exercise: InsertExercise): Promise<Exercise | undefined>;
  deleteExercise(id: string): Promise<boolean>;
  // 批次匯入運動項目參數（JSON）：以 name 比對既有運動——名稱存在就整份覆蓋
  // 更新（含尚未在 JSON 裡出現的欄位會被覆蓋成 schema 預設值，不是 partial
  // patch），不存在就新建。單筆驗證失敗不會讓整批中斷，錯誤收集在 errors
  // 裡個別回報（帶著該筆的 name/index，方便使用者知道是哪一筆要修正）。
  importExercises(items: unknown[]): Promise<{ created: number; updated: number; errors: string[] }>;

  // 运动记录 CRUD
  getWorkoutEntries(): Promise<WorkoutEntryWithExercise[]>;
  getWorkoutEntry(id: string): Promise<WorkoutEntryWithExercise | undefined>;
  createWorkoutEntry(entry: InsertWorkoutEntry, id?: string): Promise<WorkoutEntry>;
  /** 帶前端 UUID 的冪等新增：同一個 id 已存在就回傳既有那筆（created=false），不重複寫入 */
  createWorkoutEntryIdempotent(id: string, entry: InsertWorkoutEntry): Promise<{ entry: WorkoutEntry; created: boolean }>;
  updateWorkoutEntry(id: string, entry: InsertWorkoutEntry): Promise<WorkoutEntry | undefined>;
  deleteWorkoutEntry(id: string): Promise<boolean>;

  // 统计和分析
  getWeeklyStats(weekStart: Date, weekEnd: Date): Promise<WeeklyStats>;
  getAllWeeklyStats(): Promise<WeeklyStats[]>;
  getRankingData(): Promise<RankingData>;
  getRankingDetail(metric: 'total' | 'strength' | 'cardio' | 'activity'): Promise<RankingDetailResponse>;
  getCurrentWeekDetails(): Promise<{
    weekStart: string;
    weekEnd: string;
    totalBaselineValue: number;
    formula: ScoreFormula;
    weightedTotal: number;
    strengthValue: number;
    cardioValue: number;
    activityValue: number;
    strengthWeight: number;
    cardioWeight: number;
    activityWeight: number;
    entryCount: number;
    details: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      exerciseCategory: string | null;
      weightFactor: number;
      intensityFactor: number;
      count: number;
      totalValue: number;
      baselineValue: number;
    }>;
  }>;
  getExerciseWeeklyAverage(exerciseId: string): Promise<number | null>;
  getExerciseRollingAverage(exerciseId: string, weeks: number): Promise<number | null>;
  getRollingTotalStats(weeks: number): Promise<{ avg: number; weekCount: number } | null>;
  getWeeklyProgress(): Promise<{
    weekStart: string;
    weekEnd: string;
    exercises: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      exerciseCategory: string | null;
      currentWeekValue: number;
      weeklyAverage: number | null;
      difference: number | null;
      differencePercentage: number | null;
      daysSinceLastWorkout: number | null;
      currentWeekKm: number | null;
      weeklyAverageKm: number | null;
      bestWeekKm: number | null;
    }>;
    recommendations: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      reason: string;
    }>;
  }>;
  getDailyContributions(): Promise<{
    weekStart: string;
    weekEnd: string;
    dailyData: Array<{
      date: string;
      dayOfWeek: number;
      dayName: string;
      baselineValue: number;
      percentage: number;
      entryCount: number;
    }>;
    weekTotal: number;
  }>;
  getEntriesByDate(date: string): Promise<{
    date: string;
    entries: Array<{
      id: string;
      exerciseName: string;
      exerciseUnit: string;
      exerciseCategory: string | null;
      value: number;
      sets: number | null;
      baselineValue: number;
      weightFactor: number;
    }>;
    totalBaselineValue: number;
    dailyStepsBaseline: number; // 每周平均步数分配到当日的基准值
  }>;
  getWeekDetails(weekStart: string): Promise<{
    weekStart: string;
    weekEnd: string;
    year: number;
    weekNumber: number;
    totalBaselineValue: number;
    entryCount: number;
    details: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      exerciseCategory: string | null;
      weightFactor: number;
      count: number;
      totalValue: number;
      baselineValue: number;
      weeklyAverage: number | null;
      difference: number | null;
      differencePercentage: number | null;
    }>;
  }>;
  getWeeklyReport(weekStart?: string): Promise<WeeklyReport>;
  getPeriodReport(type: PeriodType, key?: string): Promise<PeriodReport>;
  // 步數活動量加成（動態門檻，依近 12 週日均步數）；weekly=true 為本週，rolling 版本週沒資料時退用上週
  getStepsBonus(): Promise<StepsBonusDetail>;
  getMuscleHistory(): Promise<MuscleHistory>;
  getScoreComparison(): Promise<ScoreComparison>;
  /** 計分設定；沒設過公式就是 5.0 的新公式 */
  getScoring(): Promise<{ formula: ScoreFormula; weights: ScoreWeights }>;
  getWeekBoard(): Promise<WeekBoard>;
  getCareerOverview(): Promise<{
    weeks: Array<{
      weekStart: string;
      weekEnd: string;
      year: number;
      weekNumber: number;
      totalScore: number;
      strengthScore: number;
      cardioScore: number;
      activityScore: number;
      stars: number;
      percentile: number;
    }>;
    totalStars: number;
    averageStars: number;
  }>;
  // weekStartStr 省略時預設本週；歷史回填（migrateHistoricalMuscleStats）需要對任意過去週計算 sets/volume。
  // weekEndStr 省略時預設「weekStart 所在那個日曆週的週日」（既有行為，呼叫端
  // 傳自然週的 weekStart 就好）；有給值時直接當結束日期用，不再套用日曆週snap
  // ——getPublicSummary() 的運動習慣指數用滾動 7 天窗口（weekStart=7 天前,
  // weekEndStr=now）取代「本週至今」時需要這個，避免週一分數必低、週日必高
  // 的問題（見 shared/muscleGroupStats.ts 的 weekProgress 註解）。
  getMuscleGroupWeeklyStats(weekStartStr?: string, weekEndStr?: string): Promise<{
    weekStart: string;
    weekEnd: string;
    muscleGroups: Array<{
      muscleGroup: string;
      totalSets: number;
      totalVolume: number;
    }>;
  }>;

  // 每周肌群统计持久化
  updateWeeklyMuscleStats(weekStart: string): Promise<void>;
  getWeeklyMuscleStatsHistory(): Promise<Array<{
    weekStart: string;
    chestValue: number;
    backValue: number;
    legsValue: number;
    shouldersValue: number;
    armsValue: number;
    coreValue: number;
    glutesValue: number;
    fullBodyValue: number;
    aerobicValue: number;
    updatedAt: Date;
  }>>;
  getMuscleGroupAverages(): Promise<{
    chestAvg: number;
    backAvg: number;
    legsAvg: number;
    shouldersAvg: number;
    armsAvg: number;
    coreAvg: number;
    glutesAvg: number;
    fullBodyAvg: number;
    aerobicAvg: number;
    weekCount: number;
  }>;
  migrateHistoricalMuscleStats(): Promise<{ migratedWeeks: number }>;
  // 用「目前」exercises 表裡的參數（movementCoefficient／intensityFactor／
  // weightFactor 等）重新計算每一筆歷史記錄的 baselineValue 並寫回資料庫，
  // 連帶更新受影響週的肌群統計——importExercises 批次調整完參數後，要靠這支
  // 才會讓歷史資料實際套用新標準，import 本身不會自動觸發（重寫全部歷史
  // baseline 是有代價的操作，交給呼叫端明確決定要不要做）。
  recalculateAllBaselines(): Promise<{ updatedEntries: number; updatedWeeks: number }>;
  convertExerciseUnit(exerciseName: string, newUnit: string, valueMultiplier: number): Promise<{ updatedExercise: boolean; updatedEntries: number }>;

  // 用户设置
  getUserSetting(key: string): Promise<string | null>;
  setUserSetting(key: string, value: string): Promise<void>;
  getAllUserSettings(): Promise<Record<string, string>>;

  // 用戶認證 & 白名單
  hasAnyUsers(): Promise<boolean>;
  getUserByGoogleId(googleUserId: string): Promise<User | null>;
  // Links a pre-existing (legacy Replit-era) user row to a Google identity by
  // matching googleEmail (if pre-set) or username === email as a fallback.
  // Returns null if no matching row exists.
  claimLegacyUserByEmail(email: string, googleUserId: string): Promise<User | null>;
  upsertGoogleUser(data: { googleUserId: string; googleEmail: string; username: string; profileImage: string | null; role?: "admin" | "user" }): Promise<User>;
  setUserAdmin(googleUserId: string): Promise<void>;
  isWhitelisted(username: string): Promise<boolean>;
  getWhitelist(): Promise<WhitelistEntry[]>;
  addToWhitelist(username: string, addedBy: string, note?: string): Promise<WhitelistEntry>;
  removeFromWhitelist(username: string): Promise<boolean>;

  // 雷達圖快照
  getPublicLifeScore(): Promise<{
    thisWeekCount: number;
    daysSinceLastWorkout: number;
    consecutiveWeeks: number;
    thisWeekBaselineValue: number;
    avgWeeklyBaselineValue: number;
    categoryCount: number;
    muscleGroupCount: number;
  }>;
  // 給外部入口網儀表板用的摘要（本週積分／趨勢／肌群分布／運動習慣綜合指數）
  getPublicSummary(): Promise<{
    weeklyScore: number;
    trendPct: number | null;
    muscleGroups: Array<{ muscleGroup: string; totalSets: number; totalVolume: number }>;
    muscleComposites: Array<{ name: string; composite: number }>;
    habitIndex: number | null;
    volumeScore: number;
    balanceScore: number | null;
    coverageScore: number | null;
    activityBonusPoints: number;
    activityBonusDetail: StepsBonusDetail;
    workoutDays: Array<{ date: string; entries: number; exercises: string[] }>;
    muscleDays: MuscleDay[];
  }>;
}

export class DbStorage implements IStorage {
  private db;
  
  // UTC+8时区偏移（毫秒）
  private readonly TAIPEI_OFFSET = 8 * 60 * 60 * 1000;

  constructor() {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
    });
    this.db = drizzle(pool);
  }
  
  // 辅助方法：获取台北时区的年月日时分秒
  private getTaipeiComponents(utcDate: Date): {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    ms: number;
    dayOfWeek: number;
  } {
    // 将UTC时间戳加8小时得到台北时间戳
    const taipeiTimestamp = utcDate.getTime() + this.TAIPEI_OFFSET;
    const taipeiDate = new Date(taipeiTimestamp);
    
    return {
      year: taipeiDate.getUTCFullYear(),
      month: taipeiDate.getUTCMonth(),
      day: taipeiDate.getUTCDate(),
      hour: taipeiDate.getUTCHours(),
      minute: taipeiDate.getUTCMinutes(),
      second: taipeiDate.getUTCSeconds(),
      ms: taipeiDate.getUTCMilliseconds(),
      dayOfWeek: taipeiDate.getUTCDay(), // 0=周日, 1=周一...
    };
  }

  // 辅助方法：从台北时区组件创建UTC Date
  private createUTCFromTaipei(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): Date {
    // 创建台北时间的UTC表示
    const taipeiDate = new Date(Date.UTC(year, month, day, hour, minute, second, ms));
    // 减去8小时偏移得到真正的UTC时间
    return new Date(taipeiDate.getTime() - this.TAIPEI_OFFSET);
  }

  // 获取台北时区的日期字符串 (YYYY-MM-DD)
  private formatTaipeiDate(date: Date): string {
    const taipei = this.getTaipeiComponents(date);
    const year = taipei.year;
    const month = String(taipei.month + 1).padStart(2, '0');
    const day = String(taipei.day).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // 运动类型方法
  async getExercises(): Promise<Exercise[]> {
    return await this.db.select().from(exercises);
  }

  async getExercise(id: string): Promise<Exercise | undefined> {
    const result = await this.db.select().from(exercises).where(eq(exercises.id, id));
    return result[0];
  }

  async createExercise(insertExercise: InsertExercise): Promise<Exercise> {
    // movementCoefficient／intensityFactor／8 個肌群百分比原本沒有寫進這裡，
    // 新建運動時這些欄位一律靜默退回 DB 預設值（1.0／0），使用者在表單上填的
    // 值完全沒被存到——這也是 recalculateAllBaselines() 裡當初會出現一份寫死
    // 「運動名稱→係數」對照表的原因：正常的建立/編輯路徑本來就存不進去，只
    // 能用一次性腳本硬改。這裡補齊，之後 importExercises／表單編輯才是真的
    // 有效的路徑。
    const result = await this.db.insert(exercises).values({
      name: insertExercise.name,
      unit: insertExercise.unit,
      weightFactor: insertExercise.weightFactor,
      category: insertExercise.category ?? null,
      splitCategory: insertExercise.splitCategory ?? null,
      splitRatio: insertExercise.splitRatio ?? 0,
      muscleChest: insertExercise.muscleChest ?? 0,
      muscleBack: insertExercise.muscleBack ?? 0,
      muscleLegs: insertExercise.muscleLegs ?? 0,
      muscleShoulders: insertExercise.muscleShoulders ?? 0,
      muscleArms: insertExercise.muscleArms ?? 0,
      muscleCore: insertExercise.muscleCore ?? 0,
      muscleGlutes: insertExercise.muscleGlutes ?? 0,
      muscleFullBody: insertExercise.muscleFullBody ?? 0,
      movementCoefficient: insertExercise.movementCoefficient ?? 1,
      intensityFactor: insertExercise.intensityFactor ?? 1,
    }).returning();
    return result[0];
  }

  async updateExercise(id: string, insertExercise: InsertExercise): Promise<Exercise | undefined> {
    // movementCoefficient／intensityFactor 原本沒有寫進這裡，編輯既有運動時
    // 這兩個欄位不管表單填什麼都會被靜默忽略、維持原值不變——同一個問題見
    // createExercise 的說明。
    const result = await this.db
      .update(exercises)
      .set({
        name: insertExercise.name,
        unit: insertExercise.unit,
        weightFactor: insertExercise.weightFactor,
        category: insertExercise.category ?? null,
        splitCategory: insertExercise.splitCategory ?? null,
        splitRatio: insertExercise.splitRatio ?? 0,
        muscleChest: insertExercise.muscleChest ?? 0,
        muscleBack: insertExercise.muscleBack ?? 0,
        muscleLegs: insertExercise.muscleLegs ?? 0,
        muscleShoulders: insertExercise.muscleShoulders ?? 0,
        muscleArms: insertExercise.muscleArms ?? 0,
        muscleCore: insertExercise.muscleCore ?? 0,
        muscleGlutes: insertExercise.muscleGlutes ?? 0,
        muscleFullBody: insertExercise.muscleFullBody ?? 0,
        movementCoefficient: insertExercise.movementCoefficient ?? 1,
        intensityFactor: insertExercise.intensityFactor ?? 1,
      })
      .where(eq(exercises.id, id))
      .returning();
    return result[0];
  }

  async importExercises(items: unknown[]): Promise<{ created: number; updated: number; errors: string[] }> {
    return importExercisesImpl(this, items);
  }

  async deleteExercise(id: string): Promise<boolean> {
    const result = await this.db.delete(exercises).where(eq(exercises.id, id));
    return result.rowCount ? result.rowCount > 0 : false;
  }

  // 运动记录方法
  async getWorkoutEntries(): Promise<WorkoutEntryWithExercise[]> {
    const result = await this.db
      .select({
        id: workoutEntries.id,
        exerciseId: workoutEntries.exerciseId,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        weightFactor: workoutEntries.weightFactor,
        loadKg: workoutEntries.loadKg,
        setDetails: workoutEntries.setDetails,
        baselineValue: workoutEntries.baselineValue,
        date: workoutEntries.date,
        notes: workoutEntries.notes,
        source: workoutEntries.source,
        sourceDays: workoutEntries.sourceDays,
        exercise: exercises,
      })
      .from(workoutEntries)
      .leftJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .orderBy(desc(workoutEntries.date));

    return result.filter(r => r.exercise !== null) as WorkoutEntryWithExercise[];
  }

  async getWorkoutEntry(id: string): Promise<WorkoutEntryWithExercise | undefined> {
    const result = await this.db
      .select({
        id: workoutEntries.id,
        exerciseId: workoutEntries.exerciseId,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        weightFactor: workoutEntries.weightFactor,
        loadKg: workoutEntries.loadKg,
        setDetails: workoutEntries.setDetails,
        baselineValue: workoutEntries.baselineValue,
        date: workoutEntries.date,
        notes: workoutEntries.notes,
        source: workoutEntries.source,
        sourceDays: workoutEntries.sourceDays,
        exercise: exercises,
      })
      .from(workoutEntries)
      .leftJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(eq(workoutEntries.id, id));

    if (result.length === 0 || !result[0].exercise) return undefined;
    return result[0] as WorkoutEntryWithExercise;
  }

  async createWorkoutEntryIdempotent(id: string, insertEntry: InsertWorkoutEntry): Promise<{ entry: WorkoutEntry; created: boolean }> {
    const findExisting = async () =>
      (await this.db.select().from(workoutEntries).where(eq(workoutEntries.id, id)))[0];
    const existing = await findExisting();
    if (existing) return { entry: existing, created: false };
    try {
      return { entry: await this.createWorkoutEntry(insertEntry, id), created: true };
    } catch (error) {
      // 兩個重送同時抵達：後到的撞主鍵（23505），回傳先寫入的那筆
      if ((error as { code?: string })?.code === "23505") {
        const winner = await findExisting();
        if (winner) return { entry: winner, created: false };
      }
      throw error;
    }
  }

  async createWorkoutEntry(insertEntry: InsertWorkoutEntry, id?: string): Promise<WorkoutEntry> {
    const date = insertEntry.date ? new Date(insertEntry.date) : new Date();
    
    const exerciseResult = await this.db
      .select({
        weightFactor: exercises.weightFactor,
        category: exercises.category,
        movementCoefficient: exercises.movementCoefficient,
        intensityFactor: exercises.intensityFactor,
        name: exercises.name,
      })
      .from(exercises)
      .where(eq(exercises.id, insertEntry.exerciseId));
    const ex = exerciseResult[0];
    const weightFactor = insertEntry.weightFactor ?? ex?.weightFactor ?? 1;
    const sets = insertEntry.sets ?? 1;
    const baselineValue = calculateBaseline(
      insertEntry.value, sets, weightFactor,
      ex?.category ?? null,
      ex?.movementCoefficient ?? 1,
      ex?.intensityFactor ?? 1,
      ex?.name ?? ''
    );
    
    const result = await this.db
      .insert(workoutEntries)
      .values({
        ...(id ? { id } : {}),
        exerciseId: insertEntry.exerciseId,
        value: insertEntry.value,
        sets: insertEntry.sets ?? null,
        weightFactor,
        loadKg: insertEntry.loadKg ?? null,
        setDetails: insertEntry.setDetails?.length ? JSON.stringify(insertEntry.setDetails) : null,
        baselineValue,
        date,
        notes: insertEntry.notes ?? null,
        source: insertEntry.source ?? "manual",
        sourceDays: insertEntry.sourceDays ?? null,
      })
      .returning();

    // 更新该周的肌群统计
    const weekStart = this.getWeekStart(date);
    await this.updateWeeklyMuscleStats(this.formatTaipeiDate(weekStart));

    return result[0];
  }

  async updateWorkoutEntry(id: string, insertEntry: InsertWorkoutEntry): Promise<WorkoutEntry | undefined> {
    // 先获取原记录以确定原来的日期（用于更新旧周的统计）
    const oldEntry = await this.db
      .select({ date: workoutEntries.date, source: workoutEntries.source })
      .from(workoutEntries)
      .where(eq(workoutEntries.id, id));
    const oldDate = oldEntry[0]?.date;

    const date = insertEntry.date ? new Date(insertEntry.date) : undefined;
    
    const exerciseResult = await this.db
      .select({
        weightFactor: exercises.weightFactor,
        category: exercises.category,
        movementCoefficient: exercises.movementCoefficient,
        intensityFactor: exercises.intensityFactor,
        name: exercises.name,
      })
      .from(exercises)
      .where(eq(exercises.id, insertEntry.exerciseId));
    const ex = exerciseResult[0];
    const weightFactor = insertEntry.weightFactor ?? ex?.weightFactor ?? 1;
    const sets = insertEntry.sets ?? 1;
    const baselineValue = calculateBaseline(
      insertEntry.value, sets, weightFactor,
      ex?.category ?? null,
      ex?.movementCoefficient ?? 1,
      ex?.intensityFactor ?? 1,
      ex?.name ?? ''
    );
    
    const result = await this.db
      .update(workoutEntries)
      .set({
        exerciseId: insertEntry.exerciseId,
        value: insertEntry.value,
        sets: insertEntry.sets ?? null,
        weightFactor,
        loadKg: insertEntry.loadKg ?? null,
        setDetails: insertEntry.setDetails?.length ? JSON.stringify(insertEntry.setDetails) : null,
        baselineValue,
        ...(date && { date }),
        notes: insertEntry.notes ?? null,
        source: insertEntry.source ?? oldEntry[0]?.source ?? "manual",
        sourceDays: insertEntry.sourceDays ?? null,
      })
      .where(eq(workoutEntries.id, id))
      .returning();

    if (result.length > 0) {
      // 更新新日期所在周的肌群统计
      const newDate = date || oldDate;
      if (newDate) {
        const newWeekStart = this.getWeekStart(newDate);
        await this.updateWeeklyMuscleStats(this.formatTaipeiDate(newWeekStart));
      }
      // 如果日期跨周了，还需要更新旧周的统计
      if (oldDate && date) {
        const oldWeekStart = this.getWeekStart(oldDate);
        const newWeekStart = this.getWeekStart(date);
        if (oldWeekStart.getTime() !== newWeekStart.getTime()) {
          await this.updateWeeklyMuscleStats(this.formatTaipeiDate(oldWeekStart));
        }
      }
    }

    return result.length > 0 ? result[0] : undefined;
  }

  async deleteWorkoutEntry(id: string): Promise<boolean> {
    // 先获取记录日期以便后续更新肌群统计
    const entry = await this.db
      .select({ date: workoutEntries.date })
      .from(workoutEntries)
      .where(eq(workoutEntries.id, id));
    const entryDate = entry[0]?.date;
    
    const result = await this.db.delete(workoutEntries).where(eq(workoutEntries.id, id));
    const deleted = result.rowCount ? result.rowCount > 0 : false;
    
    // 更新该周的肌群统计
    if (deleted && entryDate) {
      const weekStart = this.getWeekStart(entryDate);
      await this.updateWeeklyMuscleStats(this.formatTaipeiDate(weekStart));
    }
    
    return deleted;
  }

  async getScoring(): Promise<{ formula: ScoreFormula; weights: ScoreWeights }> {
    const settings = await this.getAllUserSettings();
    return {
      formula: settings['scoreFormula'] === 'old' ? 'old' : 'new',
      weights: {
        strength: parseFloat(settings['strengthWeight'] ?? '50'),
        cardio: parseFloat(settings['cardioWeight'] ?? '30'),
        activity: parseFloat(settings['activityWeight'] ?? '20'),
      },
    };
  }

  async getWeekBoard(): Promise<WeekBoard> {
    const [entries, { formula, weights }] = await Promise.all([this.getWorkoutEntries(), this.getScoring()]);
    return buildWeekBoard(entries, weights, formula);
  }

  // 统计和分析方法
  // 新公式：三類得分已含配分，totalBaselineValue＝三類相加；舊公式：三類是原始基準值，總分才乘配分
  async getWeeklyStats(weekStart: Date, weekEnd: Date): Promise<WeeklyStats> {
    const { formula, weights } = await this.getScoring();
    if (formula === 'new') {
      const list = (await this.getWorkoutEntries()).filter((e) => {
        const t = new Date(e.date).getTime();
        return t >= weekStart.getTime() && t <= weekEnd.getTime();
      });
      const parts = scoreMeasured(measureEntries(list), weights, formula);
      return {
        weekStart: weekStart.toISOString(),
        weekEnd: weekEnd.toISOString(),
        totalBaselineValue: parts.total,
        entryCount: list.length,
        strengthValue: parts.strength,
        cardioValue: parts.cardio,
        activityValue: parts.activity,
      };
    }
    const entries = await this.db
      .select({
        id: workoutEntries.id,
        exerciseId: workoutEntries.exerciseId,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        date: workoutEntries.date,
        notes: workoutEntries.notes,
        exercise: exercises,
      })
      .from(workoutEntries)
      .leftJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      );

    let strengthValue = 0;
    let cardioValue = 0;
    let activityValue = 0;
    let entryCount = 0;

    for (const entry of entries) {
      if (entry.exercise) {
        const shares = splitBaselineByCategory(entry.exercise, entry.baselineValue ?? 0);
        strengthValue += shares.strength;
        cardioValue += shares.cardio;
        activityValue += shares.activity;
        entryCount++;
      }
    }

    const settings = await this.getAllUserSettings();
    const strengthWeight = parseFloat(settings['strengthWeight'] ?? '50') / 100;
    const cardioWeight = parseFloat(settings['cardioWeight'] ?? '30') / 100;
    const activityWeight = parseFloat(settings['activityWeight'] ?? '20') / 100;
    const totalBaselineValue = strengthValue * strengthWeight + cardioValue * cardioWeight + activityValue * activityWeight;

    return {
      weekStart: weekStart.toISOString(),
      weekEnd: weekEnd.toISOString(),
      totalBaselineValue,
      entryCount,
      strengthValue,
      cardioValue,
      activityValue,
    };
  }

  async getAllWeeklyStats(): Promise<WeeklyStats[]> {
    if ((await this.getScoring()).formula === 'new') {
      const board = await this.getWeekBoard();
      if (board.weeks.every((w) => w.entryCount === 0)) return [];
      return board.weeks.map((w) => {
        const start = dayIndexToDate(keyToDayIndex(w.weekStart));
        return {
          weekStart: start.toISOString(),
          weekEnd: this.getWeekEnd(start).toISOString(),
          totalBaselineValue: w.total,
          entryCount: w.entryCount,
          strengthValue: w.parts.strength,
          cardioValue: w.parts.cardio,
          activityValue: w.parts.activity,
        };
      });
    }
    const allEntries = await this.db.select().from(workoutEntries);
    if (allEntries.length === 0) return [];

    // 找到最早和最晚的记录
    const dates = allEntries.map(e => new Date(e.date).getTime());
    const earliestDate = new Date(Math.min(...dates));
    const latestDate = new Date(Math.max(...dates));

    // 获取最早记录所在周的周一
    const firstWeekStart = this.getWeekStart(earliestDate);
    
    // 获取最晚记录所在周的周日
    const lastWeekEnd = this.getWeekEnd(latestDate);

    // 生成所有周的统计
    const weeklyStats: WeeklyStats[] = [];
    let currentWeekStart = new Date(firstWeekStart);

    while (currentWeekStart <= lastWeekEnd) {
      const currentWeekEnd = this.getWeekEnd(currentWeekStart);
      const stats = await this.getWeeklyStats(currentWeekStart, currentWeekEnd);
      weeklyStats.push(stats);

      // 移动到下一周
      currentWeekStart = new Date(currentWeekStart);
      currentWeekStart.setDate(currentWeekStart.getDate() + 7);
    }

    return weeklyStats;
  }

  async getCurrentWeekDetails() {
    const rankingData = await this.getRankingData();
    const weekStart = new Date(rankingData.currentWeek.weekStart);
    const weekEnd = new Date(rankingData.currentWeek.weekEnd);

    const result = await this.db
      .select({
        exerciseId: exercises.id,
        exerciseName: exercises.name,
        exerciseUnit: exercises.unit,
        exerciseCategory: exercises.category,
        weightFactor: exercises.weightFactor,
        intensityFactor: exercises.intensityFactor,
        count: sql<number>`cast(count(${workoutEntries.id}) as int)`,
        totalValue: sql<number>`cast(sum(case when ${exercises.name} in ('跑步', '跑步機負重') then ${workoutEntries.value} else ${workoutEntries.value} * coalesce(${workoutEntries.sets}, 1) end) as float)`,
        baselineValue: sql<number>`cast(sum(coalesce(${workoutEntries.baselineValue}, ${workoutEntries.value} * coalesce(${workoutEntries.sets}, 1) * ${exercises.weightFactor})) as float)`,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      )
      .groupBy(exercises.id, exercises.name, exercises.unit, exercises.category, exercises.weightFactor, exercises.intensityFactor);

    const details = result
      .map(r => ({ ...r, intensityFactor: r.intensityFactor ?? 1 }))
      .sort((a, b) => b.baselineValue - a.baselineValue);

    const totalBaselineValue = details.reduce((sum, d) => sum + d.baselineValue, 0);

    const entryCountResult = await this.db
      .select({
        count: sql<number>`cast(count(*) as int)`,
      })
      .from(workoutEntries)
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      );

    const entryCount = entryCountResult[0]?.count || 0;

    const weeklyStats = await this.getWeeklyStats(weekStart, weekEnd);
    const settings = await this.getAllUserSettings();
    const strengthWeightPct = parseFloat(settings['strengthWeight'] ?? '50');
    const cardioWeightPct = parseFloat(settings['cardioWeight'] ?? '30');
    const activityWeightPct = parseFloat(settings['activityWeight'] ?? '20');

    return {
      weekStart: weekStart.toISOString(),
      weekEnd: weekEnd.toISOString(),
      totalBaselineValue,
      formula: (await this.getScoring()).formula,
      weightedTotal: weeklyStats.totalBaselineValue,
      strengthValue: weeklyStats.strengthValue,
      cardioValue: weeklyStats.cardioValue,
      activityValue: weeklyStats.activityValue,
      strengthWeight: strengthWeightPct,
      cardioWeight: cardioWeightPct,
      activityWeight: activityWeightPct,
      entryCount,
      details,
    };
  }

  async getRankingData(): Promise<RankingData> {
    const allWeeklyStats = await this.getAllWeeklyStats();
    
    if (allWeeklyStats.length === 0) {
      const now = new Date();
      const weekStart = this.getWeekStart(now);
      const weekEnd = this.getWeekEnd(now);
      
      return {
        currentWeek: {
          weekStart: weekStart.toISOString(),
          weekEnd: weekEnd.toISOString(),
          totalBaselineValue: 0,
          entryCount: 0,
          strengthValue: 0,
          cardioValue: 0,
          activityValue: 0,
        },
        bestWeek: null,
        worstWeek: null,
        averageWeeklyValue: 0,
        averageStrengthValue: 0,
        averageCardioValue: 0,
        averageActivityValue: 0,
        rank: 0,
        totalWeeks: 0,
        strengthRank: 0,
        cardioRank: 0,
        activityRank: 0,
        topWeekTotalValue: 0,
        topWeekStrengthValue: 0,
        topWeekCardioValue: 0,
        topWeekActivityValue: 0,
      };
    }

    // 当前周（最后一周）
    const currentWeek = allWeeklyStats[allWeeklyStats.length - 1];

    // 找出最佳周、最差周
    let bestWeek = allWeeklyStats[0];
    let worstWeek = allWeeklyStats[0];

    for (const week of allWeeklyStats) {
      if (week.totalBaselineValue > bestWeek.totalBaselineValue) {
        bestWeek = week;
      }
      if (week.totalBaselineValue < worstWeek.totalBaselineValue) {
        worstWeek = week;
      }
    }

    // 计算各指标平均值
    const totalValue = allWeeklyStats.reduce((sum, week) => sum + week.totalBaselineValue, 0);
    const averageWeeklyValue = totalValue / allWeeklyStats.length;
    
    const totalStrength = allWeeklyStats.reduce((sum, week) => sum + week.strengthValue, 0);
    const averageStrengthValue = totalStrength / allWeeklyStats.length;
    
    const totalCardio = allWeeklyStats.reduce((sum, week) => sum + week.cardioValue, 0);
    const averageCardioValue = totalCardio / allWeeklyStats.length;
    
    const totalActivity = allWeeklyStats.reduce((sum, week) => sum + week.activityValue, 0);
    const averageActivityValue = totalActivity / allWeeklyStats.length;

    // 计算总排名（降序，值越大排名越高）
    const sorted = [...allWeeklyStats].sort((a, b) => b.totalBaselineValue - a.totalBaselineValue);
    const rank = sorted.findIndex(w => 
      w.weekStart === currentWeek.weekStart && w.weekEnd === currentWeek.weekEnd
    ) + 1;

    // 计算分类排名
    const strengthSorted = [...allWeeklyStats].sort((a, b) => b.strengthValue - a.strengthValue);
    const strengthRank = strengthSorted.findIndex(w => 
      w.weekStart === currentWeek.weekStart && w.weekEnd === currentWeek.weekEnd
    ) + 1;

    const cardioSorted = [...allWeeklyStats].sort((a, b) => b.cardioValue - a.cardioValue);
    const cardioRank = cardioSorted.findIndex(w => 
      w.weekStart === currentWeek.weekStart && w.weekEnd === currentWeek.weekEnd
    ) + 1;

    const activitySorted = [...allWeeklyStats].sort((a, b) => b.activityValue - a.activityValue);
    const activityRank = activitySorted.findIndex(w => 
      w.weekStart === currentWeek.weekStart && w.weekEnd === currentWeek.weekEnd
    ) + 1;

    // 获取各分类第一名的数值
    const topWeekTotalValue = sorted[0].totalBaselineValue;
    const topWeekStrengthValue = strengthSorted[0].strengthValue;
    const topWeekCardioValue = cardioSorted[0].cardioValue;
    const topWeekActivityValue = activitySorted[0].activityValue;

    return {
      currentWeek,
      bestWeek,
      worstWeek,
      averageWeeklyValue,
      averageStrengthValue,
      averageCardioValue,
      averageActivityValue,
      rank,
      totalWeeks: allWeeklyStats.length,
      strengthRank,
      cardioRank,
      activityRank,
      topWeekTotalValue,
      topWeekStrengthValue,
      topWeekCardioValue,
      topWeekActivityValue,
    };
  }

  async getRankingDetail(metric: 'total' | 'strength' | 'cardio' | 'activity'): Promise<RankingDetailResponse> {
    const allWeeklyStats = await this.getAllWeeklyStats();
    
    if (allWeeklyStats.length === 0) {
      const now = new Date();
      const weekStart = this.getWeekStart(now);
      const weekEnd = this.getWeekEnd(now);
      const thursday = new Date(weekStart);
      thursday.setDate(thursday.getDate() + 3);
      const year = this.getISOYear(thursday);
      const weekNumber = this.getWeekNumber(weekStart);
      
      return {
        metric,
        current: {
          weekStart: weekStart.toISOString(),
          weekEnd: weekEnd.toISOString(),
          year,
          weekNumber,
          rank: 0,
          value: 0,
        },
        surrounding: [],
        careerAverage: 0,
      };
    }

    // 根据metric选择要排序的字段
    const getValue = (week: WeeklyStats) => {
      switch (metric) {
        case 'total': return week.totalBaselineValue;
        case 'strength': return week.strengthValue;
        case 'cardio': return week.cardioValue;
        case 'activity': return week.activityValue;
      }
    };

    // 计算生涯平均值（基于所有历史周数据）
    const totalValue = allWeeklyStats.reduce((sum, week) => sum + getValue(week), 0);
    const careerAverage = totalValue / allWeeklyStats.length;

    // 按指定metric降序排序
    const sorted = [...allWeeklyStats].sort((a, b) => getValue(b) - getValue(a));
    
    // 当前周（最后一周）
    const currentWeek = allWeeklyStats[allWeeklyStats.length - 1];
    
    // 找到当前周在排序后的索引
    const currentIndex = sorted.findIndex(w => 
      w.weekStart === currentWeek.weekStart && w.weekEnd === currentWeek.weekEnd
    );
    
    // 计算当前周的排名
    const currentRank = currentIndex + 1;
    
    // 获取当前周的ISO周信息
    const currentWeekStart = new Date(currentWeek.weekStart);
    const currentThursday = new Date(currentWeekStart);
    currentThursday.setDate(currentThursday.getDate() + 3);
    const currentYear = this.getISOYear(currentThursday);
    const currentWeekNumber = this.getWeekNumber(currentWeekStart);
    
    // 计算要显示的范围：前2名到后2名
    const startIdx = Math.max(0, currentIndex - 2);
    const endIdx = Math.min(sorted.length, currentIndex + 3);
    const surroundingWeeks = sorted.slice(startIdx, endIdx);
    
    // 构建结果
    const current = {
      weekStart: currentWeek.weekStart,
      weekEnd: currentWeek.weekEnd,
      year: currentYear,
      weekNumber: currentWeekNumber,
      rank: currentRank,
      value: getValue(currentWeek),
    };
    
    const surrounding = surroundingWeeks.map((week, idx) => {
      const weekStart = new Date(week.weekStart);
      const thursday = new Date(weekStart);
      thursday.setDate(thursday.getDate() + 3);
      const year = this.getISOYear(thursday);
      const weekNumber = this.getWeekNumber(weekStart);
      
      return {
        weekStart: week.weekStart,
        weekEnd: week.weekEnd,
        year,
        weekNumber,
        rank: startIdx + idx + 1,
        value: getValue(week),
      };
    });
    
    return {
      metric,
      current,
      surrounding,
      careerAverage,
    };
  }

  async getExerciseWeeklyAverage(exerciseId: string): Promise<number | null> {
    const entries = await this.db
      .select()
      .from(workoutEntries)
      .where(eq(workoutEntries.exerciseId, exerciseId));

    if (entries.length === 0) {
      return null;
    }

    const weeklyTotals = new Map<string, number>();

    for (const entry of entries) {
      const entryDate = new Date(entry.date);
      const weekStart = this.getWeekStart(entryDate);
      const weekKey = weekStart.toISOString();

      weeklyTotals.set(
        weekKey,
        (weeklyTotals.get(weekKey) || 0) + entry.value
      );
    }

    const totalWeeks = weeklyTotals.size;
    const sumOfWeeklyTotals = Array.from(weeklyTotals.values()).reduce((sum, val) => sum + val, 0);
    
    return sumOfWeeklyTotals / totalWeeks;
  }

  async getExerciseRollingAverage(exerciseId: string, weeks: number): Promise<number | null> {
    const entries = await this.db
      .select()
      .from(workoutEntries)
      .where(eq(workoutEntries.exerciseId, exerciseId));

    if (entries.length === 0) return null;

    const now = new Date();
    const currentWeekStart = this.getWeekStart(now);
    const cutoff = new Date(currentWeekStart);
    cutoff.setDate(cutoff.getDate() - weeks * 7);

    const weeklyTotals = new Map<string, number>();
    for (const entry of entries) {
      const entryDate = new Date(entry.date);
      const weekStart = this.getWeekStart(entryDate);
      if (weekStart >= cutoff && weekStart < currentWeekStart) {
        const weekKey = weekStart.toISOString();
        weeklyTotals.set(weekKey, (weeklyTotals.get(weekKey) || 0) + (entry.baselineValue ?? entry.value));
      }
    }

    if (weeklyTotals.size === 0) return null;
    const sum = Array.from(weeklyTotals.values()).reduce((s, v) => s + v, 0);
    return sum / weeklyTotals.size;
  }

  async getRollingTotalStats(weeks: number): Promise<{ avg: number; weekCount: number } | null> {
    const allEntries = await this.db.select().from(workoutEntries);
    if (allEntries.length === 0) return null;

    const now = new Date();
    const currentWeekStart = this.getWeekStart(now);
    const cutoff = new Date(currentWeekStart);
    cutoff.setDate(cutoff.getDate() - weeks * 7);

    const weeklyTotals = new Map<string, number>();
    for (const entry of allEntries) {
      const entryDate = new Date(entry.date);
      const weekStart = this.getWeekStart(entryDate);
      if (weekStart >= cutoff && weekStart < currentWeekStart) {
        const weekKey = weekStart.toISOString();
        weeklyTotals.set(weekKey, (weeklyTotals.get(weekKey) || 0) + (entry.baselineValue ?? entry.value));
      }
    }

    if (weeklyTotals.size === 0) return null;
    const sum = Array.from(weeklyTotals.values()).reduce((s, v) => s + v, 0);
    return { avg: Math.round(sum / weeklyTotals.size), weekCount: weeklyTotals.size };
  }

  async getWeeklyProgress() {
    const allExercises = await this.getExercises();
    const weekDetails = await this.getCurrentWeekDetails();
    const now = new Date();
    
    const exercisesProgress: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      exerciseCategory: string | null;
      currentWeekValue: number;
      weeklyAverage: number | null;
      difference: number | null;
      differencePercentage: number | null;
      daysSinceLastWorkout: number | null;
      currentWeekKm: number | null;
      weeklyAverageKm: number | null;
      bestWeekKm: number | null;
    }> = [];
    
    for (const exercise of allExercises) {
      const weekDetail = weekDetails.details.find(d => d.exerciseId === exercise.id);
      const currentWeekValue = weekDetail?.totalValue || 0;
      const weeklyAverage = await this.getExerciseWeeklyAverage(exercise.id);
      
      let difference = null;
      let differencePercentage = null;
      
      if (weeklyAverage !== null && weeklyAverage > 0) {
        difference = currentWeekValue - weeklyAverage;
        differencePercentage = (difference / weeklyAverage) * 100;
      }
      
      // 计算距离上次锻炼的天数
      const exerciseEntries = await this.db
        .select()
        .from(workoutEntries)
        .where(eq(workoutEntries.exerciseId, exercise.id))
        .orderBy(desc(workoutEntries.date))
        .limit(1);
      
      let daysSinceLastWorkout: number | null = null;
      if (exerciseEntries.length > 0) {
        const lastWorkoutDate = new Date(exerciseEntries[0].date);
        const nowTaipei = this.getTaipeiComponents(now);
        const lastTaipei = this.getTaipeiComponents(lastWorkoutDate);
        
        // getTaipeiComponents返回的month已经是0基索引，直接使用
        const nowDateOnly = new Date(nowTaipei.year, nowTaipei.month, nowTaipei.day);
        const lastDateOnly = new Date(lastTaipei.year, lastTaipei.month, lastTaipei.day);
        daysSinceLastWorkout = Math.floor((nowDateOnly.getTime() - lastDateOnly.getTime()) / (24 * 60 * 60 * 1000));
      }
      
      let currentWeekKm: number | null = null;
      let weeklyAverageKm: number | null = null;
      let bestWeekKm: number | null = null;
      
      const isRunningExercise = exercise.name === '跑步' || exercise.name === '跑步機負重';
      if (isRunningExercise) {
        const defaultPace = exercise.name === '跑步' ? 12 : 20;
        const getKm = (entry: { sets: number | null; value: number }) =>
          (entry.sets && entry.sets > 0) ? entry.sets : entry.value / defaultPace;
        
        const weekStart = new Date(weekDetails.weekStart);
        const weekEnd = new Date(weekDetails.weekEnd);
        const allEntries = await this.db
          .select()
          .from(workoutEntries)
          .where(eq(workoutEntries.exerciseId, exercise.id));
        
        const thisWeekEntries = allEntries.filter(e => {
          const d = new Date(e.date);
          return d >= weekStart && d <= weekEnd;
        });
        currentWeekKm = thisWeekEntries.reduce((sum, e) => sum + getKm(e), 0);
        
        const weeklyKmTotals = new Map<string, number>();
        for (const entry of allEntries) {
          const entryDate = new Date(entry.date);
          const ws = this.getWeekStart(entryDate);
          const weekKey = ws.toISOString();
          weeklyKmTotals.set(weekKey, (weeklyKmTotals.get(weekKey) || 0) + getKm(entry));
        }
        if (weeklyKmTotals.size > 0) {
          const kmValues = Array.from(weeklyKmTotals.values());
          weeklyAverageKm = kmValues.reduce((a, b) => a + b, 0) / kmValues.length;
          bestWeekKm = Math.max(...kmValues);
        }
      }
      
      exercisesProgress.push({
        exerciseId: exercise.id,
        exerciseName: exercise.name,
        exerciseUnit: exercise.unit,
        exerciseCategory: exercise.category,
        currentWeekValue,
        weeklyAverage,
        difference,
        differencePercentage,
        daysSinceLastWorkout,
        currentWeekKm,
        weeklyAverageKm,
        bestWeekKm,
      });
    }
    
    // 推荐逻辑（DbStorage）：
    // 1. 最优先：推荐能锻炼到组数落后肌群的运动项目
    // 2. 其次：按距离上次锻炼天数排序，推荐很久没练的运动
    // 注意：排除"每周平均步数"，因为它是特殊的统计项目
    const recommendations: Array<{
      exerciseId: string;
      exerciseName: string;
      exerciseUnit: string;
      reason: string;
    }> = [];
    
    // 获取本周肌群训练数据
    const muscleGroupStats = await this.getMuscleGroupWeeklyStats();
    
    // 定义肌群字段映射
    const muscleFieldMap: Array<{ field: string; name: string }> = [
      { field: 'muscleChest', name: '胸' },
      { field: 'muscleBack', name: '背' },
      { field: 'muscleLegs', name: '腿' },
      { field: 'muscleShoulders', name: '肩' },
      { field: 'muscleArms', name: '二头肌' },
      { field: 'muscleCore', name: '核心' },
      { field: 'muscleGlutes', name: '臀' },
      { field: 'muscleFullBody', name: '三头肌' },
    ];
    
    // 找出组数落后的肌群（< 4组为低于维持量）
    const trainedMuscleMap = new Map<string, number>();
    for (const mg of muscleGroupStats.muscleGroups) {
      trainedMuscleMap.set(mg.muscleGroup, mg.totalSets);
    }
    
    // 找出所有肌群及其组数（未训练的为0）
    const allMuscleSetCounts: Array<{ name: string; sets: number }> = muscleFieldMap.map(m => ({
      name: m.name,
      sets: trainedMuscleMap.get(m.name) || 0,
    }));
    
    // 按组数排序，组数最少的排前面
    allMuscleSetCounts.sort((a, b) => a.sets - b.sets);
    
    // 找出组数落后的肌群（< 4组）
    const laggingMuscles = allMuscleSetCounts.filter(m => m.sets < 4);
    
    // 找出能锻炼落后肌群的运动（排除"每周平均步数"）
    if (laggingMuscles.length > 0) {
      for (const laggingMuscle of laggingMuscles) {
        const fieldInfo = muscleFieldMap.find(m => m.name === laggingMuscle.name);
        if (!fieldInfo) continue;
        
        // 找出能锻炼这个肌群的运动
        const exercisesForMuscle = allExercises.filter(ex => {
          const muscleValue = (ex as Record<string, unknown>)[fieldInfo.field] as number | null;
          return muscleValue && muscleValue > 0 && ex.name !== '每周平均步数';
        });
        
        if (exercisesForMuscle.length > 0) {
          // 优先推荐本周还没练过的
          const notDoneExercises = exercisesForMuscle.filter(ex => {
            const progress = exercisesProgress.find(p => p.exerciseId === ex.id);
            return progress && progress.currentWeekValue === 0;
          });
          
          // 按肌群百分比排序，选择对该肌群锻炼效果最好的
          const sortedExercises = (notDoneExercises.length > 0 ? notDoneExercises : exercisesForMuscle)
            .sort((a, b) => {
              const aValue = ((a as Record<string, unknown>)[fieldInfo.field] as number) || 0;
              const bValue = ((b as Record<string, unknown>)[fieldInfo.field] as number) || 0;
              return bValue - aValue;
            });
          
          const bestExercise = sortedExercises[0];
          if (bestExercise && !recommendations.find(r => r.exerciseId === bestExercise.id)) {
            const setsText = laggingMuscle.sets === 0 ? '未訓練' : `僅${laggingMuscle.sets.toFixed(0)}組`;
            recommendations.push({
              exerciseId: bestExercise.id,
              exerciseName: bestExercise.name,
              exerciseUnit: bestExercise.unit,
              reason: `${displayLabel(laggingMuscle.name)}肌群${setsText}，建議加強`,
            });
            
            // 最多推荐3个基于肌群落后的运动
            if (recommendations.length >= 3) break;
          }
        }
      }
    }
    
    // 其次按距离上次锻炼天数推荐（排除"每周平均步数"）
    const byDaysSinceLastWorkout = exercisesProgress
      .filter(e => 
        e.exerciseName !== '每周平均步数' &&
        e.daysSinceLastWorkout !== null &&
        e.daysSinceLastWorkout > 7 && // 超过一周没练
        !recommendations.find(r => r.exerciseId === e.exerciseId)
      )
      .sort((a, b) => (b.daysSinceLastWorkout || 0) - (a.daysSinceLastWorkout || 0));
    
    for (const exercise of byDaysSinceLastWorkout) {
      if (recommendations.length >= 5) break;
      recommendations.push({
        exerciseId: exercise.exerciseId,
        exerciseName: exercise.exerciseName,
        exerciseUnit: exercise.exerciseUnit,
        reason: `已${exercise.daysSinceLastWorkout}天未訓練`,
      });
    }
    
    // 如果还没有推荐，找出低于历史平均的运动
    if (recommendations.length === 0) {
      const belowAverage = exercisesProgress.filter(e => 
        e.differencePercentage !== null && 
        e.differencePercentage < -10 && 
        e.exerciseName !== '每周平均步数'
      );
      if (belowAverage.length > 0) {
        belowAverage.sort((a, b) => (a.differencePercentage || 0) - (b.differencePercentage || 0));
        recommendations.push({
          exerciseId: belowAverage[0].exerciseId,
          exerciseName: belowAverage[0].exerciseName,
          exerciseUnit: belowAverage[0].exerciseUnit,
          reason: `低於平均值${Math.abs(belowAverage[0].differencePercentage!).toFixed(0)}%，需加強`,
        });
      }
    }
    
    return {
      weekStart: weekDetails.weekStart,
      weekEnd: weekDetails.weekEnd,
      exercises: exercisesProgress,
      recommendations,
    };
  }

  async getDailyContributions() {
    const now = new Date();
    const weekStart = this.getWeekStart(now);
    const weekEnd = this.getWeekEnd(weekStart);
    
    const dayNames = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const dailyData: Array<{
      date: string;
      dayOfWeek: number;
      dayName: string;
      baselineValue: number;
      percentage: number;
      entryCount: number;
    }> = [];
    
    let weekTotal = 0;
    const dailyTotals: { date: Date; baselineValue: number; entryCount: number }[] = [];
    
    // DbStorage: 先计算本周"每周平均步数"的总基准值，用于平均分配到每天
    const weeklyStepsEntries = await this.db
      .select({
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        weightFactor: exercises.weightFactor,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd),
          eq(exercises.name, '每周平均步数')
        )
      );
    
    let weeklyStepsBaselineTotal = 0;
    for (const entry of weeklyStepsEntries) {
      // 直接使用已保存的基准值
      weeklyStepsBaselineTotal += entry.baselineValue ?? (entry.value * (entry.sets || 1) * entry.weightFactor);
    }
    const dailyStepsBaseline = weeklyStepsBaselineTotal / 7;
    
    // 遍历本周每一天
    for (let i = 0; i < 7; i++) {
      const dayStart = new Date(weekStart.getTime() + i * 24 * 60 * 60 * 1000);
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
      
      // 从数据库获取当天的记录（排除"每周平均步数"）
      const dayEntries = await this.db
        .select({
          value: workoutEntries.value,
          sets: workoutEntries.sets,
          baselineValue: workoutEntries.baselineValue,
          weightFactor: exercises.weightFactor,
          exerciseName: exercises.name,
        })
        .from(workoutEntries)
        .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
        .where(
          and(
            gte(workoutEntries.date, dayStart),
            lte(workoutEntries.date, dayEnd)
          )
        );
      
      // 计算当天的基准值（排除"每周平均步数"，加上平均分配的步数基准值）
      let dayBaselineValue = dailyStepsBaseline;
      for (const entry of dayEntries) {
        if (entry.exerciseName !== '每周平均步数') {
          // 直接使用已保存的基准值
          dayBaselineValue += entry.baselineValue ?? (entry.value * (entry.sets || 1) * entry.weightFactor);
        }
      }
      
      dailyTotals.push({
        date: dayStart,
        baselineValue: dayBaselineValue,
        // 步數是週資料，不算當天有訓練
        entryCount: dayEntries.filter(entry => entry.exerciseName !== '每周平均步数').length,
      });
      
      weekTotal += dayBaselineValue;
    }
    
    // 计算百分比
    for (let i = 0; i < 7; i++) {
      const dayStart = new Date(weekStart.getTime() + i * 24 * 60 * 60 * 1000);
      const taipeiComponents = this.getTaipeiComponents(dayStart);
      const dayOfWeek = taipeiComponents.dayOfWeek;
      
      dailyData.push({
        date: dayStart.toISOString(),
        dayOfWeek,
        dayName: dayNames[dayOfWeek],
        baselineValue: dailyTotals[i].baselineValue,
        percentage: weekTotal > 0 ? (dailyTotals[i].baselineValue / weekTotal) * 100 : 0,
        entryCount: dailyTotals[i].entryCount,
      });
    }
    
    return {
      weekStart: weekStart.toISOString(),
      weekEnd: weekEnd.toISOString(),
      dailyData,
      weekTotal,
    };
  }

  async getEntriesByDate(dateStr: string) {
    const dayStart = new Date(dateStr);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    
    // 计算本周每周平均步数的分配基准值
    const weekStart = this.getWeekStart(dayStart);
    const weekEnd = this.getWeekEnd(weekStart);
    
    const weeklyStepsEntries = await this.db
      .select({
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        weightFactor: exercises.weightFactor,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd),
          eq(exercises.name, '每周平均步数')
        )
      );
    
    let weeklyStepsBaselineTotal = 0;
    for (const entry of weeklyStepsEntries) {
      // 直接使用已保存的基准值
      weeklyStepsBaselineTotal += entry.baselineValue ?? (entry.value * (entry.sets || 1) * entry.weightFactor);
    }
    const dailyStepsBaseline = weeklyStepsBaselineTotal / 7;
    
    const entries = await this.db
      .select({
        id: workoutEntries.id,
        exerciseName: exercises.name,
        exerciseUnit: exercises.unit,
        exerciseCategory: exercises.category,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        weightFactor: exercises.weightFactor,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, dayStart),
          lt(workoutEntries.date, dayEnd)
        )
      );
    
    let totalBaselineValue = 0;
    const result = entries.map(entry => {
      // 直接使用已保存的基准值
      const entryBaselineValue = entry.baselineValue ?? (entry.value * (entry.sets || 1) * entry.weightFactor);
      totalBaselineValue += entryBaselineValue;
      return {
        id: entry.id,
        exerciseName: entry.exerciseName,
        exerciseUnit: entry.exerciseUnit,
        exerciseCategory: entry.exerciseCategory,
        value: entry.value,
        sets: entry.sets,
        baselineValue: entryBaselineValue,
        weightFactor: entry.weightFactor,
      };
    });
    
    return {
      date: dateStr,
      entries: result,
      totalBaselineValue,
      dailyStepsBaseline,
    };
  }

  async getWeekDetails(weekStartStr: string) {
    const weekStart = new Date(weekStartStr);
    const weekEnd = this.getWeekEnd(weekStart);

    const result = await this.db
      // 直接使用已保存的基准值
      .select({
        exerciseId: exercises.id,
        exerciseName: exercises.name,
        exerciseUnit: exercises.unit,
        exerciseCategory: exercises.category,
        weightFactor: exercises.weightFactor,
        count: sql<number>`cast(count(${workoutEntries.id}) as int)`,
        totalValue: sql<number>`cast(sum(case when ${exercises.name} in ('跑步', '跑步機負重') then ${workoutEntries.value} else ${workoutEntries.value} * coalesce(${workoutEntries.sets}, 1) end) as float)`,
        baselineValue: sql<number>`cast(sum(coalesce(${workoutEntries.baselineValue}, ${workoutEntries.value} * coalesce(${workoutEntries.sets}, 1) * ${exercises.weightFactor})) as float)`,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      )
      .groupBy(exercises.id, exercises.name, exercises.unit, exercises.category, exercises.weightFactor);

    const detailsWithAverage = [];
    for (const stat of result) {
      const weeklyAverage = await this.getExerciseWeeklyAverage(stat.exerciseId);
      
      let difference = null;
      let differencePercentage = null;
      
      if (weeklyAverage !== null && weeklyAverage > 0) {
        difference = stat.totalValue - weeklyAverage;
        differencePercentage = (difference / weeklyAverage) * 100;
      }

      detailsWithAverage.push({
        ...stat,
        weeklyAverage,
        difference,
        differencePercentage,
      });
    }

    const details = detailsWithAverage.sort((a, b) => b.baselineValue - a.baselineValue);
    const totalBaselineValue = details.reduce((sum, d) => sum + d.baselineValue, 0);

    const entryCountResult = await this.db
      .select({
        count: sql<number>`cast(count(*) as int)`,
      })
      .from(workoutEntries)
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      );

    const entryCount = entryCountResult[0]?.count || 0;
    const year = this.getISOYear(weekStart);
    const weekNumber = this.getWeekNumber(weekStart);

    return {
      weekStart: weekStart.toISOString(),
      weekEnd: weekEnd.toISOString(),
      year,
      weekNumber,
      totalBaselineValue,
      entryCount,
      details,
    };
  }

  // 辅助方法：获取周一（基于UTC+8时区）
  private getWeekStart(date: Date): Date {
    // 获取台北时区的日期组件
    const taipei = this.getTaipeiComponents(date);
    const diff = taipei.dayOfWeek === 0 ? -6 : 1 - taipei.dayOfWeek; // 周日是0，需要-6天；其他日子到周一

    // 直接从台北时区的date计算周一的毫秒时间戳
    // 方法：在当前日期基础上加/减天数得到周一，然后设为00:00:00
    const taipeiMondayTimestamp = date.getTime() + this.TAIPEI_OFFSET + diff * 24 * 60 * 60 * 1000;
    const taipeiMonday = new Date(taipeiMondayTimestamp);

    // 获取周一在台北时区的年月日
    const mondayYear = taipeiMonday.getUTCFullYear();
    const mondayMonth = taipeiMonday.getUTCMonth();
    const mondayDay = taipeiMonday.getUTCDate();

    // 返回周一00:00:00（台北时间）对应的UTC时间
    return this.createUTCFromTaipei(mondayYear, mondayMonth, mondayDay, 0, 0, 0, 0);
  }

  // 辅助方法：获取周日（基于UTC+8时区）
  private getWeekEnd(date: Date): Date {
    const weekStart = this.getWeekStart(date);

    // 周日是周一+6天
    const taipeiSundayTimestamp = weekStart.getTime() + this.TAIPEI_OFFSET + 6 * 24 * 60 * 60 * 1000;
    const taipeiSunday = new Date(taipeiSundayTimestamp);

    // 获取周日在台北时区的年月日
    const sundayYear = taipeiSunday.getUTCFullYear();
    const sundayMonth = taipeiSunday.getUTCMonth();
    const sundayDay = taipeiSunday.getUTCDate();

    // 返回周日23:59:59.999（台北时间）对应的UTC时间
    return this.createUTCFromTaipei(sundayYear, sundayMonth, sundayDay, 23, 59, 59, 999);
  }

  // 本週已經過了幾分之幾——只給 getPublicSummary()／habitIndex 用，把「週至今
  // 累積量」換算成跟整週基準可比的配速，不然週一（幾乎沒累積時間）跟週日
  // （累積滿一週）拿同一把整週尺去比，指數自然是週一必近 0、週日必近滿分，
  // 這不是真的訓練量差，只是週內進度不同。用「今天算滿一天」（週一 = 1/7，
  // 不是 0/7）而非精確到小時：這裡的資料是「當天有沒有練」的離散事件，不是
  // 連續累積的資產曲線，用小時級精細度只會讓剛練完當下的分數劇烈跳動，用
  // 「日」為最小顆粒度更穩定、也更符合使用者對「還有一整天可以練」的直覺。
  private getWeekProgress(now: Date): number {
    return this.getElapsedDaysThisWeek(now) / 7;
  }

  // 本週至今算滿了幾個完整天（週一 = 1 ... 週日 = 7）——跟上面 getWeekProgress
  // 同一個「日」顆粒度原則，也給 getPublicSummary() 的 trendPct（近 4 週同一段
  // 時間比較）用，取代原本直接拿 now - weekStart 的毫秒差值當作「同一段時間」
  // 的長度。毫秒級精度會讓比較窗口的終點卡在「現在這個時鐘時間點」，只要近 4
  // 週裡有一週的訓練紀錄剛好落在這個時間點附近，記錄就會隨時鐘一過而忽然被
  // 納入/排除比較窗口，造成 trendPct 在同一天內劇烈跳動——這裡的資料一樣是
  // 「當天有沒有練」的離散事件，用小時級精細度只會製造假的波動。
  private getElapsedDaysThisWeek(now: Date): number {
    const taipei = this.getTaipeiComponents(now);
    return taipei.dayOfWeek === 0 ? 7 : taipei.dayOfWeek; // 週一=1 ... 週日=7
  }

  // 辅助方法：计算ISO周数（基于UTC+8时区）
  private getWeekNumber(date: Date): number {
    const taipei = this.getTaipeiComponents(date);
    // ISO周数计算：找到包含当年第一个周四的那一周
    const tempDate = new Date(Date.UTC(taipei.year, taipei.month, taipei.day));
    tempDate.setUTCDate(tempDate.getUTCDate() + 3 - (tempDate.getUTCDay() + 6) % 7);
    const week1 = new Date(Date.UTC(tempDate.getUTCFullYear(), 0, 4));
    return 1 + Math.round(((tempDate.getTime() - week1.getTime()) / 86400000 - 3 + (week1.getUTCDay() + 6) % 7) / 7);
  }

  // 辅助方法：计算ISO年份（基于UTC+8时区）
  private getISOYear(date: Date): number {
    const taipei = this.getTaipeiComponents(date);
    const tempDate = new Date(Date.UTC(taipei.year, taipei.month, taipei.day));
    // 调整到周四（周一+3天）
    tempDate.setUTCDate(tempDate.getUTCDate() + 3 - (tempDate.getUTCDay() + 6) % 7);
    return tempDate.getUTCFullYear();
  }

  // 每週日均步數序列（key＝台北週一 dayIndex）；手動優先於自動
  private async getStepsSeries(): Promise<Map<number, number>> {
    const [entries, exerciseList] = await Promise.all([this.getWorkoutEntries(), this.getExercises()]);
    const stepsExercise = exerciseList.find((e) => e.name === "每周平均步数");
    return stepsExercise ? weeklyDailySteps(entries, stepsExercise.id) : new Map<number, number>();
  }

  async getStepsBonus(): Promise<StepsBonusDetail> {
    const series = await this.getStepsSeries();
    const todayIdx = taipeiDayIndex(new Date());
    const thisWeekIdx = todayIdx - ((todayIdx + 3) % 7);
    return toStepsBonusDetail(evaluateStepsBonus(series, thisWeekIdx));
  }

  async getWeeklyReport(weekStart?: string) {
    const [entries, exerciseList, scoring] = await Promise.all([
      this.getWorkoutEntries(),
      this.getExercises(),
      this.getScoring(),
    ]);
    return buildWeeklyReport({
      entries,
      exercises: exerciseList,
      ...scoring,
      weekStart,
    });
  }

  async getPeriodReport(type: PeriodType, key?: string) {
    const [entries, exerciseList, scoring] = await Promise.all([
      this.getWorkoutEntries(),
      this.getExercises(),
      this.getScoring(),
    ]);
    return buildPeriodReport({
      entries,
      exercises: exerciseList,
      ...scoring,
      type,
      key,
    });
  }

  /** 新舊公式的逐週比較；只讀不寫 */
  async getScoreComparison() {
    const [entries, { weights }] = await Promise.all([this.getWorkoutEntries(), this.getScoring()]);
    return buildScoreComparison(entries, weights);
  }

  async getMuscleHistory() {
    return buildMuscleHistory(await this.getWorkoutEntries());
  }

  async getCareerOverview() {
    const allWeeklyStats = await this.getAllWeeklyStats();
    if (allWeeklyStats.length === 0) return { weeks: [], totalStars: 0, averageStars: 0, yearlyStats: [] };

    const avgTotal = allWeeklyStats.reduce((sum, w) => sum + w.totalBaselineValue, 0) / allWeeklyStats.length;

    // 肌群配置映射
    const MUSCLE_NAMES = ['胸', '背', '腿', '肩', '二头肌', '核心', '臀', '三头肌'];
    const MUSCLE_EX_KEYS: Record<string, string> = { '胸': 'muscleChest', '背': 'muscleBack', '腿': 'muscleLegs', '肩': 'muscleShoulders', '二头肌': 'muscleArms', '核心': 'muscleCore', '臀': 'muscleGlutes', '三头肌': 'muscleFullBody' };
    const MUSCLE_STAT_KEYS: Record<string, string> = { '胸': 'chestValue', '背': 'backValue', '腿': 'legsValue', '肩': 'shouldersValue', '二头肌': 'armsValue', '核心': 'coreValue', '臀': 'glutesValue', '三头肌': 'fullBodyValue' };

    // 查询所有肌群周统计记录，计算各肌群全期均值
    const allMuscleStats = await this.db.select().from(weeklyMuscleStats);
    const muscleAvgVol: Record<string, number> = {};
    if (allMuscleStats.length > 0) {
      for (const name of MUSCLE_NAMES) {
        muscleAvgVol[name] = allMuscleStats.reduce((s, r) => s + (((r as any)[MUSCLE_STAT_KEYS[name]]) || 0), 0) / allMuscleStats.length;
      }
    }
    // 建立肌群统计索引（key = Taipei日期字符串，如 "2026-03-15"）
    const muscleStatsByKey = new Map<string, typeof allMuscleStats[0]>();
    for (const r of allMuscleStats) muscleStatsByKey.set(r.weekStart, r);

    // 查询所有记录（含运动类型），按周汇总训练天数与肌群组数
    const allEntriesWithEx = await this.db
      .select({
        date: workoutEntries.date,
        sets: workoutEntries.sets,
        exerciseName: exercises.name,
        muscleChest: exercises.muscleChest,
        muscleBack: exercises.muscleBack,
        muscleLegs: exercises.muscleLegs,
        muscleShoulders: exercises.muscleShoulders,
        muscleArms: exercises.muscleArms,
        muscleCore: exercises.muscleCore,
        muscleGlutes: exercises.muscleGlutes,
        muscleFullBody: exercises.muscleFullBody,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id));

    const weekDataMap = new Map<string, { daySet: Set<string>; mSetMap: Record<string, number> }>();
    const TAIPEI_OFFSET = 8 * 60 * 60 * 1000;
    for (const entry of allEntriesWithEx) {
      if (entry.exerciseName === '每周平均步数') continue;
      const entryDate = new Date(entry.date);
      const wsKey = this.getWeekStart(entryDate).toISOString();
      if (!weekDataMap.has(wsKey)) weekDataMap.set(wsKey, { daySet: new Set(), mSetMap: {} });
      const wd = weekDataMap.get(wsKey)!;
      const taipeiDate = new Date(entryDate.getTime() + TAIPEI_OFFSET);
      wd.daySet.add(`${taipeiDate.getUTCFullYear()}-${taipeiDate.getUTCMonth()}-${taipeiDate.getUTCDate()}`);
      const entrySetCount = entry.sets || 1;
      for (const [mName, exKey] of Object.entries(MUSCLE_EX_KEYS)) {
        const pct = ((entry as any)[exKey] as number) || 0;
        if (pct > 0) wd.mSetMap[mName] = (wd.mSetMap[mName] || 0) + entrySetCount * (pct / 100);
      }
    }

    const sortedByTime = [...allWeeklyStats].sort((a, b) => new Date(a.weekStart).getTime() - new Date(b.weekStart).getTime());
    const sortedByTotal = [...allWeeklyStats].sort((a, b) => b.totalBaselineValue - a.totalBaselineValue);

    const weeks = allWeeklyStats.map((week) => {
      const weekStartDate = new Date(week.weekStart);
      const year = this.getISOYear(weekStartDate);
      const weekNumber = this.getWeekNumber(weekStartDate);
      const wd = weekDataMap.get(week.weekStart) || { daySet: new Set<string>(), mSetMap: {} };
      const trainingDays = wd.daySet.size;
      const rank = sortedByTotal.findIndex(w => w.weekStart === week.weekStart) + 1;
      const percentile = (rank / allWeeklyStats.length) * 100;

      const weekDateKey = this.formatTaipeiDate(weekStartDate);
      const wms = muscleStatsByKey.get(weekDateKey);
      const weekIndex = sortedByTime.findIndex(w => w.weekStart === week.weekStart);
      const { achievedCount: stars } = computeMilestones({
        trainingDays,
        totalScore: week.totalBaselineValue,
        careerAvgTotal: avgTotal,
        rank,
        totalWeeks: allWeeklyStats.length,
        prevFourTotals: sortedByTime.slice(Math.max(0, weekIndex - 4), weekIndex).map(w => w.totalBaselineValue),
        muscles: MUSCLE_NAMES.map(name => ({
          name,
          sets: wd.mSetMap[name] || 0,
          volume: wms ? ((wms as any)[MUSCLE_STAT_KEYS[name]] || 0) : 0,
          avgVolume: muscleAvgVol[name] || 0,
        })),
      });

      return { weekStart: week.weekStart, weekEnd: week.weekEnd, year, weekNumber, totalScore: week.totalBaselineValue, strengthScore: week.strengthValue, cardioScore: week.cardioValue, activityScore: week.activityValue, stars, percentile };
    });

    // 按时间倒序排列（最新的在前）
    weeks.sort((a, b) => new Date(b.weekStart).getTime() - new Date(a.weekStart).getTime());

    const totalStars = weeks.reduce((sum, w) => sum + w.stars, 0);
    const averageStars = weeks.length > 0 ? totalStars / weeks.length : 0;

    // 计算年度统计
    const yearlyMap = new Map<number, { weeksRecorded: number; totalStars: number }>();
    for (const week of weeks) {
      const existing = yearlyMap.get(week.year) || { weeksRecorded: 0, totalStars: 0 };
      existing.weeksRecorded += 1;
      existing.totalStars += week.stars;
      yearlyMap.set(week.year, existing);
    }

    const yearlyStats = Array.from(yearlyMap.entries())
      .map(([year, stats]) => {
        // ISO年可能有52或53周，计算该年的实际ISO周数
        const isoWeeksInYear = this.getISOWeeksInYear(year);
        // 取得率改为：已取得星星 / 已记录周数能取得的最多星星
        const maxStarsRecorded = stats.weeksRecorded * 5;
        const completionRate = maxStarsRecorded > 0 ? stats.totalStars / maxStarsRecorded : 0;
        return {
          year,
          weeksRecorded: stats.weeksRecorded,
          isoWeeksInYear,
          totalStars: stats.totalStars,
          maxStarsRecorded,
          completionRate,
        };
      })
      .sort((a, b) => b.year - a.year); // 按年份倒序

    return { weeks, totalStars, averageStars, yearlyStats };
  }

  // 辅助方法：计算某年的ISO周数（52或53）
  private getISOWeeksInYear(year: number): number {
    // ISO年的最后一周包含12月28日
    const dec28 = new Date(Date.UTC(year, 11, 28));
    return this.getWeekNumber(dec28);
  }

  async getMuscleGroupWeeklyStats(weekStartStr?: string, weekEndStr?: string) {
    const weekStart = weekStartStr ? new Date(weekStartStr) : this.getWeekStart(new Date());
    const weekEnd = weekEndStr ? new Date(weekEndStr) : this.getWeekEnd(weekStart);

    const entries = await this.db
      .select({
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        weightFactor: exercises.weightFactor,
        unit: exercises.unit,
        category: exercises.category,
        splitCategory: exercises.splitCategory,
        splitRatio: exercises.splitRatio,
        muscleChest: exercises.muscleChest,
        muscleBack: exercises.muscleBack,
        muscleLegs: exercises.muscleLegs,
        muscleShoulders: exercises.muscleShoulders,
        muscleArms: exercises.muscleArms,
        muscleCore: exercises.muscleCore,
        muscleGlutes: exercises.muscleGlutes,
        muscleFullBody: exercises.muscleFullBody,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      );

    const muscleGroupMap = accumulateMuscleTotals(entries);

    const muscleGroups = Array.from(muscleGroupMap.entries())
      .map(([muscleGroup, stats]) => ({
        muscleGroup,
        totalSets: Math.round(stats.totalSets * 10) / 10,
        totalVolume: stats.totalVolume,
      }))
      .filter(g => g.totalVolume > 0)
      .sort((a, b) => b.totalVolume - a.totalVolume);

    return {
      weekStart: this.formatTaipeiDate(weekStart),
      weekEnd: this.formatTaipeiDate(weekEnd),
      muscleGroups,
    };
  }

  async updateWeeklyMuscleStats(weekStartStr: string): Promise<void> {
    // weekStartStr 是台北日期字串，new Date() 會解析成 UTC 午夜（= 台北週一 08:00），
    // 這裡先換回台北週一 00:00，窗口才是完整的「週一到週日」。
    const weekStart = this.getWeekStart(new Date(weekStartStr));
    const weekEnd = this.getWeekEnd(weekStart);

    const entries = await this.db
      .select({
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        baselineValue: workoutEntries.baselineValue,
        weightFactor: exercises.weightFactor,
        category: exercises.category,
        splitCategory: exercises.splitCategory,
        splitRatio: exercises.splitRatio,
        muscleChest: exercises.muscleChest,
        muscleBack: exercises.muscleBack,
        muscleLegs: exercises.muscleLegs,
        muscleShoulders: exercises.muscleShoulders,
        muscleArms: exercises.muscleArms,
        muscleCore: exercises.muscleCore,
        muscleGlutes: exercises.muscleGlutes,
        muscleFullBody: exercises.muscleFullBody,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(
        and(
          gte(workoutEntries.date, weekStart),
          lte(workoutEntries.date, weekEnd)
        )
      );

    let chestValue = 0, backValue = 0, legsValue = 0, shouldersValue = 0;
    let armsValue = 0, coreValue = 0, glutesValue = 0, fullBodyValue = 0;
    let aerobicValue = 0;

    for (const entry of entries) {
      const baseVolume = entry.baselineValue ?? (entry.value * (entry.sets || 1) * entry.weightFactor);

      chestValue += baseVolume * ((entry.muscleChest || 0) / 100);
      backValue += baseVolume * ((entry.muscleBack || 0) / 100);
      legsValue += baseVolume * ((entry.muscleLegs || 0) / 100);
      shouldersValue += baseVolume * ((entry.muscleShoulders || 0) / 100);
      armsValue += baseVolume * ((entry.muscleArms || 0) / 100);
      coreValue += baseVolume * ((entry.muscleCore || 0) / 100);
      glutesValue += baseVolume * ((entry.muscleGlutes || 0) / 100);
      fullBodyValue += baseVolume * ((entry.muscleFullBody || 0) / 100);

      const hasSplit = !!(entry.splitCategory && entry.splitRatio && entry.splitRatio > 0);
      const primaryRatio = hasSplit ? 1 - (entry.splitRatio || 0) : 1;
      const secondaryRatio = hasSplit ? (entry.splitRatio || 0) : 0;
      if (entry.category === '有氧') aerobicValue += baseVolume * primaryRatio;
      if (hasSplit && entry.splitCategory === '有氧') aerobicValue += baseVolume * secondaryRatio;
    }

    const weekStartFormatted = this.formatTaipeiDate(weekStart);

    await this.db
      .insert(weeklyMuscleStats)
      .values({
        weekStart: weekStartFormatted,
        chestValue,
        backValue,
        legsValue,
        shouldersValue,
        armsValue,
        coreValue,
        glutesValue,
        fullBodyValue,
        aerobicValue,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: weeklyMuscleStats.weekStart,
        set: {
          chestValue,
          backValue,
          legsValue,
          shouldersValue,
          armsValue,
          coreValue,
          glutesValue,
          fullBodyValue,
          aerobicValue,
          updatedAt: new Date(),
        },
      });
  }

  async getWeeklyMuscleStatsHistory(): Promise<Array<{
    weekStart: string;
    chestValue: number;
    backValue: number;
    legsValue: number;
    shouldersValue: number;
    armsValue: number;
    coreValue: number;
    glutesValue: number;
    fullBodyValue: number;
    aerobicValue: number;
    updatedAt: Date;
  }>> {
    const result = await this.db
      .select()
      .from(weeklyMuscleStats)
      .orderBy(desc(weeklyMuscleStats.weekStart));

    return result;
  }

  async getMuscleGroupAverages(): Promise<{
    chestAvg: number;
    backAvg: number;
    legsAvg: number;
    shouldersAvg: number;
    armsAvg: number;
    coreAvg: number;
    glutesAvg: number;
    fullBodyAvg: number;
    aerobicAvg: number;
    weekCount: number;
  }> {
    const result = await this.db
      .select({
        chestAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.chestValue}), 0)`,
        backAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.backValue}), 0)`,
        legsAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.legsValue}), 0)`,
        shouldersAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.shouldersValue}), 0)`,
        armsAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.armsValue}), 0)`,
        coreAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.coreValue}), 0)`,
        glutesAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.glutesValue}), 0)`,
        fullBodyAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.fullBodyValue}), 0)`,
        aerobicAvg: sql<number>`coalesce(avg(${weeklyMuscleStats.aerobicValue}), 0)`,
        weekCount: sql<number>`count(*)`,
      })
      .from(weeklyMuscleStats);

    return result[0] || {
      chestAvg: 0,
      backAvg: 0,
      legsAvg: 0,
      shouldersAvg: 0,
      armsAvg: 0,
      coreAvg: 0,
      glutesAvg: 0,
      fullBodyAvg: 0,
      aerobicAvg: 0,
      weekCount: 0,
    };
  }

  async migrateHistoricalMuscleStats(): Promise<{ migratedWeeks: number }> {
    // 获取所有运动记录的日期，找出所有涉及的周
    const allEntries = await this.db
      .select({
        date: workoutEntries.date,
      })
      .from(workoutEntries);

    const weekStartsSet = new Set<string>();
    for (const entry of allEntries) {
      const weekStart = this.getWeekStart(entry.date);
      weekStartsSet.add(this.formatTaipeiDate(weekStart));
    }

    // 为每个周更新肌群统计
    const weekStarts = Array.from(weekStartsSet);
    for (const weekStartStr of weekStarts) {
      await this.updateWeeklyMuscleStats(weekStartStr);
    }

    return { migratedWeeks: weekStarts.length };
  }

  async recalculateAllBaselines(): Promise<{ updatedEntries: number; updatedWeeks: number }> {
    const allEntries = await this.db
      .select({
        entryId: workoutEntries.id,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        entryWeightFactor: workoutEntries.weightFactor,
        date: workoutEntries.date,
        exerciseCategory: exercises.category,
        exerciseWeightFactor: exercises.weightFactor,
        exerciseMovementCoefficient: exercises.movementCoefficient,
        exerciseIntensityFactor: exercises.intensityFactor,
        exerciseName: exercises.name,
        exerciseUnit: exercises.unit,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id));

    let updatedEntries = 0;
    const weekStartsSet = new Set<string>();

    // 全部包在同一個交易裡：這支會覆蓋寫回「每一筆」歷史記錄的
    // baselineValue，且沒有復原功能（呼叫端的 UI 也是這樣提醒使用者的）。
    // 原本是逐筆各自 await this.db.update(...)，中途斷線/伺服器重啟的話會
    // 停在「一部分記錄用新參數、一部分還是舊參數」的中間狀態——包成單一
    // transaction 之後，要嘛全部成功寫入、要嘛整個 rollback 回原狀，不會再
    // 有算到一半的資料。週肌群統計的重算（下面那個迴圈）維持在交易外——那是
    // 從 workoutEntries 重新推算出來的衍生快取，本來就是可以隨時重算的，不
    // 需要跟著本體交易綁在一起。
    await this.db.transaction(async (tx) => {
      for (const entry of allEntries) {
        const wf = entry.entryWeightFactor ?? entry.exerciseWeightFactor;
        const sets = entry.sets ?? 1;
        const mc = entry.exerciseMovementCoefficient ?? 1;
        const intf = entry.exerciseIntensityFactor ?? 1;

        let newBaseline: number;
        if (entry.exerciseCategory === '有氧' && entry.exerciseUnit === 'KM') {
          const kmMultiplier = entry.exerciseName === '跑步機負重' ? 20 : 10;
          newBaseline = entry.value * kmMultiplier * intf * 2.2;
        } else {
          newBaseline = calculateBaseline(
            entry.value, sets, wf,
            entry.exerciseCategory, mc, intf, entry.exerciseName
          );
        }

        await tx
          .update(workoutEntries)
          .set({ baselineValue: newBaseline })
          .where(eq(workoutEntries.id, entry.entryId));

        updatedEntries++;
        const weekStart = this.getWeekStart(entry.date);
        weekStartsSet.add(this.formatTaipeiDate(weekStart));
      }
    });

    for (const ws of weekStartsSet) {
      await this.updateWeeklyMuscleStats(ws);
    }

    return { updatedEntries, updatedWeeks: weekStartsSet.size };
  }

  async convertExerciseUnit(exerciseName: string, newUnit: string, valueMultiplier: number): Promise<{ updatedExercise: boolean, updatedEntries: number }> {
    const exerciseList = await this.db
      .select()
      .from(exercises)
      .where(eq(exercises.name, exerciseName));

    if (exerciseList.length === 0) {
      throw new Error(`Exercise not found: ${exerciseName}`);
    }

    const exercise = exerciseList[0];

    await this.db
      .update(exercises)
      .set({ unit: newUnit })
      .where(eq(exercises.id, exercise.id));

    const entries = await this.db
      .select({ id: workoutEntries.id, value: workoutEntries.value })
      .from(workoutEntries)
      .where(eq(workoutEntries.exerciseId, exercise.id));

    for (const entry of entries) {
      await this.db
        .update(workoutEntries)
        .set({ value: entry.value * valueMultiplier })
        .where(eq(workoutEntries.id, entry.id));
    }

    return { updatedExercise: true, updatedEntries: entries.length };
  }

  async getUserSetting(key: string): Promise<string | null> {
    const result = await this.db
      .select({ value: userSettings.value })
      .from(userSettings)
      .where(eq(userSettings.key, key));
    return result[0]?.value ?? null;
  }

  async setUserSetting(key: string, value: string): Promise<void> {
    await this.db
      .insert(userSettings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: userSettings.key,
        set: { value },
      });
  }

  async getAllUserSettings(): Promise<Record<string, string>> {
    const result = await this.db
      .select()
      .from(userSettings);
    const settings: Record<string, string> = {};
    for (const row of result) {
      settings[row.key] = row.value;
    }
    return settings;
  }

  // ---- Auth / whitelist / radar (DbStorage) ----

  async hasAnyUsers(): Promise<boolean> {
    const rows = await this.db.select().from(users).limit(1);
    return rows.length > 0;
  }

  async getUserByGoogleId(googleUserId: string): Promise<User | null> {
    const rows = await this.db.select().from(users).where(eq(users.googleUserId, googleUserId));
    return rows[0] ?? null;
  }

  async claimLegacyUserByEmail(email: string, googleUserId: string): Promise<User | null> {
    const [byGoogleEmail] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.googleEmail, email), isNull(users.googleUserId)));

    const [byUsername] = byGoogleEmail
      ? []
      : await this.db
          .select()
          .from(users)
          .where(and(eq(users.username, email), isNull(users.googleUserId)));

    const match = byGoogleEmail ?? byUsername;
    if (!match) return null;

    const rows = await this.db
      .update(users)
      .set({ googleUserId, googleEmail: email, lastSeenAt: new Date() })
      .where(eq(users.replitUserId, match.replitUserId))
      .returning();
    return rows[0];
  }

  async upsertGoogleUser(data: { googleUserId: string; googleEmail: string; username: string; profileImage: string | null; role?: "admin" | "user" }): Promise<User> {
    const rows = await this.db
      .insert(users)
      .values({
        replitUserId: data.googleUserId, // opaque row id going forward, see schema.ts comment
        googleUserId: data.googleUserId,
        googleEmail: data.googleEmail,
        username: data.username,
        role: data.role ?? "user",
        profileImage: data.profileImage,
        lastSeenAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.googleUserId,
        set: {
          username: data.username,
          profileImage: data.profileImage,
          lastSeenAt: new Date(),
        },
      })
      .returning();
    return rows[0];
  }

  async setUserAdmin(googleUserId: string): Promise<void> {
    await this.db.update(users).set({ role: "admin" }).where(eq(users.googleUserId, googleUserId));
  }

  async isWhitelisted(username: string): Promise<boolean> {
    const rows = await this.db.select().from(whitelist).where(eq(whitelist.username, username));
    return rows.length > 0;
  }

  async getWhitelist(): Promise<WhitelistEntry[]> {
    return this.db.select().from(whitelist);
  }

  async addToWhitelist(username: string, addedBy: string, note?: string): Promise<WhitelistEntry> {
    const rows = await this.db
      .insert(whitelist)
      .values({ username, addedBy, note: note ?? null })
      .onConflictDoUpdate({ target: whitelist.username, set: { addedBy, note: note ?? null } })
      .returning();
    return rows[0];
  }

  async removeFromWhitelist(username: string): Promise<boolean> {
    const rows = await this.db.delete(whitelist).where(eq(whitelist.username, username)).returning();
    return rows.length > 0;
  }

  async getPublicLifeScore() {
    const now = new Date();
    const taipeiNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    const dow = taipeiNow.getUTCDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    const weekStartTaipei = new Date(taipeiNow);
    weekStartTaipei.setUTCDate(weekStartTaipei.getUTCDate() + diffToMon);
    weekStartTaipei.setUTCHours(0, 0, 0, 0);
    const weekStartUTC = new Date(weekStartTaipei.getTime() - 8 * 60 * 60 * 1000);
    const weekStartTW = `${weekStartTaipei.getUTCFullYear()}-${String(weekStartTaipei.getUTCMonth()+1).padStart(2,'0')}-${String(weekStartTaipei.getUTCDate()).padStart(2,'0')}`;

    // Distinct workout DAYS this week (Taipei calendar day)
    const thisWeekRows = await this.db
      .selectDistinct({ day: sql`date_trunc('day', date + interval '8 hours')` })
      .from(workoutEntries)
      .where(gte(workoutEntries.date, weekStartUTC));
    const thisWeekCount = thisWeekRows.length;

    // Days since last workout
    const lastRow = await this.db
      .select({ date: workoutEntries.date })
      .from(workoutEntries)
      .orderBy(desc(workoutEntries.date))
      .limit(1);
    const daysSinceLastWorkout = lastRow[0]?.date
      ? Math.floor((now.getTime() - new Date(lastRow[0].date).getTime()) / (24 * 60 * 60 * 1000))
      : 999;

    // Consecutive weeks with at least 1 entry
    let consecutiveWeeks = 0;
    for (let i = 0; i < 12; i++) {
      const wStart = new Date(weekStartUTC.getTime() - i * 7 * 24 * 60 * 60 * 1000);
      const wEnd   = new Date(wStart.getTime() + 7 * 24 * 60 * 60 * 1000);
      const wRows = await this.db.select({ cnt: count() }).from(workoutEntries)
        .where(and(gte(workoutEntries.date, wStart), lt(workoutEntries.date, wEnd)));
      if (Number(wRows[0]?.cnt ?? 0) > 0) { consecutiveWeeks++; } else if (i > 0) { break; }
    }

    // This week's total training volume (sum of baseline_value)
    const baselineRows = await this.db
      .select({ total: sql<string>`COALESCE(SUM(baseline_value), 0)` })
      .from(workoutEntries)
      .where(gte(workoutEntries.date, weekStartUTC));
    const thisWeekBaselineValue = Math.round(Number(baselineRows[0]?.total ?? 0));

    // Past 8 completed weeks' average baseline (for volume comparison)
    const eightWeeksAgoUTC = new Date(weekStartUTC.getTime() - 8 * 7 * 24 * 60 * 60 * 1000);
    const pastWeeksRows = await this.db
      .select({
        weekKey: sql<string>`date_trunc('week', date + interval '8 hours')::text`,
        total: sql<string>`SUM(baseline_value)`,
      })
      .from(workoutEntries)
      .where(and(gte(workoutEntries.date, eightWeeksAgoUTC), lt(workoutEntries.date, weekStartUTC)))
      .groupBy(sql`date_trunc('week', date + interval '8 hours')`);
    const avgWeeklyBaselineValue = pastWeeksRows.length > 0
      ? Math.round(pastWeeksRows.reduce((s, r) => s + Number(r.total), 0) / pastWeeksRows.length)
      : 0;

    // Distinct exercise categories this week (力量 / 有氧 / 活動量)
    const categoryRows = await this.db
      .selectDistinct({ category: exercises.category })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(and(gte(workoutEntries.date, weekStartUTC), sql`${exercises.category} IS NOT NULL`));
    const categoryCount = categoryRows.filter(r => r.category !== null).length;

    // Active muscle groups this week from weeklyMuscleStats snapshot
    const muscleRow = await this.db
      .select()
      .from(weeklyMuscleStats)
      .where(eq(weeklyMuscleStats.weekStart, weekStartTW))
      .limit(1);
    let muscleGroupCount = 0;
    if (muscleRow[0]) {
      const r = muscleRow[0];
      muscleGroupCount = [r.chestValue, r.backValue, r.legsValue, r.shouldersValue,
        r.armsValue, r.coreValue, r.glutesValue, r.fullBodyValue]
        .filter(v => (v ?? 0) > 0).length;
    }

    return {
      thisWeekCount, daysSinceLastWorkout, consecutiveWeeks,
      thisWeekBaselineValue, avgWeeklyBaselineValue, categoryCount, muscleGroupCount,
    };
  }

  // 近 400 天每天練了什麼（台北日期，只列有練的日子），給 Aiportal 的每日評分。
  // 只算手動記錄：步數是一週一筆的自動同步（source='auto'，手動補的「每周平均步数」也一樣是週資料），算進來會把那天誤當成有運動。
  private async getWorkoutDays(now: Date): Promise<Array<{ date: string; entries: number; exercises: string[] }>> {
    const rows = await this.db
      .select({ date: workoutEntries.date, name: exercises.name })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(and(
        gte(workoutEntries.date, new Date(now.getTime() - 400 * 24 * 60 * 60 * 1000)),
        eq(workoutEntries.source, 'manual'),
        ne(exercises.name, '每周平均步数'),
      ));
    const days = new Map<string, { entries: number; exercises: Set<string> }>();
    for (const r of rows) {
      const key = this.formatTaipeiDate(r.date);
      const day = days.get(key) ?? { entries: 0, exercises: new Set<string>() };
      day.entries += 1;
      day.exercises.add(r.name);
      days.set(key, day);
    }
    return Array.from(days, ([date, d]) => ({ date, entries: d.entries, exercises: Array.from(d.exercises) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  // 近 60 天每天各部位練了哪些動作，給 Aiportal 入口網算「N 天沒練」。
  // 下界寬鬆多抓一天，精確的台北日曆日 60 天範圍交由 buildMuscleDays 切。
  private async getMuscleDays(now: Date): Promise<MuscleDay[]> {
    const rows = await this.db
      .select({
        date: workoutEntries.date,
        name: exercises.name,
        unit: exercises.unit,
        category: exercises.category,
        source: workoutEntries.source,
        value: workoutEntries.value,
        sets: workoutEntries.sets,
        splitCategory: exercises.splitCategory,
        splitRatio: exercises.splitRatio,
        muscleChest: exercises.muscleChest,
        muscleBack: exercises.muscleBack,
        muscleLegs: exercises.muscleLegs,
        muscleShoulders: exercises.muscleShoulders,
        muscleArms: exercises.muscleArms,
        muscleCore: exercises.muscleCore,
        muscleGlutes: exercises.muscleGlutes,
        muscleFullBody: exercises.muscleFullBody,
      })
      .from(workoutEntries)
      .innerJoin(exercises, eq(workoutEntries.exerciseId, exercises.id))
      .where(and(
        gte(workoutEntries.date, new Date(now.getTime() - (MUSCLE_DAYS_WINDOW + 1) * 24 * 60 * 60 * 1000)),
        eq(workoutEntries.source, 'manual'),
        ne(exercises.name, STEPS_EXERCISE_NAME),
      ))
      .orderBy(workoutEntries.date);
    return buildMuscleDays(rows, now);
  }

  async getPublicSummary() {
    const now = new Date();
    const weekStart = this.getWeekStart(now);
    const weekEnd = this.getWeekEnd(now);
    const weekProgress = this.getWeekProgress(now);
    // 2026-08-22：運動習慣指數（habitIndex）的訓練量分/覆蓋分/均衡分改用「過去
    // 7 天（含現在）」的滾動窗口，取代原本「本週一至今」+ weekProgress 配速
    // 縮放的做法——原本的配速法理論上該避免週初必低，但只要當週還沒開始練，
    // 本週至今累積量還是 0，0 除以任何配速期望值都是 0，週一分數還是明顯偏
    // 低、週日明顯偏高，這是「本週至今累積」這個窗口本身的結構性問題，不是
    // 配速常數沒調好。滾動窗口任何一天打開都涵蓋完整 7 天的真實訓練紀錄，不
    // 再有這個問題。只影響 habitIndex 這四個子分數裡的三個——weeklyScore
    // 維持原本「本週至今」的日曆週語意不變，那是另外一個獨立顯示的欄位，使用
    // 者當時沒有反應過這個有問題，不擴大改動範圍。（trendPct 在 2026-08-31
    // 也套用了「日」顆粒度原則，見下方說明；它比較窗口的長度變了，但
    // thisWeek 本身的日曆週語意沒變。）
    const trailingWindowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    // Taiwan has no DST, so a flat 7-day offset always lands on the exact
    // same wall-clock moment N weeks earlier.
    //
    // 2026-09-01：trailingBalanceScore（餵給 habitIndex 的均衡分）另外用一個
    // 拉長到 14 天的窗口，不沿用上面訓練量分/覆蓋分共用的 7 天窗口——使用者
    // 實測回報：很多訓練 split 的循環週期本身就長於 7 天（例如某肌群固定
    // 8~10 天才輪到一次），這種完全正常、規律的訓練習慣，只要拿 7 天窗口切
    // 一刀，永遠會有 1~2 個肌群「這 7 天剛好沒輪到」，均衡分因此長期偏低、
    // 甚至常常掛 0，不是訓練真的不均衡。拉長到 14 天給多數 split 循環一個完
    // 整週期的緩衝，同時搭配 @shared/muscleGroupStats 的 computeBalanceScore
    // 改用「後段平均」取代單一最弱值，兩者一起處理「一週內總有一兩個肌群沒
    // 法練到」這個結構性問題。訓練量分/覆蓋分維持 7 天不變：訓練量看的是
    // 「總量」、覆蓋分看的是雷達圖面積，兩者本來就沒有「單一肌群完全沒練到
    // 就直接砍到 0」這種尖銳問題，不需要跟著拉長窗口。
    const BALANCE_WINDOW_DAYS = 14;
    const balanceWindowStart = new Date(now.getTime() - BALANCE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    //
    // 跟「本週至今」比對的基準是「近 4 週同一段時間至今」的平均，不是只比上
    // 一週——用等長、等起點的區間直接比較，完全不需要除法／外推（v3.12 除以
    // 很小的 weekProgress 外推整週預估值，曾經算出 +2689% 這種荒謬數字，外推
    // 法本身就是這類早週資料的錯誤工具）。
    //
    // 只比上一週的問題：如果最近幾週訓練量一路攀高，剛好某一週是有計畫的減量
    // 週（訓練科學裡的正常做法，不是退步），單獨跟「上週」比會顯得像是暴跌，
    // 因為上週剛好卡在攀升的最高點。改成跟「近 4 週平均」比之後，這個問題自然
    // 緩解：如果近期趨勢確實一路走高，4 週平均會被墊高，減量週跟這個墊高後的
    // 平均比，跌幅會比單獨跟最高的那一週比溫和很多——不用另外寫「趨勢是正的
    // 就加分」這種特例，效果是平均本身自然帶出來的。如果近期趨勢本來就在走
    // 低，4 週平均也會跟著低，不會有這種緩衝，如實反映真的退步了。
    //
    // 2026-08-31：end 改用「本週至今算滿了幾個完整天」（getElapsedDaysThisWeek，
    // 跟 getWeekProgress／訓練量分等三個子分數同一套「日」顆粒度原則）而不是
    // now - weekStart 的毫秒差值——原本的毫秒差值會讓比較窗口的終點卡在「現在
    // 這個時鐘時間點」，只要近 4 週裡有一週的訓練紀錄剛好落在這個時間點附近
    // （例如上週三晚上 8 點練的），記錄就會隨著現在時間一過晚上 8 點而忽然被
    // 納入/排除比較窗口，造成 trendPct／trendScore 在同一天、甚至同一小時內
    // 劇烈跳動——這是使用者實測回報的真實 bug。改成天顆粒度後，同一天內不管
    // 幾點呼叫，elapsedDays 都不變，比較窗口就穩定，只有跨過一天的邊界才會變。
    const elapsedDaysThisWeek = this.getElapsedDaysThisWeek(now);
    const recentWeekStretches = await Promise.all(
      [1, 2, 3, 4].map((weeksAgo) => {
        const start = new Date(weekStart.getTime() - weeksAgo * 7 * 24 * 60 * 60 * 1000);
        const end = new Date(start.getTime() + elapsedDaysThisWeek * 24 * 60 * 60 * 1000);
        return this.getWeeklyStats(start, end);
      })
    );
    const [thisWeek, muscleWeekly, averages, ranking, trailingOverall, trailingMuscleWeekly, balanceMuscleWeekly] = await Promise.all([
      this.getWeeklyStats(weekStart, weekEnd),
      this.getMuscleGroupWeeklyStats(),
      this.getMuscleGroupAverages(),
      this.getRankingData(),
      this.getWeeklyStats(trailingWindowStart, now),
      this.getMuscleGroupWeeklyStats(trailingWindowStart.toISOString(), now.toISOString()),
      this.getMuscleGroupWeeklyStats(balanceWindowStart.toISOString(), now.toISOString()),
    ]);
    const recentWeeksAvgSameStretch =
      recentWeekStretches.reduce((sum, w) => sum + w.totalBaselineValue, 0) / recentWeekStretches.length;

    const weeklyScore = Math.round(thisWeek.totalBaselineValue);

    // 「近 4 週同一段時間」的平均常常剛好是 0（例如使用者剛開始用不到 4 週，
    // 或這段時間過去幾週剛好都沒練），這樣直接顯示「—」沒有趨勢，比顯示錯誤
    // 數字好，但沒有趨勢可看也不是很有用。有基準可比對時優先比「近 4 週同一
    // 段時間平均」（近期真實趨勢）；那個基準剛好是空的、但使用者本來就有歷史
    // 資料時，退回比「目前配速 vs 個人平均配速」（跟訓練量分同一個基準，只是
    // 分數是本週配速比 100 高/低多少），至少還有個有意義的參考值；兩邊都沒
    // 資料（全新使用者）才真的顯示「—」。
    //
    // 光看「> 0」不夠：近 4 週平均只要剛好很小（例如基準值 3），本週稍微練多
    // 一點就能除出 +3000% 這種荒謬數字——分母太小造成的爆炸，跟 v3.12 除以很
    // 小的 weekProgress 是同一類問題，只是這次分母換成「近期平均剛好很少」而
    // 不是「weekProgress 很小」。改成分母至少要達到「配速期望值」的一定比例才
    // 信任這個基準，太小就退回比個人平均配速（比較穩定，不會被近期的異常值
    // 牽著走）。
    const expectedPaceByNow = ranking.averageWeeklyValue * weekProgress;
    const MIN_BASELINE_RATIO = 0.2;
    const recentWeeksBaselineIsReliable =
      recentWeeksAvgSameStretch > 0 &&
      (expectedPaceByNow <= 0 || recentWeeksAvgSameStretch >= expectedPaceByNow * MIN_BASELINE_RATIO);
    const trendPct = recentWeeksBaselineIsReliable
      ? Math.round(((thisWeek.totalBaselineValue - recentWeeksAvgSameStretch) / recentWeeksAvgSameStretch) * 1000) / 10
      : expectedPaceByNow > 0
        ? Math.round(((thisWeek.totalBaselineValue - expectedPaceByNow) / expectedPaceByNow) * 1000) / 10
        : null;

    // 運動習慣指數 = 訓練量分 + 覆蓋分 + 均衡分 + 趨勢分 的平均，每項都先正規化到
    // 0-100（或視情況缺席不計入），跟畫面上既有的均衡度／覆蓋分數同一套算法
    // （見 @shared/muscleGroupStats），不是另外發明一套。
    //
    // 覆蓋分算兩份、均衡分算三份：畫面上顯示的（跟 muscleComposites 雷達圖
    // 同一份，日曆週至今，維持跟 FitnessForge 主站自己畫面一致）、餵給運動
    // 習慣指數用的覆蓋分（過去 7 天滾動窗口，見上面 trailingWindowStart 的
    // 說明，避免週一必低、週日必高），以及均衡分另外多一份餵給運動習慣指數
    // 用的版本（過去 14 天，見上面 balanceWindowStart 的說明，給訓練 split
    // 循環一個完整週期的緩衝，避免單一肌群剛好卡在窗口外就把分數砍到 0）。
    //
    // 為什麼不能只留滾動窗口那份、把顯示的也一起換掉：滾動窗口每天都在變（就
    // 算今天沒練，昨天以前的紀錄也會逐日從窗口另一端掉出去），畫面上的雷達圖
    // /均衡度如果也跟著滾動窗口走，使用者這週明明沒練、數字卻因為「上週的紀
    // 錄過期了」而往下掉，會很難理解「我今天什麼都沒做，為什麼分數變了」——
    // 顯示的維持日曆週語意（本週至今，不會無緣無故自己變動），滾動窗口版只在
    // 算運動習慣指數這一步用，兩者服務不同目的。
    const MUSCLE_NAMES = ['胸', '背', '腿', '肩', '二头肌', '核心', '臀', '三头肌', '有氧'] as const;
    const AVG_FIELD: Record<string, keyof typeof averages> = {
      '胸': 'chestAvg', '背': 'backAvg', '腿': 'legsAvg', '肩': 'shouldersAvg',
      '二头肌': 'armsAvg', '核心': 'coreAvg', '臀': 'glutesAvg', '三头肌': 'fullBodyAvg',
      '有氧': 'aerobicAvg',
    };
    const composites = MUSCLE_NAMES.map(name => {
      const g = muscleWeekly.muscleGroups.find(m => m.muscleGroup === name);
      const sets = g?.totalSets ?? 0;
      const volume = g?.totalVolume ?? 0;
      const avgVolume = Number(averages[AVG_FIELD[name]]) || 0;
      const { composite } = computeMuscleCompositeScore(name, sets, volume, avgVolume);
      return { name, composite, hasVolumeHistory: avgVolume > 0 };
    });
    const balanceScore = computeBalanceScore(composites);
    const rawCoverageScore = computeCoverageScore(composites.map(c => c.composite));

    // 活動量（例如步數）不當成獨立軸放進雷達圖本體，改成幫覆蓋分數加成（封頂
    // +10%），且必須顯示加成來源——跟主站自己 dashboard.tsx 的
    // rawCoverageScore/activityComposite/applyActivityBonus 完全同一套算法，
    // 不是另外發明一次；ranking 這裡本來就有 getPublicSummary() 自己
    // Promise.all 抓的 averageActivityValue／currentWeek.activityValue，不用
    // 再多查一次。
    const stepsSeries = await this.getStepsSeries();
    const todayIdx = taipeiDayIndex(now);
    const thisWeekIdx = todayIdx - ((todayIdx + 3) % 7);
    const stepsBonus = evaluateStepsBonus(stepsSeries, thisWeekIdx);
    const { adjustedCoverage: coverageScore, bonusPoints: activityBonusPoints } =
      applyActivityBonusPoints(rawCoverageScore, stepsBonus.points);

    // 過去 7 天滾動窗口版——不需要 weekProgress 縮放，窗口本身天天都是完整
    // 一週的量，跟 ranking.averageWeeklyValue（歷史每週平均）直接一比一比較
    // 就有意義，不用再猜測「整週會練到多少」。
    const trailingComposites = MUSCLE_NAMES.map(name => {
      const g = trailingMuscleWeekly.muscleGroups.find(m => m.muscleGroup === name);
      const sets = g?.totalSets ?? 0;
      const volume = g?.totalVolume ?? 0;
      const avgVolume = Number(averages[AVG_FIELD[name]]) || 0;
      const { composite } = computeMuscleCompositeScore(name, sets, volume, avgVolume);
      return { name, composite, hasVolumeHistory: avgVolume > 0 };
    });
    // 均衡分改吃上面另外拉長到 14 天的窗口（balanceMuscleWeekly），不是
    // trailingComposites（7 天，訓練量分/覆蓋分共用）——weekProgress 參數傳
    // BALANCE_WINDOW_DAYS / 7（= 2），讓 computeMuscleCompositeScore 把「週維
    // 持組數」「個人平均週容量」這兩個以「週」為單位的基準等比放大成「兩週」
    // 基準，兩週的量才能拿來跟兩週的基準比，不是拿兩週的量硬比一週的基準。
    const balanceComposites = MUSCLE_NAMES.map(name => {
      const g = balanceMuscleWeekly.muscleGroups.find(m => m.muscleGroup === name);
      const sets = g?.totalSets ?? 0;
      const volume = g?.totalVolume ?? 0;
      const avgVolume = Number(averages[AVG_FIELD[name]]) || 0;
      const { composite } = computeMuscleCompositeScore(name, sets, volume, avgVolume, BALANCE_WINDOW_DAYS / 7);
      return { name, composite, hasVolumeHistory: avgVolume > 0 };
    });
    const trailingBalanceScore = computeBalanceScore(balanceComposites);
    const rawTrailingCoverageScore = computeCoverageScore(trailingComposites.map(c => c.composite));
    // 滾動窗口：本週沒有步數紀錄時改用上週，避免週一一早分數掉光
    const trailingStepsBonus = evaluateRollingStepsBonus(stepsSeries, thisWeekIdx);
    const { adjustedCoverage: trailingCoverageScore } =
      applyActivityBonusPoints(rawTrailingCoverageScore, trailingStepsBonus.points);

    // 訓練量分：過去 7 天總量相對於個人歷史平均週分數，100 = 過去 7 天的訓練
    // 量跟平常水準打平。
    const volumeScore = ranking.averageWeeklyValue > 0
      ? Math.min(150, Math.round((trailingOverall.totalBaselineValue / ranking.averageWeeklyValue) * 100))
      : (trailingOverall.totalBaselineValue > 0 ? 100 : 0);

    // 趨勢分：0% 持平 = 50 分，±100% 週變化打滿 0-100 分兩端。
    const trendScore = trendPct !== null
      ? Math.max(0, Math.min(100, Math.round(50 + trendPct * 0.5)))
      : null;

    const habitComponents = [
      Math.min(100, volumeScore),
      trailingCoverageScore !== null ? Math.min(100, trailingCoverageScore) : null,
      trailingBalanceScore,
      trendScore,
    ].filter((v): v is number => v !== null);
    const habitIndex = habitComponents.length > 0
      ? Math.round(habitComponents.reduce((a, b) => a + b, 0) / habitComponents.length)
      : null;

    return {
      weeklyScore,
      trendPct,
      muscleGroups: muscleWeekly.muscleGroups,
      // Same 0-150 "複合分" scale as the dashboard's own radar (維持基準 = 100),
      // not raw totalVolume — Aiportal was previously reconstructing an
      // approximation from muscleGroups with self-relative scaling (whatever's
      // biggest this week = 100%), which never matched this page's own radar
      // and barely changed week to week regardless of actual progress.
      muscleComposites: composites.map(c => ({ name: c.name, composite: c.composite })),
      habitIndex,
      volumeScore: Math.min(150, volumeScore),
      balanceScore,
      coverageScore,
      // 加成必須附上來源，不能是看不出來源的暗中加分——跟主站自己的
      // 「覆蓋 X%（含活動量 +Y%）」badge 同一份資訊，Aiportal 顯示時也要
      // 標出來，不是只送調整後的 coverageScore 讓人以為那是純肌群數字。
      activityBonusPoints,
      activityBonusDetail: toStepsBonusDetail(stepsBonus),
      workoutDays: await this.getWorkoutDays(now),
      muscleDays: await this.getMuscleDays(now),
      // 上一個完整週的週報摘要，給 Aiportal 身體頁
      weeklyReport: summarizeWeeklyReport(await this.getWeeklyReport()),
      // 最近一個已結束的月份／季度回顧摘要
      monthlyReview: summarizePeriodReport(await this.getPeriodReport("month")),
      quarterlyReview: summarizePeriodReport(await this.getPeriodReport("quarter")),
    };
  }
}
if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required (PostgreSQL connection string)");
}
export const storage: IStorage = new DbStorage();
