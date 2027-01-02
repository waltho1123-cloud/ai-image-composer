# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

虛擬試穿 web 應用：使用者上傳模特照、上衣、下身三張圖加一段指令，背景 worker 呼叫影像模型產生一張合成圖。Next.js App Router＋Prisma 7＋PostgreSQL，介面文字一律繁體中文。`README.md` 是 create-next-app 的預設內容，沒有專案資訊。

## 指令

```bash
npm ci                          # lockfile 有更新就重跑；postinstall 會執行 prisma generate
npm run dev                     # 需要 .env 和 PostgreSQL；會一併啟動背景 worker（見下）
npm run lint                    # 單一檔案：npx eslint src/services/worker.ts
npx tsc --noEmit                # 型別檢查
npm run build                   # prisma generate && next build

# 改 prisma/schema.prisma 之後
npx prisma migrate dev --name <name> && npx prisma generate
```

沒有測試框架，也沒有測試檔；驗證靠 lint、型別檢查、build 和實際操作。

環境變數：`DATABASE_URL`、`SESSION_SECRET`（至少 32 字元，否則登入會丟錯）、`OPENAI_API_KEY`。`KIE_API_KEY`、`GEMINI_API_KEY` 只有換 provider 時才用到。`SIGNUP_INVITE_CODE`（至少 16 字元）是註冊邀請碼，沒設定或太短就完全關閉註冊，這是刻意的預設值。

Prisma client 產生在 `src/generated/prisma`（不進 git），從 `@/generated/prisma/client` 匯入，不是 `@prisma/client`。

## 架構

**任務流程**（資料庫就是佇列，沒有另外的 queue 服務）：

1. `POST /api/v1/jobs` 驗證輸入與每日額度，把三張圖轉成 base64 直接存進 `Job`，狀態 `QUEUED`，同一個 transaction 內把 `QuotaLog` 加一。上限是先加一、再看加完的次數，超過就整筆取消；改成先查再加會讓同時送出的請求一起通過。任務失敗會退回這一次，但內容被擋（`ERR_GEMINI_BLOCKED`）不退，每人每天也最多退 10 次（`QuotaLog.refundCount`，上限是 `lib/quota.ts` 的 `DAILY_REFUND_LIMIT`）；所以標成 `FAILED` 一律用 `services/fail-jobs.ts` 的 `failJobs()`，不要直接更新 `status`。
2. `src/instrumentation.ts` 在 Next.js server 啟動時，於同一個 process 內啟動 `services/worker.ts` 和 `services/cleanup.ts`，沒有獨立的 worker process。
3. worker 每 2 秒用 `FOR UPDATE SKIP LOCKED` 領最多 3 個任務並行處理，整批做完才領下一批，所以一個慢任務會擋住後面的。離 `expiresAt` 不到 5 分鐘的任務不領，直接標成 `FAILED`（`ERR_GONE`），因為來不及做完就看不到結果，只會白花付費呼叫；改領取條件時 `claimJob()` 和 `expireQueuedJobs()` 要一起改。
4. 前端 `ProgressBar` 用 SSE 連 `/jobs/[id]/stream`（伺服器端每 1.5 秒查一次資料庫），完成後 `ResultViewer` 再向 `/jobs/[id]/result` 取 base64。處理中的百分比是串流依 `startedAt` 估的，AI 服務不回報真實進度。串流不自己計時：排隊太久和處理逾時都等 worker 標成 `FAILED`，只有超過 `expiresAt` 才自己放棄等待。首頁載入時會從 `/jobs` 清單接回最近一個 `QUEUED`／`PROCESSING` 的任務。額度和歷史紀錄靠 `page.tsx` 的 `refreshKey` 在送出和結束時重抓；歷史紀錄裡還有未結束的任務時，另外每 5 秒重抓一次；全部結束但還有結果能看時每 1 分鐘重抓，過期後才會收起「查看」。
5. `expiresAt` 是建立後 1 小時。cleanup 每 10 分鐘清空過期任務的輸入與輸出 base64，但保留該列；歷史紀錄列出 7 天，因此已完成的任務仍可能回 `ERR_GONE`（410）；清單的 `canView` 表示還能不能看，條件要和 `/result` 一致。

`npm run dev` 也會領任務並呼叫真的付費 API，不要把本機的 `DATABASE_URL` 指向正式資料庫。

**Provider**：`services/providers/` 有 openai、kie、gemini 三個 `ImageProvider` 實作，但 `worker.ts` 寫死使用 `OpenAIProvider`。`Job.modelProvider`／`modelName` 只是 schema 預設值，不影響實際呼叫；換 provider 要改 `worker.ts`、換模型要改該 provider 的 `MODEL`，兩者都要用 migration 同步這兩個預設值。kie 和 gemini 會忽略尺寸、品質、格式選項。

