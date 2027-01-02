import { AppError } from '@/lib/errors';

const ALLOWED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_PROMPT_LENGTH = 1000;

export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72; // bcrypt 只看前 72 bytes，超過的部分不會被檢查

export function validateImage(file: File): void {
  if (!ALLOWED_MIMES.has(file.type)) {
    throw new AppError('ERR_INVALID_MIME');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new AppError('ERR_FILE_TOO_LARGE');
  }
}

/**
 * 依檔案開頭的位元組判斷真正的圖片格式，不是支援的格式就回傳 null。
 * 瀏覽器給的 file.type 只看副檔名，不能相信。這裡不解碼，開頭正確但內容損壞的圖仍會通過。
 */
export function detectImageMime(data: Buffer): string | null {
  const hasBytes = (bytes: string, offset = 0) =>
    data.toString('latin1', offset, offset + bytes.length) === bytes;

  if (hasBytes('\xff\xd8\xff')) return 'image/jpeg';
  if (hasBytes('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (hasBytes('RIFF') && hasBytes('WEBP', 8)) return 'image/webp';
  return null;
}

/** 只用在設定新密碼；登入時不檢查，以免舊帳號的短密碼不能登入。 */
export function validateNewPassword(password: string): void {
  // 前端也會匯入這個檔案，用 Buffer 會讓瀏覽器多載一份 polyfill
  const bytes = new TextEncoder().encode(password).length;
  if (password.length < MIN_PASSWORD_LENGTH || bytes > MAX_PASSWORD_BYTES) {
    throw new AppError('ERR_PASSWORD_LENGTH');
  }
}

export function validatePrompt(prompt: string): void {
  const trimmed = prompt.trim();
  // Use spread to count Unicode characters correctly (GD-08)
  if (trimmed.length === 0 || [...trimmed].length > MAX_PROMPT_LENGTH) {
    throw new AppError('ERR_PROMPT_TOO_LONG');
  }
}
