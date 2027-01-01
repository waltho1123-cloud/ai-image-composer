import { createHash, timingSafeEqual } from 'crypto';

const MIN_CODE_LENGTH = 16;

/**
 * 註冊預設關閉：沒有設定 SIGNUP_INVITE_CODE，或長度太短（容易被猜到），都視為不開放。
 * 只能在 server 端呼叫；邀請碼不可以回傳給前端或寫進 log。
 */
function getInviteCode(): string | null {
  const code = process.env.SIGNUP_INVITE_CODE?.trim();
  return code && code.length >= MIN_CODE_LENGTH ? code : null;
}

export function isRegistrationOpen(): boolean {
  return getInviteCode() !== null;
}

/** 先雜湊成固定長度再比對，避免從回應時間推測邀請碼的內容或長度。 */
export function isValidInviteCode(input: unknown): boolean {
  const expected = getInviteCode();
  if (!expected || typeof input !== 'string') return false;

  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(input.trim()), digest(expected));
}