**驗證**：沒有 middleware／proxy。每支 API route 自己呼叫 `getSession()`（HMAC 簽章 cookie，`src/lib/auth.ts`），新增 route 要記得加。查別人的任務回 `ERR_NOT_FOUND`，不回 403。沒有 `/me` 端點，首頁靠 `/quota` 和 `/jobs` 是否都成功來判斷登入狀態。讀請求內容一律用 `lib/request-body.ts` 的 `readJsonBody()`（上限 10KB）或 `readFormData()`，不要直接用 `request.json()`、`request.formData()`：它們沒有上限，會先把整包讀進記憶體。

**登入次數限制**：`src/lib/login-limiter.ts`，15 分鐘內同一帳號＋IP 失敗 5 次、同一帳號 20 次、同一 IP 30 次就回 429。計數在記憶體，只適用單一 process，重新部署會歸零。次數要在驗密碼之前先算，登入成功或資料庫出錯才退回，否則並行請求會繞過；退到 0 的計數要刪掉，否則大量送出會把別的計數擠掉。來源 IP 只能取 `X-Forwarded-For` 最右段（反向代理加的），是內網位址或無法解析時只剩同一帳號 20 次這道限制；前面若再加一層 CDN 或代理，這裡要跟著改。

**錯誤**：共用代碼與中文訊息在 `src/lib/errors.ts`（少數如 `ERR_INVALID_INPUT` 直接寫在 route 內）。provider 把失敗包成 `AppError`，worker 把 `code` 寫進 `Job.errorCode`；沒有 `code` 的例外（例如缺 API key）記為 `ERR_INTERNAL`。`Job.errorMessage` 可能是原始例外訊息，顯示給使用者前一律經過 `errors.ts` 的 `jobFailureMessage()`。`ERR_GEMINI_*` 是歷史命名，三個 provider 共用。

## 改動時要一起改的地方

- **輸出選項（尺寸／品質／格式）**：`providers/types.ts`、`api/v1/jobs/route.ts` 的 `ALLOWED_*`（不在清單內會靜默退回預設值）、`worker.ts` 的型別轉換、`page.tsx` 的 state 與選單。
- **每日額度 20 次**：`api/v1/jobs/route.ts` 的 `DAILY_QUOTA` 和 `api/v1/quota/route.ts` 的 `DAILY_LIMIT`。在台灣午夜重置（和 server 時區無關），日期一律用 `lib/quota.ts` 的 `quotaDate()` 計算；扣和退的日期算法不同就會退錯天。
- **5 分鐘逾時**：`worker.ts`、`cleanup.ts`（從開始處理時起算）、`providers/kie.ts`（從開始輪詢時起算）各有一份。worker 用 `signal` 把整個任務（含重試）的期限傳給 provider，只有 openai 會遵守；kie 和 gemini 忽略它，換用前要補上。寫入最終狀態（`finishJob()` 和兩份 `timeoutStaleJobs()`）一律帶 `status: 'PROCESSING'` 條件，逾時後才到的結果會被丟棄；不要改成不帶條件的 `job.update`。
- **上傳限制（單張 10MB、指令 1000 字）**：`src/lib/validation.ts` 和前端的 `ImageUpload`、`PromptInput`、`page.tsx`；整個請求的上限是 `api/v1/jobs/route.ts` 的 `MAX_REQUEST_BYTES`（31MB），調高單張上限時要一起調。圖片格式以 `detectImageMime()` 判斷的內容為準，不要用 `file.type`；新增格式時這裡、`ALLOWED_MIMES` 和 `ImageUpload` 要一起改。
- **密碼長度（8 字元到 72 bytes）**：只在設定新密碼時檢查（`validateNewPassword()`），登入不檢查，否則舊帳號的短密碼會不能登入。上限來自 bcrypt；改數字時 `errors.ts` 的 `ERR_PASSWORD_LENGTH` 訊息要一起改。

## 其他注意事項

- 查 `Job` 清單或詳情時一定要用 `select` 排除 `*Base64` 欄位，單列可達數十 MB。
- raw SQL 寫時間要用 `NOW() AT TIME ZONE 'UTC'`，不能直接用 `NOW()`：欄位是不帶時區的 timestamp，Prisma 以 UTC 讀寫，資料庫時區不是 UTC 時（本機是 Asia/Taipei）會差好幾個小時。
- `eslint-plugin-react-hooks` 7.1 禁止在 effect 本體同步 `setState`。現有元件的做法是在 render 階段比對前一個 prop 再重設 state，fetch 則在 effect 內 `await` 之後才 `setState`。
- 部署在 Vultr＋Coolify（2026-10 起，已不用 Zeabur）：`main` 有更新就自動用 `Dockerfile` 建置並上線，所以合併 PR 等於部署。Coolify 不會在 GitHub 留部署紀錄，不要用 GitHub deployments 判斷線上版本。
- `start.sh` 先跑 `prisma migrate deploy`，失敗時只印 `Migration skipped` 就繼續啟動；有新 migration 時，部署後要在 Coolify 的 Logs 確認有套用。
- 這是公開 repo，文件、commit 和 PR 都不寫內部網域。
