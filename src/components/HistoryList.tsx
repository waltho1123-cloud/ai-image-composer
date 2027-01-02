'use client';

import { useEffect, useState } from 'react';
import { jobFailureMessage } from '@/lib/errors';

interface HistoryListProps {
  onSelectJob: (jobId: string) => void;
  refreshKey: number; // 改變時立刻重新抓清單
}

const POLL_INTERVAL_MS = 5000; // 有任務還沒結束，或上次抓取失敗
const EXPIRY_POLL_INTERVAL_MS = 60_000; // 只剩「結果會過期」要追蹤

interface Job {
  id: string;
  prompt: string;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  canView: boolean; // 已完成且結果還沒過期
}

const STATUS_CONFIG: Record<string, { label: string; color: string; bg: string }> = {
  QUEUED: { label: '排隊中', color: '#f59e0b', bg: 'rgba(245,158,11,0.1)' },
  PROCESSING: { label: '處理中', color: '#6366f1', bg: 'rgba(99,102,241,0.1)' },
  COMPLETED: { label: '已完成', color: '#22c55e', bg: 'rgba(34,197,94,0.1)' },
  FAILED: { label: '失敗', color: '#ef4444', bg: 'rgba(239,68,68,0.1)' },
};

function truncatePrompt(prompt: string, maxLen = 40): string {
  const chars = [...prompt];
  if (chars.length <= maxLen) return prompt;
  return chars.slice(0, maxLen).join('') + '...';
}

function formatTime(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleString('zh-TW', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function HistoryList({ onSelectJob, refreshKey }: HistoryListProps) {
  const [jobs, setJobs] = useState<Job[] | null>(null); // null 表示還沒成功載入過
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // fetch 寫在 effect 內，await 之後才 setState（effect 本體不會同步 setState）。
  // 清單裡還有未結束的任務，或這次抓取失敗（例如斷網）時，隔 5 秒再抓；
  // 全部結束但還有結果能看時，隔 1 分鐘再抓，過期後才會收起「查看」；都沒有就停止。
  useEffect(() => {
    let ignore = false; // refreshKey 又變了或元件已卸載，舊回應就不採用
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function fetchJobs() {
      let nextFetchMs: number | null = POLL_INTERVAL_MS;
      try {
        const res = await fetch('/api/v1/jobs', { credentials: 'include' });
        if (res.status === 401) nextFetchMs = null; // 登入已失效，再抓也沒用
        if (!res.ok) throw new Error('無法載入歷史紀錄');
        const data = await res.json();
        if (ignore) return;
        const nextJobs: Job[] = data.jobs || [];
        if (!nextJobs.some((job) => job.status === 'QUEUED' || job.status === 'PROCESSING')) {
          nextFetchMs = nextJobs.some((job) => job.canView) ? EXPIRY_POLL_INTERVAL_MS : null;
        }
        setJobs(nextJobs);
        setError(null);
      } catch (err) {
        if (ignore) return;
        setError(err instanceof Error ? err.message : '載入失敗');
      }
      setLoading(false);
      if (nextFetchMs !== null) timer = setTimeout(fetchJobs, nextFetchMs);
    }
    fetchJobs();

    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [refreshKey]);

  if (loading) {
    return (
      <div className="glass-card p-6">
        <h3 className="mb-4 text-sm font-medium text-[#e2e8f0]">歷史紀錄</h3>
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-lg bg-[#1e293b] shimmer" />
          ))}
        </div>
      </div>
    );
  }

  // 載入過之後，更新失敗就保留原本的內容
  if (error && !jobs) {
    return (
      <div className="glass-card p-6">
        <h3 className="mb-4 text-sm font-medium text-[#e2e8f0]">歷史紀錄</h3>
        <p className="text-sm text-[#ef4444]">{error}</p>
      </div>
    );
  }

  if (!jobs || jobs.length === 0) {
    return (
      <div className="glass-card p-6">
        <h3 className="mb-4 text-sm font-medium text-[#e2e8f0]">歷史紀錄</h3>
        <div className="flex flex-col items-center gap-2 py-8 text-[#64748b]">
          <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5m8.25 3v6.75m0 0l-3-3m3 3l3-3M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
          </svg>
          <p className="text-sm">尚無歷史紀錄</p>
        </div>
      </div>
    );
  }

  return (
    <div className="glass-card overflow-hidden">
      <div className="border-b border-border px-6 py-4">
        <h3 className="text-sm font-medium text-[#e2e8f0]">歷史紀錄</h3>
      </div>

      <div className="max-h-[400px] overflow-y-auto">
        {/* Table header */}
        <div className="sticky top-0 grid grid-cols-[1fr_2fr_auto_auto] gap-4 border-b border-border bg-[#0f172a]/90 px-6 py-3 text-xs font-medium text-[#64748b] backdrop-blur">
          <span>時間</span>
          <span>指令</span>
          <span>狀態</span>
          <span>操作</span>
        </div>

        {/* Table body */}
        {jobs.map((job) => {
          const config = STATUS_CONFIG[job.status] || STATUS_CONFIG.FAILED;
          return (
            <div
              key={job.id}
              className="grid grid-cols-[1fr_2fr_auto_auto] gap-4 border-b border-[#1e293b] px-6 py-3 text-sm transition-colors hover:bg-[#1e293b]/50"
            >
              <span className="text-[#94a3b8] text-xs self-center">
                {formatTime(job.createdAt)}
              </span>
              <span className="text-[#e2e8f0] truncate self-center" title={job.prompt}>
                {truncatePrompt(job.prompt)}
              </span>
              <span className="self-center">
                <span
                  className="inline-block rounded-full px-2.5 py-0.5 text-xs font-medium"
                  style={{ color: config.color, backgroundColor: config.bg }}
                >
                  {config.label}
                </span>
              </span>
              <span className="self-center">
                {job.canView ? (
                  <button
                    onClick={() => onSelectJob(job.id)}
                    className="rounded-md border border-border px-3 py-1 text-xs text-[#94a3b8] transition-all hover:border-[#6366f1]/50 hover:text-[#6366f1]"
                  >
                    查看
                  </button>
                ) : job.status === 'COMPLETED' ? (
                  <span className="text-xs text-[#64748b]" title="圖片只保留 1 小時">
                    已過期
                  </span>
                ) : (
                  <span className="text-xs text-[#475569]">--</span>
                )}
              </span>
              {job.status === 'FAILED' && (
                <p className="col-span-full -mt-2 text-xs text-[#94a3b8] sm:col-start-2">
                  原因：{jobFailureMessage(job.errorCode, job.errorMessage)}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
