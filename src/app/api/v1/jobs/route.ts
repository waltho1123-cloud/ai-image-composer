import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { quotaDate } from '@/lib/quota';
import { readFormData } from '@/lib/request-body';
import { detectImageMime, validateImage, validatePrompt } from '@/lib/validation';
import { errorResponse, AppError } from '@/lib/errors';
import type { ErrorCode } from '@/lib/errors';

const DAILY_QUOTA = 20;
const MAX_REQUEST_BYTES = 31 * 1024 * 1024; // 三張圖合計上限 30MB，加上指令和表單格式的空間
const CREATE_JOB_TIMEOUT_MS = 15_000; // 預設 5 秒，大圖寫入加上同一人同時送出的排隊可能不夠

// POST /api/v1/jobs -- Create a new job
export async function POST(request: NextRequest) {
  try {
    // Auth check
    const session = await getSession();
    if (!session) {
      return errorResponse('ERR_UNAUTHORIZED' as ErrorCode);
    }

    // Parse multipart/form-data
    const formData = await readFormData(request, MAX_REQUEST_BYTES);
    const modelImage = formData.get('modelImage') as File | null;
    const topImage = formData.get('topImage') as File | null;
    const bottomImage = formData.get('bottomImage') as File | null;
    const prompt = formData.get('prompt') as string | null;
    const outputSizeRaw = (formData.get('outputSize') as string | null) ?? 'auto';
    const outputQualityRaw = (formData.get('outputQuality') as string | null) ?? 'auto';
    const outputFormatRaw = (formData.get('outputFormat') as string | null) ?? 'png';

    const ALLOWED_SIZES = ['auto', '2048x2048', '2048x1152', '3840x2160', '2160x3840'];
    const ALLOWED_QUALITY = ['auto', 'low', 'medium', 'high'];
    const ALLOWED_FORMAT = ['png', 'jpeg', 'webp'];
    const outputSize = ALLOWED_SIZES.includes(outputSizeRaw) ? outputSizeRaw : 'auto';
    const outputQuality = ALLOWED_QUALITY.includes(outputQualityRaw) ? outputQualityRaw : 'auto';
    const outputFormat = ALLOWED_FORMAT.includes(outputFormatRaw) ? outputFormatRaw : 'png';

    if (!modelImage || !topImage || !bottomImage || !prompt) {
      return Response.json(
        { error: { code: 'ERR_INVALID_INPUT', message: '請提供模特照、上身衣服照、下身衣服照和指令' } },
        { status: 400 },
      );
    }

    // Validate inputs (throws AppError on failure)
    validateImage(modelImage);
    validateImage(topImage);
    validateImage(bottomImage);

    // Validate total size <= 30MB
    const totalSize = modelImage.size + topImage.size + bottomImage.size;
    if (totalSize > 30 * 1024 * 1024) {
      return Response.json(
        { error: { code: 'ERR_INVALID_INPUT', message: '三張圖片總大小不可超過 30MB' } },
        { status: 400 },
      );
    }

    validatePrompt(prompt);

    // 先擋掉已經用完的人，省下轉檔。這裡只是提早拒絕，真正的上限在下面的 transaction 內檢查
    const now = new Date();
    const today = quotaDate(now);

    const existingQuota = await prisma.quotaLog.findUnique({
      where: {
        userId_date: {
          userId: session.userId,
          date: today,
        },
      },
    });

    if (existingQuota && existingQuota.count >= DAILY_QUOTA) {
      return errorResponse('ERR_QUOTA_EXCEEDED' as ErrorCode);
    }

    // 檢查實際內容再轉成 base64。格式以內容為準：這三種格式的副檔名互相取錯照樣能用，送給 AI 的格式也才會對
    const images: { base64: string; mime: string }[] = [];
    for (const [label, file] of [
      ['模特全身照', modelImage],
      ['上身衣服', topImage],
      ['下身衣服', bottomImage],
    ] as const) {
      const data = Buffer.from(await file.arrayBuffer());
      const mime = detectImageMime(data);
      if (!mime) {
        return Response.json(
          {
            error: {
              code: 'ERR_INVALID_MIME',
              message: `「${label}」不是有效的 JPG、PNG 或 WebP 圖片，請換一張`,
            },
          },
          { status: 400 },
        );
      }
      images.push({ base64: data.toString('base64'), mime });
    }
    const [model, top, bottom] = images;

    // 先扣額度再建任務，超過上限就整筆取消。一定要看扣完的次數，不能先查再扣：
    // 同一人同時送出時，upsert 會鎖住同一列排隊，每個請求看到的次數才是準的。
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour from now
    const job = await prisma.$transaction(
      async (tx) => {
        const { count } = await tx.quotaLog.upsert({
          where: {
            userId_date: {
              userId: session.userId,
              date: today,
            },
          },
          create: {
            userId: session.userId,
            date: today,
            count: 1,
          },
          update: {
            count: { increment: 1 },
          },
        });
        if (count > DAILY_QUOTA) throw new AppError('ERR_QUOTA_EXCEEDED');

        return tx.job.create({
          data: {
            userId: session.userId,
            prompt: prompt.trim(),
            modelImageBase64: model.base64,
            modelImageMime: model.mime,
            topImageBase64: top.base64,
            topImageMime: top.mime,
            bottomImageBase64: bottom.base64,
            bottomImageMime: bottom.mime,
            outputSize,
            outputQuality,
            outputFormat,
            status: 'QUEUED',
            createdAt: now, // 和扣額度用同一個時間點，失敗退額度時才會退到同一天
            expiresAt,
          },
          select: { id: true, status: true, createdAt: true }, // 不要把整包圖片再讀回來
        });
      },
      { timeout: CREATE_JOB_TIMEOUT_MS },
    );

    return Response.json(
      {
        jobId: job.id,
        status: job.status,
        createdAt: job.createdAt,
        estimatedSeconds: 25,
      },
      { status: 202 },
    );
  } catch (error) {
    if (error instanceof AppError) {
      return errorResponse(error.code);
    }
    console.error('[POST /api/v1/jobs] Error:', error);
    return errorResponse('ERR_INTERNAL' as ErrorCode);
  }
}

