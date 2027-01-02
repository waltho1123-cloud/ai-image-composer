import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/prisma';
import { createSession } from '@/lib/auth';
import { AppError, errorResponse } from '@/lib/errors';
import type { ErrorCode } from '@/lib/errors';
import { isRegistrationOpen, isValidInviteCode } from '@/lib/registration';
import { readJsonBody } from '@/lib/request-body';
import { validateNewPassword } from '@/lib/validation';

export async function POST(request: NextRequest) {
  try {
    if (!isRegistrationOpen()) {
      return errorResponse('ERR_REGISTRATION_CLOSED');
    }

    const { email, password, inviteCode } = await readJsonBody(request);

    // 先驗邀請碼再查資料庫，沒有邀請碼的人無法用這支 API 探測哪些 email 已註冊
    if (!isValidInviteCode(inviteCode)) {
      return errorResponse('ERR_INVALID_INVITE');
    }

    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      return Response.json(
        { error: { code: 'ERR_INVALID_INPUT', message: '請提供 email 和 password' } },
        { status: 400 },
      );
    }

    validateNewPassword(password);

    // Check if email already exists
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return Response.json(
        { error: { code: 'ERR_EMAIL_TAKEN', message: '此 email 已被註冊' } },
        { status: 409 },
      );
    }

    // Hash password and create user
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { email, passwordHash },
    });

    // Set session cookie
    await createSession(user.id, user.email);

    return Response.json(
      { userId: user.id, email: user.email },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof AppError) return errorResponse(error.code);
    console.error('[register] Error:', error);
    return errorResponse('ERR_INTERNAL' as ErrorCode);
  }
}
