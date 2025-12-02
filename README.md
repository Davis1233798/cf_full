# CF Full - Cloudflare Worker Proxy + 無頭瀏覽器點擊器

## 專案結構

- \`worker.js\` - Cloudflare Worker 程式，提供 VLESS/Trojan 代理服務
- \`clicker.js\` - 無頭瀏覽器點擊器，部署於外部 VPS

---

## 部署指南

### 一、部署 worker.js 到 Cloudflare Worker

#### 方法 1：透過 Cloudflare Dashboard（推薦新手）

1. 登入 [Cloudflare Dashboard](https://dash.cloudflare.com/)
2. 進入 **Workers & Pages** → 點擊 **Create application** → **Create Worker**
3. 給 Worker 取個名字（例如：\`my-proxy\`）
4. 點擊 **Deploy** 建立空白 Worker
5. 點擊 **Edit code**，將 \`worker.js\` 的完整內容貼入
6. 點擊 **Save and Deploy**

#### 方法 2：透過 Wrangler CLI

\`\`\`bash
# 安裝 Wrangler
npm install -g wrangler

# 登入 Cloudflare
wrangler login

# 建立 wrangler.toml
cat > wrangler.toml << 'EOF'
name = "cf-proxy"
main = "worker.js"
compatibility_date = "2024-01-01"

[vars]
# 環境變數在這裡設定或透過 Dashboard 設定

[[kv_namespaces]]
binding = "KV"
id = "your-kv-namespace-id"
EOF

# 建立 KV 命名空間
wrangler kv:namespace create "KV"
# 將輸出的 id 填入 wrangler.toml

# 部署
wrangler deploy
\`\`\`

#### 設定環境變數（必要）

在 Cloudflare Dashboard → Workers → 你的 Worker → **Settings** → **Variables**：

| 變數名稱 | 說明 | 必填 |
|----------|------|------|
| \`ADMIN\` 或 \`PASSWORD\` | 管理員密碼 | ✅ |
| \`UUID\` | 自訂 UUID（留空會自動生成） | ❌ |
| \`KEY\` | 加密秘鑰 | ❌ |
| \`PROXYIP\` | 反代 IP（可用逗號分隔多個） | ❌ |
| \`DEBUG\` | 設為 \`true\` 啟用除錯日誌 | ❌ |

#### 綁定 KV 命名空間（必要）

1. 進入 **Workers & Pages** → **KV**
2. 點擊 **Create a namespace**，名稱隨意（如 \`proxy-kv\`）
3. 回到 Worker 設定 → **Settings** → **Bindings**
4. 點擊 **Add binding** → **KV Namespace**
5. Variable name 填 \`KV\`，選擇剛建立的 namespace

#### 驗證部署成功

訪問 \`https://your-worker.workers.dev/login\`，應該看到登入頁面。

---

### 二、部署 clicker.js 到 VPS

#### 1. 前置需求

\`\`\`bash
# 確認 Node.js 版本 >= 18
node -v

# 安裝 Node.js（如果未安裝）
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# 安裝 Chrome 依賴（Ubuntu/Debian）
sudo apt-get install -y chromium-browser libx11-xcb1 libxcomposite1 \\
  libxcursor1 libxdamage1 libxi6 libxtst6 libnss3 libcups2 libxss1 \\
  libxrandr2 libasound2 libpangocairo-1.0-0 libatk1.0-0 libatk-bridge2.0-0 libgtk-3-0
\`\`\`

#### 2. 下載專案

\`\`\`bash
git clone https://github.com/Davis1233798/cf_full.git
cd cf_full
\`\`\`

#### 3. 安裝依賴

\`\`\`bash
npm install

# 安裝 Xray（用於連接 Cloudflare Worker）
npm run install-xray
\`\`\`

#### 4. 執行

\`\`\`bash
# 單次執行
node clicker.js \\
  --url="https://example.com" \\
  --worker="your-worker.workers.dev" \\
  --uuid="your-uuid-here" \\
  --webhook="https://discord.com/api/webhooks/xxx" \\
  --instances=3 \\
  --duration=60

# 迴圈模式 + 多 ProxyIP 輪換
node clicker.js \\
  --url="https://example.com" \\
  --worker="your-worker.workers.dev" \\
  --uuid="your-uuid-here" \\
  --webhook="https://discord.com/api/webhooks/xxx" \\
  --instances=10 \\
  --proxyip="1.2.3.4,5.6.7.8,9.10.11.12" \\
  --loop
\`\`\`

#### 5. 使用環境變數（推薦用於生產環境）

\`\`\`bash
# 建立 .env 檔案或直接 export
export WORKER_HOST=your-worker.workers.dev
export UUID=your-uuid-here
export TARGET_URL=https://example.com
export DISCORD_WEBHOOK=https://discord.com/api/webhooks/xxx
export INSTANCES=10
export PROXY_IPS="1.2.3.4,5.6.7.8,9.10.11.12"
export LOOP_MODE=true

node clicker.js
\`\`\`

#### 6. 使用 PM2 持續運行（推薦）

\`\`\`bash
# 安裝 PM2
npm install -g pm2

# 啟動
pm2 start clicker.js --name "clicker" -- \\
  --url="https://example.com" \\
  --worker="your-worker.workers.dev" \\
  --uuid="your-uuid" \\
  --loop

# 查看日誌
pm2 logs clicker

# 設定開機自啟
pm2 startup
pm2 save
\`\`\`

---

## 參數說明

| 參數 | 環境變數 | 說明 | 預設值 |
|------|----------|------|--------|
| \`--url\`, \`--target\` | \`TARGET_URL\` | 目標網址（必填） | - |
| \`--worker\`, \`--host\` | \`WORKER_HOST\` | Cloudflare Worker 主機 | - |
| \`--uuid\` | \`UUID\` | VLESS/Trojan UUID | - |
| \`--protocol\` | \`PROTOCOL\` | 協議類型：vless 或 trojan | vless |
| \`--webhook\`, \`--discord\` | \`DISCORD_WEBHOOK\` | Discord Webhook URL | - |
| \`--duration\` | \`CLICK_DURATION\` | 點擊持續時間（秒） | 60 |
| \`--instances\` | \`INSTANCES\` | 瀏覽器實例數 | 1 |
| \`--proxyip\` | \`PROXY_IPS\` | ProxyIP 列表（逗號分隔） | - |
| \`--loop\` | \`LOOP_MODE=true\` | 啟用無限迴圈模式 | false |
| \`--rounds\` | \`LOOP_ROUNDS\` | 迴圈輪數（0=無限） | 0 |
| \`--rotation\` | \`ROTATION_MODE\` | ProxyIP 輪換：sequential/random | sequential |

---

## 除錯指南

### Cloudflare Worker 除錯

#### 方法 1：使用 Wrangler tail（推薦）

\`\`\`bash
# 即時查看日誌
wrangler tail your-worker-name

# 帶過濾條件
wrangler tail your-worker-name --status=error
wrangler tail your-worker-name --search="ProxyIP"
\`\`\`

#### 方法 2：啟用 DEBUG 模式

設定環境變數 \`DEBUG=true\`，然後訪問：
- \`https://your-worker.workers.dev/admin/debug\` - 查看除錯狀態

### VPS clicker.js 除錯

\`\`\`bash
# 啟用詳細日誌
DEBUG=* node clicker.js ...

# 查看 PM2 日誌
pm2 logs clicker --lines 100
\`\`\`

---

## 功能特性

### worker.js
- ✅ VLESS / Trojan 協議支援
- ✅ 多 ProxyIP 輪換
- ✅ 管理面板
- ✅ 訂閱生成
- ✅ 安全性強化（Cookie Secure、hostname 驗證）
- ✅ WebSocket 競爭條件修復
- ✅ 除錯日誌

### clicker.js
- ✅ Puppeteer Stealth 插件
- ✅ 擬人化點擊（貝茲曲線滑鼠移動）
- ✅ 多瀏覽器實例並行（最多 10 個）
- ✅ 迴圈模式 + ProxyIP 輪換
- ✅ Discord Webhook 通知
- ✅ 連線測試 + 自動重試

---

## 注意事項

1. VPS 建議記憶體至少 4GB（10 個瀏覽器約需 2-3GB）
2. Xray 需要有執行權限：\`chmod +x xray\`
3. 如果 Chrome 啟動失敗，確認已安裝所有依賴套件
