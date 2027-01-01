import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { errorResponse } from '@/lib/errors';
import type { ErrorCode } from '@/lib/errors';

const POLL_INTERVAL_MS = 1500;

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

          send('status', { status: job.status });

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
