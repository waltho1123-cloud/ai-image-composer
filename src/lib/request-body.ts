import { AppError } from '@/lib/errors';

const MAX_JSON_BYTES = 10 * 1024; // 10KB，帳號密碼用不到這麼多

/**
 * 讀取整個請求內容，超過 maxBytes 就停止接收並丟出 ERR_PAYLOAD_TOO_LARGE。
 * request.json() 和 request.formData() 都沒有上限，會先把全部內容讀進記憶體。
 */
async function readBody(request: Request, maxBytes: number): Promise<Buffer<ArrayBuffer>> {
  if (Number(request.headers.get('content-length')) > maxBytes) {
    throw new AppError('ERR_PAYLOAD_TOO_LARGE');
  }

  // Content-Length 可以不帶，所以邊讀邊算
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      reader.cancel().catch(() => {});
      throw new AppError('ERR_PAYLOAD_TOO_LARGE');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** 讀取 JSON，上限 10KB。不是 JSON 物件時回傳空物件，由呼叫端當成缺少欄位處理。 */
export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const data = await readBody(request, MAX_JSON_BYTES);
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(data));
    return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 讀取上傳表單，超過 maxBytes 就不收。 */
export async function readFormData(request: Request, maxBytes: number): Promise<FormData> {
  const data = await readBody(request, maxBytes);
  const contentType = request.headers.get('content-type') ?? '';
  return new Response(data, { headers: { 'content-type': contentType } }).formData();
}
