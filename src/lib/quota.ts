/**
 * 每日額度的日期鍵：該時間點在 server 時區的當天零點。
 * 扣額度、退額度和查詢都要用這個函式，才會對到同一列 QuotaLog。
 */
export function quotaDate(at: Date): Date {
  const date = new Date(at);
  date.setHours(0, 0, 0, 0);
  return date;
}
