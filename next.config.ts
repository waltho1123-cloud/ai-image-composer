import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ['@prisma/client', '@prisma/adapter-pg', 'pg'],
  experimental: {
    // 不讓 next dev 在 AGENTS.md 加入「要 AI 代理照升級提醒行事」的區塊。
    // 代價是 next dev／build 不再提醒安全升級，要自己定期跑 npm audit。
    agentUpgrade: false,
  },
};

export default nextConfig;