// GET /api/v1/jobs -- List user's jobs (last 7 days)
export async function GET(request: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return errorResponse('ERR_UNAUTHORIZED' as ErrorCode);
    }

    const { searchParams } = request.nextUrl;
    const page = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get('limit') ?? '20', 10) || 20));
    const skip = (page - 1) * limit;

    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [jobs, total] = await Promise.all([
      prisma.job.findMany({
        where: {
          userId: session.userId,
          createdAt: { gte: sevenDaysAgo },
        },
        select: {
          id: true,
          userId: true,
          prompt: true,
          modelImageMime: true,
          topImageMime: true,
          bottomImageMime: true,
          outputMime: true,
          status: true,
          errorCode: true,
          errorMessage: true,
          durationMs: true,
          tokensUsed: true,
          startedAt: true,
          completedAt: true,
          expiresAt: true,
          createdAt: true,
          modelProvider: true,
          modelName: true,
          // Exclude base64 fields
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.job.count({
        where: {
          userId: session.userId,
          createdAt: { gte: sevenDaysAgo },
        },
      }),
    ]);

    return Response.json({
      // 由伺服器判斷還能不能看結果，和 /result 用同一個時鐘，不受使用者電腦時間影響
      jobs: jobs.map((job) => ({
        ...job,
        canView: job.status === 'COMPLETED' && now <= job.expiresAt,
      })),
      total,
      page,
      limit,
    });
  } catch (error) {
    console.error('[GET /api/v1/jobs] Error:', error);
    return errorResponse('ERR_INTERNAL' as ErrorCode);
  }
}
