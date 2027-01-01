import { prisma } from '@/lib/prisma';
import { failJobs } from '@/services/fail-jobs';
import { OpenAIProvider } from '@/services/providers/openai';
import type { Job, Prisma } from '@/generated/prisma/client';

const POLL_INTERVAL_MS = 2000;
const CONCURRENCY = 3; // Phase 1 parallelism
const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes (GD-06)
const MAX_OUTPUT_SIZE = 50 * 1024 * 1024; // 50MB — accommodates 4K PNG outputs

let intervalId: ReturnType<typeof setInterval> | null = null;
let isRunning = false;

const provider = new OpenAIProvider();

/**
 * Claim one QUEUED job using SELECT ... FOR UPDATE SKIP LOCKED,
 * atomically set status to PROCESSING.
 * startedAt 是不帶時區的欄位，Prisma 以 UTC 讀寫，所以要轉成 UTC 再寫入，不能直接用 NOW()。
 * 離 expiresAt 不到 TIMEOUT_MS 的任務不領：可能來不及做完，過期後 /result 一律回 ERR_GONE，
 * 只會白花一次付費呼叫。這些任務由 expireQueuedJobs() 標成 FAILED。
 */
async function claimJob(): Promise<Job | null> {
  const rows = await prisma.$queryRawUnsafe<Job[]>(`
    UPDATE "Job"
    SET status = 'PROCESSING', "startedAt" = NOW() AT TIME ZONE 'UTC'
    WHERE id = (
      SELECT id FROM "Job"
      WHERE status = 'QUEUED'
        AND "expiresAt" > (NOW() AT TIME ZONE 'UTC') + INTERVAL '${TIMEOUT_MS} milliseconds'
      ORDER BY "createdAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING *
  `);

  return rows.length > 0 ? rows[0] : null;
}

type JobResult =
  | ({ status: 'COMPLETED' } & Pick<
      Prisma.JobUpdateManyMutationInput,
      'outputBase64' | 'outputMime' | 'tokensUsed' | 'durationMs'
    >)
  | { status: 'FAILED'; errorCode: string; errorMessage: string; durationMs: number };

/**
 * 寫入任務的最終結果，只在任務還是 PROCESSING 時生效。失敗會一併退回額度（見 failJobs）。
 * 已經被標成逾時的任務不能被晚到的結果改回 COMPLETED，也不能蓋掉逾時的錯誤原因。
 */
async function finishJob(id: string, result: JobResult): Promise<void> {
  const where = { id, status: 'PROCESSING' } as const;
  let count: number;
  if (result.status === 'FAILED') {
    const { errorCode, errorMessage, durationMs } = result;
    count = await failJobs(where, { errorCode, errorMessage, durationMs });
  } else {
    ({ count } = await prisma.job.updateMany({
      where,
      data: { ...result, completedAt: new Date() },
    }));
  }
  if (count === 0) {
    console.warn(`[Worker] Job ${id} is no longer PROCESSING, late result discarded`);
  }
}

/**
 * Process a single job: call the AI provider, update the result.
 */
async function processJob(job: Job): Promise<void> {
  const startMs = Date.now();
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  try {
    const result = await provider.generate({
      modelImage: { base64: job.modelImageBase64, mime: job.modelImageMime },
      topImage: { base64: job.topImageBase64, mime: job.topImageMime },
      bottomImage: { base64: job.bottomImageBase64, mime: job.bottomImageMime },
      prompt: job.prompt,
      size: job.outputSize as 'auto' | '2048x2048' | '2048x1152' | '3840x2160' | '2160x3840',
      quality: job.outputQuality as 'auto' | 'low' | 'medium' | 'high',
      format: job.outputFormat as 'png' | 'jpeg' | 'webp',
      signal,
    });

    // Check output size (GD-05)
    const outputSizeBytes = Buffer.byteLength(result.base64, 'base64');
    if (outputSizeBytes > MAX_OUTPUT_SIZE) {
      await finishJob(job.id, {
        status: 'FAILED',
        errorCode: 'ERR_OUTPUT_TOO_LARGE',
        errorMessage: '輸出圖片過大',
        durationMs: Date.now() - startMs,
      });
      return;
    }

    await finishJob(job.id, {
      status: 'COMPLETED',
      outputBase64: result.base64,
      outputMime: result.mime,
      tokensUsed: result.tokens,
      durationMs: Date.now() - startMs,
    });
  } catch (error) {
    const errorCode =
      error instanceof Error && 'code' in error
        ? (error as { code: string }).code
        : 'ERR_INTERNAL';
    const errorMessage =
      error instanceof Error ? error.message : 'Unknown error';

    console.error(`[Worker] Job ${job.id} failed:`, errorMessage);

    await finishJob(job.id, {
      status: 'FAILED',
      errorCode,
      errorMessage,
      durationMs: Date.now() - startMs,
    });
  }
}

/**
 * Single worker tick: claim and process up to CONCURRENCY jobs in parallel.
 */
async function tick(): Promise<void> {
  if (isRunning) return; // Prevent concurrent ticks (GD-03)
  isRunning = true;

  try {
    // Claim up to CONCURRENCY jobs
    const jobs: Job[] = [];
    for (let i = 0; i < CONCURRENCY; i++) {
      const job = await claimJob();
      if (!job) break;
      jobs.push(job);
    }

    if (jobs.length === 0) return;

    // Process all claimed jobs in parallel
    await Promise.allSettled(jobs.map((job) => processJob(job)));
  } catch (error) {
    console.error('[Worker] Tick error:', error);
  } finally {
    isRunning = false;
  }
}

/**
 * Mark PROCESSING jobs that have been stuck for over 5 minutes as FAILED (GD-06).
 */
async function timeoutStaleJobs(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - TIMEOUT_MS);
    await failJobs(
      { status: 'PROCESSING', startedAt: { lt: cutoff } },
      { errorCode: 'ERR_WORKER_TIMEOUT', errorMessage: '處理逾時' },
    );
  } catch (error) {
    console.error('[Worker] Timeout check error:', error);
  }
}

/**
 * 把排隊太久、claimJob() 不會再領的任務標成 FAILED，否則會一直停在「排隊中」。
 */
async function expireQueuedJobs(): Promise<void> {
  try {
    const count = await failJobs(
      { status: 'QUEUED', expiresAt: { lte: new Date(Date.now() + TIMEOUT_MS) } },
      { errorCode: 'ERR_GONE', errorMessage: '等候過久，任務已過期，請重新生成' },
    );
    if (count > 0) {
      console.warn(`[Worker] Expired ${count} queued jobs without processing`);
    }
  } catch (error) {
    console.error('[Worker] Expire check error:', error);
  }
}

export function startWorker(): void {
  if (intervalId) return;
  console.log('[Worker] Starting worker (poll every 2s, concurrency 3)');

  intervalId = setInterval(async () => {
    await tick();
    await timeoutStaleJobs();
    await expireQueuedJobs();
  }, POLL_INTERVAL_MS);
}

export function stopWorker(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log('[Worker] Stopped');
  }
}
