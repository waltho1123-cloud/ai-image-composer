import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

/**
 * 登入失敗次數限制。計數放在記憶體：網站只有一個 process，重新部署會歸零；改成多個實例時要換成共用儲存。
 *
 * - 同一帳號＋同一 IP：擋一般的猜密碼。上限最低，所以單一來源會先卡在這裡，無法把別人的帳號鎖住。
 * - 同一帳號（不分 IP）：擋換 IP 猜同一個帳號。
 * - 同一 IP（不分帳號）：擋拿一組密碼試很多帳號。
 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ACCOUNT_AND_IP = 5;
const MAX_ACCOUNT = 20;
const MAX_IP = 30;
const MAX_BUCKETS = 100_000;

interface Bucket {
  count: number;
  resetAt: number;
}

// 每筆的期限長度相同，所以 Map 的插入順序就是到期順序，最前面的最早到期
const buckets = new Map<string, Bucket>();

const privateRanges = new BlockList();
privateRanges.addSubnet('10.0.0.0', 8);
privateRanges.addSubnet('172.16.0.0', 12);
privateRanges.addSubnet('192.168.0.0', 16);
privateRanges.addSubnet('127.0.0.0', 8);
privateRanges.addSubnet('169.254.0.0', 16);
privateRanges.addAddress('::1', 'ipv6');
privateRanges.addSubnet('fc00::', 7, 'ipv6');
privateRanges.addSubnet('fe80::', 10, 'ipv6');

/**
 * 只取 X-Forwarded-For 最右邊的一段：那是反向代理加上的，左邊的都可能是訪客自己填的。
 * 內網位址代表看到的是代理而不是訪客，當成無法辨識，以免所有人共用同一個計數而互相鎖住。
 */
function clientIp(headers: Headers): string | null {
  const last = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? '';
  const ip = last.replace(/^::ffff:(?=\d+\.)/i, '');
  const version = isIP(ip);
  if (version === 0) return null;
  return privateRanges.check(ip, version === 6 ? 'ipv6' : 'ipv4') ? null : ip;
}

/** 鍵值一律雜湊成固定長度：email 由訪客決定長度，直接當鍵值會把整串留在記憶體。 */
function bucketKey(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\n')).digest('base64url');
}

function openBucket(key: string, now: number): Bucket {
  for (const [oldestKey, oldest] of buckets) {
    if (oldest.resetAt > now && buckets.size < MAX_BUCKETS) break;
    buckets.delete(oldestKey);
  }
  const bucket = { count: 0, resetAt: now + WINDOW_MS };
  buckets.set(key, bucket);
  return bucket;
}

export type LoginAttempt =
  | { allowed: false; retryAfterSec: number }
  | {
      allowed: true;
      /** 密碼正確：這次不算失敗，並清掉這個帳號在這個 IP 的失敗次數。 */
      succeed: () => void;
      /** 沒有驗到密碼就出錯（例如資料庫斷線）：這次不算失敗。 */
      cancel: () => void;
    };

/**
 * 在驗證密碼「之前」呼叫，先把這次算成失敗，成功後才退回。
 * 如果等驗完才計數，同時送出的大量請求會全部通過檢查。
 */
export function beginLoginAttempt(email: string, headers: Headers): LoginAttempt {
  const now = Date.now();
  const account = email.trim().toLowerCase();
  const ip = clientIp(headers);

  const limits = [{ key: bucketKey('account', account), max: MAX_ACCOUNT }];
  const accountAndIpKey = ip && bucketKey('account-ip', ip, account);
  if (ip && accountAndIpKey) {
    limits.push({ key: bucketKey('ip', ip), max: MAX_IP });
    limits.push({ key: accountAndIpKey, max: MAX_ACCOUNT_AND_IP });
  }

  const active = limits.map(({ key, max }) => {
    const bucket = buckets.get(key);
    return { key, max, bucket: bucket && bucket.resetAt > now ? bucket : undefined };
  });

  const blockedUntil = Math.max(
    0,
    ...active.map(({ bucket, max }) => (bucket && bucket.count >= max ? bucket.resetAt : 0)),
  );
  if (blockedUntil > 0) {
    return { allowed: false, retryAfterSec: Math.ceil((blockedUntil - now) / 1000) };
  }

  const counted = active.map(({ key, bucket }) => {
    if (!bucket) buckets.delete(key); // 已到期的同名計數要先移除，重新插入才會排到最後面
    const target = bucket ?? openBucket(key, now);
    target.count += 1;
    return { key, bucket: target };
  });

  const cancel = () => {
    for (const { key, bucket } of counted) {
      bucket.count -= 1;
      // 歸零就移除：不算失敗的請求不能留下空的計數，否則大量送出就能把真正的失敗紀錄擠掉
      if (bucket.count === 0 && buckets.get(key) === bucket) buckets.delete(key);
    }
  };
  return {
    allowed: true,
    cancel,
    succeed: () => {
      cancel();
      if (accountAndIpKey) buckets.delete(accountAndIpKey);
    },
  };
}
