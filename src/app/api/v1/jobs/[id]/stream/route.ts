import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { errorResponse } from '@/lib/errors';
import type { ErrorCode } from '@/lib/errors';

const POLL_INTERVAL_MS = 1500;
const PROGRESS_MAX = 95; // 完成之前不會超過這個值
const PROGRESS_SLOWDOWN_MS = 6000; // 越大前進得越慢；6 秒時約 48%，20 秒約 73%，2 分鐘約 90%

/**
 * 依開始處理到現在的時間估算百分比。AI 服務不回報真實進度，這只是讓使用者知道還在跑。
 * 越後面越慢但不會停住，所以很久的任務也看得出來還在動。用 startedAt 算，重新整理後會接著走。
 */
function estimateProgress(startedAt: Date | null): number {
  if (!startedAt) return 0; // 還在排隊
  const elapsedMs = Math.max(0, Date.now() - startedAt.getTime());
  return (PROGRESS_MAX * elapsedMs) / (elapsedMs + PROGRESS_SLOWDOWN_MS);
}

// GET /api/v1/jobs/[id]/stream -- SSE progress stream
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session) {
    return errorResponse('ERR_UNAUTHORIZED' as ErrorCode);
  }

  const { id } = await params;

  // Verify job exists and belongs to user
  const initialJob = await prisma.job.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });

  if (!initialJob || initialJob.userId !== session.userId) {
    return errorResponse('ERR_NOT_FOUND' as ErrorCode);
  }

  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();

      function send(event: string, data: Record<string, unknown>) {
        const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        controller.enqueue(encoder.encode(message));
      }

      try {
        while (true) {
          const job = await prisma.job.findUnique({
            where: { id },
            select: {
              status: true,
              errorCode: true,
              errorMessage: true,
              expiresAt: true,
              startedAt: true,
            },
          });

          if (!job) {
            send('error', {
              status: 'FAILED',
              errorCode: 'ERR_NOT_FOUND',
              errorMessage: '找不到該任務',
            });
            controller.close();
            return;
          }

          if (job.status === 'COMPLETED') {
            send('complete', {
              status: 'COMPLETED',
              resultUrl: `/api/v1/jobs/${id}/result`,
            });
            controller.close();
            return;
          }

          if (job.status === 'FAILED') {
            send('error', {
              status: 'FAILED',
              errorCode: job.errorCode ?? 'ERR_INTERNAL',
              errorMessage: job.errorMessage ?? '處理失敗',
            });
            controller.close();
            return;
          }

          // 還在排隊或處理中。這裡不自己計時：排隊太久和處理逾時都由 worker 標成 FAILED。
          // 只有 worker 沒標、又超過 expiresAt 時才在這裡放棄等待，因為之後就算做完，/result 也只會回 ERR_GONE。
          if (new Date() > job.expiresAt) {
            send('error', {
              status: 'FAILED',
              errorCode: 'ERR_GONE',
              errorMessage: '等候過久，任務已過期，請重新生成',
            });
            controller.close();
            return;
          }

          send('status', { status: job.status, progress: estimateProgress(job.startedAt) });

          // Wait before next poll
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        }
      } catch (error) {
        // 查詢失敗不代表任務失敗，只關閉連線、不送 error 事件，讓前端自己重連
        console.error('[SSE stream] Error:', error);
        try {
          controller.close();
        } catch {
          // Controller may already be closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
