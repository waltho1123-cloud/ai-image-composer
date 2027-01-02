'use client';

import { useEffect, useState } from 'react';

interface QuotaData {
  used: number;
  limit: number;
  remaining: number;
  refundsRemaining: number; // 今天失敗還能退回幾次
}

interface QuotaDisplayProps {
  refreshKey: number; // 改變時重新抓額度
}

export default function QuotaDisplay({ refreshKey }: QuotaDisplayProps) {
  const [quota, setQuota] = useState<QuotaData | null>(null);
  const [loading, setLoading] = useState(true);

  // fetch 寫在 effect 內並先宣告再呼叫；await 之後才 setState（effect 本體不會同步 setState）
  useEffect(() => {
    let ignore = false; // refreshKey 又變了或元件已卸載，舊回應就不採用

    async function fetchQuota() {
      try {
        const res = await fetch('/api/v1/quota', { credentials: 'include' });
        if (!res.ok) throw new Error('Failed to fetch quota');
        const data: QuotaData = await res.json();
        if (!ignore) setQuota(data);
      } catch {
        // 保留上一次的額度；第一次就失敗則維持 null，不顯示
      } finally {
        if (!ignore) setLoading(false);
      }
    }
    fetchQuota();

    return () => {
      ignore = true;
    };
  }, [refreshKey]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-[#94a3b8]">
        <div className="h-4 w-16 rounded bg-[#1e293b] shimmer" />
      </div>
    );
  }

  if (!quota) return null;

  const percentage = (quota.used / quota.limit) * 100;
  const isExhausted = quota.remaining <= 0;
  const isLow = quota.remaining <= 3 && quota.remaining > 0;

  // SVG ring dimensions
  const size = 36;
  const strokeWidth = 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (percentage / 100) * circumference;

  return (
    <div className="flex items-center gap-2">
      {/* Ring progress */}
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(99,102,241,0.15)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={isExhausted ? '#ef4444' : isLow ? '#f59e0b' : '#6366f1'}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          className="transition-all duration-500"
        />
      </svg>
      <div className="flex flex-col">
        <span
          className={`text-xs font-medium ${
            isExhausted
              ? 'text-[#ef4444]'
              : isLow
                ? 'text-[#f59e0b]'
                : 'text-[#94a3b8]'
          }`}
        >
          {quota.used}/{quota.limit}
        </span>
        {isExhausted && (
          <span className="text-[10px] text-[#ef4444]">配額已用完</span>
        )}
        {!isExhausted && quota.refundsRemaining <= 0 && (
          <span className="text-[10px] text-[#f59e0b]">今天失敗次數過多，之後失敗也會扣次數</span>
        )}
      </div>
    </div>
  );
}
