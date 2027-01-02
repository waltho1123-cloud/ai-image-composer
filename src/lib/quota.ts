/**
 * 每人每天最多退回幾次失敗，超過後失敗也算用掉一次。
 * 沒有上限的話，可以用一定會失敗的圖無限次呼叫付費 API。
 */
export const DAILY_REFUND_LIMIT = 10;

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000; // 台灣固定 UTC+8，沒有夏令時間

/**
 * 每日額度的日期鍵：該時間點的台灣日期，所以額度在台灣午夜重置，和 server 時區無關。
 * 回傳那一天的 UTC 零點，因為 @db.Date 只存 UTC 的日期部分。
 * 扣額度、退額度和查詢都要用這個函式，才會對到同一列 QuotaLog。
 */
export function quotaDate(at: Date): Date {
  const date = new Date(at.getTime() + TAIPEI_OFFSET_MS);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}
