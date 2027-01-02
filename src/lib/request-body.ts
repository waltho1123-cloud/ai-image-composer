import { AppError } from '@/lib/errors';

const MAX_JSON_BYTES = 10 * 1024; // 10KB，帳號密碼用不到這麼多

/**
 * 讀取 JSON 內容並限制大小。不能直接用 request.json()：它沒有上限，
 * 沒登入的人也能送出很大的內容塞滿記憶體。不是 JSON 物件時回傳空物件，由呼叫端當成缺少欄位處理。
 */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length')) > MAX_JSON_BYTES) {
    throw new AppError('ERR_PAYLOAD_TOO_LARGE');
  }

  // Content-Length 可以不帶，所以邊讀邊算，超過就停止接收
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      reader.cancel().catch(() => {});
      throw new AppError('ERR_PAYLOAD_TOO_LARGE');
    }
    chunks.push(value);
  }

  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
    return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
