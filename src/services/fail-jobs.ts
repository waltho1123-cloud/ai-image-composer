import { prisma } from '@/lib/prisma';
import { DAILY_REFUND_LIMIT, quotaDate } from '@/lib/quota';
import type { Prisma } from '@/generated/prisma/client';

// 使用者的圖片或指令被擋下才算用掉一次；其他失敗都是系統或 AI 服務的問題，要退回額度。
// 用排除清單：沒見過的錯誤代碼（例如網路或資料庫錯誤）也會退。
const NO_REFUND_CODES = new Set(['ERR_GEMINI_BLOCKED']);

interface JobFailure {
  errorCode: string;
  errorMessage: string;
  durationMs?: number;
}

/**
 * 把符合條件的任務標成 FAILED，並在同一個 transaction 內退回額度（每人每天有上限）。回傳實際標記的筆數。
 * where 一定要限定尚未結束的狀態：只有真的改到狀態的那一次才會退，
 * worker 和 cleanup 同時處理同一個任務也不會重複退。
 */
export async function failJobs(
  where: Prisma.JobWhereInput & { status: 'QUEUED' | 'PROCESSING' },
  failure: JobFailure,
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const jobs = await tx.job.updateManyAndReturn({
      where,
      data: { ...failure, status: 'FAILED', completedAt: new Date() },
      select: { userId: true, createdAt: true },
    });

    if (!NO_REFUND_CODES.has(failure.errorCode)) {
      for (const job of jobs) {
        // 退到建立任務那天，不是今天；count > 0 避免扣成負數。
        // 上限寫在 where 裡，檢查和累加是同一句 UPDATE，同時失敗也不會多退。
        await tx.quotaLog.updateMany({
          where: {
            userId: job.userId,
            date: quotaDate(job.createdAt),
            count: { gt: 0 },
            refundCount: { lt: DAILY_REFUND_LIMIT },
          },
          data: { count: { decrement: 1 }, refundCount: { increment: 1 } },
        });
      }
    }

    return jobs.length;
  });
}
