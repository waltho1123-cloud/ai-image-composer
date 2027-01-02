import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { createSession } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/errors';
import type { ErrorCode } from '@/lib/errors';
import { beginLoginAttempt } from '@/lib/login-limiter';
import { readJsonBody } from '@/lib/request-body';

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await readJsonBody(request);

    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      return Response.json(
        { error: { code: 'ERR_INVALID_INPUT', message: '請提供 email 和 password' } },
        { status: 400 },
      );
    }

    // PostgreSQL 的文字不能含 NUL，查詢一定會出錯
    if (email.includes('\0')) {
      return errorResponse('ERR_INVALID_CREDENTIALS');
    }

    const attempt = beginLoginAttempt(email, request.headers);
    if (!attempt.allowed) {
      const minutes = Math.ceil(attempt.retryAfterSec / 60);
      return Response.json(
        {
          error: {
            code: 'ERR_RATE_LIMITED',
            message: `登入失敗次數過多，請 ${minutes} 分鐘後再試`,
          },
        },
        { status: 429, headers: { 'Retry-After': String(attempt.retryAfterSec) } },
      );
    }

    let user;
    let match = false;
    try {
      user = await prisma.user.findUnique({ where: { email } });
      match = user !== null && (await bcrypt.compare(password, user.passwordHash));
    } catch (error) {
      attempt.cancel();
      throw error;
    }

    if (!user || !match) {
      return errorResponse('ERR_INVALID_CREDENTIALS');
    }
    attempt.succeed();

    // Set session cookie
    await createSession(user.id, user.email);

    return Response.json({ userId: user.id, email: user.email });
  } catch (error) {
    if (error instanceof AppError) return errorResponse(error.code);
    console.error('[login] Error:', error);
    return errorResponse('ERR_INTERNAL' as ErrorCode);
  }
}
