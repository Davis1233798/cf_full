/**
 * 無頭瀏覽器點擊器 - 透過 Cloudflare Worker Proxy 進行擬人點擊
 * 部署於外部 VPS，連接到 Cloudflare Worker 的 VLESS/Trojan 通道
 * 
 * 特色功能:
 * - 支援無限循環執行
 * - 每輪自動切換 ProxyIP（獲取不同出口 IP）
 * - 支援多個瀏覽器實例同時執行
 * - 可設定多個 ProxyIP 輪換或隨機選擇
 * 
 * 使用方式:
 * 
 * 方式 1: 使用自動 ProxyIP（根據 CF 節點自動選擇）
 * node b.js --url="https://example.com" --worker="xxx.workers.dev" --uuid="xxx" --loop
 * 
 * 方式 2: 使用多個 ProxyIP 輪換
 * node b.js --url="https://example.com" --worker="xxx.workers.dev" --uuid="xxx" \
 *           --proxyips="proxy1.com,proxy2.com,proxy3.com" --loop
 * 
 * 方式 3: 使用 JSON 配置檔（包含多個 ProxyIP）
 * node b.js --url="https://example.com" --config="config.json" --loop
 * 
 * config.json 格式:
 * {
 *   "worker": "xxx.workers.dev",
 *   "uuid": "xxx-xxx-xxx",
 *   "proxyips": ["ip1.com", "ip2.com:443", "ip3.com"]
 * }
 */

const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

// 使用 stealth 插件來避免被偵測
puppeteer.use(StealthPlugin());

// ProxyIP 列表（用於輪換出口 IP）
let PROXYIP_LIST = [];

// 全局計數器
let globalProxyIndex = 0;
let globalRoundCount = 0;
let globalTotalClicks = 0;

// 配置參數
const CONFIG = {
    // Cloudflare Worker 主機
    workerHost: process.env.WORKER_HOST || '',
    // UUID (用於 VLESS/Trojan 認證)
    uuid: process.env.UUID || '',
    // ProxyIP 列表（逗號分隔）- 用於輪換出口 IP
    proxyIPs: process.env.PROXYIPS || '',
    // 代理配置檔路徑
    configFile: process.env.PROXY_CONFIG || '',
    // 協議類型: vless 或 trojan
    protocol: process.env.PROTOCOL || 'vless',
    // 目標網頁 URL
    targetUrl: process.env.TARGET_URL || '',
    // Discord Webhook URL
    discordWebhook: process.env.DISCORD_WEBHOOK || '',
    // 點擊持續時間（毫秒）
    clickDuration: parseInt(process.env.CLICK_DURATION) || 60000, // 預設 1 分鐘
    // 同時執行的瀏覽器實例數量
    instances: parseInt(process.env.INSTANCES) || 1,
    // 是否無限循環執行
    loopForever: process.env.LOOP === 'true' || false,
    // 循環執行次數（0 = 無限）
    maxRounds: parseInt(process.env.MAX_ROUNDS) || 0,
    // 每輪之間的休息時間（毫秒）
    roundDelay: parseInt(process.env.ROUND_DELAY) || 5000,
    // 點擊間隔範圍（毫秒）
    clickIntervalMin: parseInt(process.env.CLICK_INTERVAL_MIN) || 500,
    clickIntervalMax: parseInt(process.env.CLICK_INTERVAL_MAX) || 3000,
    // 瀏覽器視窗大小
    viewportWidth: parseInt(process.env.VIEWPORT_WIDTH) || 1920,
    viewportHeight: parseInt(process.env.VIEWPORT_HEIGHT) || 1080,
    // 本地 SOCKS5 代理起始端口
    localProxyBasePort: parseInt(process.env.LOCAL_PROXY_PORT) || 10800,
    // xray/v2ray 可執行檔路徑
    xrayPath: process.env.XRAY_PATH || '',
    // WebSocket 基礎路徑
    wsPath: process.env.WS_PATH || '/',
    // ProxyIP 輪換模式: 'sequential'(順序) 或 'random'(隨機)
    rotationMode: process.env.ROTATION_MODE || 'sequential',
    // 是否使用自動 ProxyIP（根據 CF 節點）
    autoProxyIP: process.env.AUTO_PROXYIP === 'true' || false,
};

// 解析命令列參數
function parseArgs() {
    const args = process.argv.slice(2);
    args.forEach(arg => {
        if (!arg.startsWith('--')) return;
        
        // 處理沒有值的參數（如 --loop）
        const eqIndex = arg.indexOf('=');
        if (eqIndex === -1) {
            const key = arg.substring(2);
            switch (key) {
                case 'loop':
                    CONFIG.loopForever = true;
                    break;
                case 'random':
                    CONFIG.rotationMode = 'random';
                    break;
                case 'auto':
                case 'auto-proxyip':
                    CONFIG.autoProxyIP = true;
                    break;
            }
            return;
        }
        
        const key = arg.substring(2, eqIndex);
        const value = arg.substring(eqIndex + 1);
        
        switch (key) {
            case 'url':
            case 'target':
                CONFIG.targetUrl = value;
                break;
            case 'worker':
            case 'host':
                CONFIG.workerHost = value;
                break;
            case 'uuid':
                CONFIG.uuid = value;
                break;
            case 'proxyips':
            case 'proxyip':
            case 'ips':
                CONFIG.proxyIPs = value;
                break;
            case 'config':
                CONFIG.configFile = value;
                break;
            case 'protocol':
                CONFIG.protocol = value.toLowerCase();
                break;
            case 'webhook':
            case 'discord':
                CONFIG.discordWebhook = value;
                break;
            case 'duration':
                CONFIG.clickDuration = parseInt(value) * 1000;
                break;
            case 'instances':
                CONFIG.instances = parseInt(value);
                break;
            case 'rounds':
            case 'max-rounds':
                CONFIG.maxRounds = parseInt(value);
                CONFIG.loopForever = true;
                break;
            case 'round-delay':
            case 'delay':
                CONFIG.roundDelay = parseInt(value) * 1000;
                break;
            case 'rotation':
                CONFIG.rotationMode = value.toLowerCase();
                break;
            case 'port':
                CONFIG.localProxyBasePort = parseInt(value);
                break;
            case 'xray':
                CONFIG.xrayPath = value;
                break;
            case 'path':
                CONFIG.wsPath = value;
                break;
            case 'loop':
                CONFIG.loopForever = value === 'true' || value === '1';
                break;
        }
    });
}

// 載入配置
function loadConfig() {
    PROXYIP_LIST = [];
    
    // 從 JSON 配置檔載入
    if (CONFIG.configFile) {
        try {
            const configPath = path.isAbsolute(CONFIG.configFile) 
                ? CONFIG.configFile 
                : path.join(process.cwd(), CONFIG.configFile);
            
            if (fs.existsSync(configPath)) {
                const fileContent = fs.readFileSync(configPath, 'utf-8');
                const config = JSON.parse(fileContent);
                
                // 載入 Worker 設定
                if (config.worker) CONFIG.workerHost = config.worker;
                if (config.uuid) CONFIG.uuid = config.uuid;
                if (config.protocol) CONFIG.protocol = config.protocol;
                if (config.path) CONFIG.wsPath = config.path;
                
                // 載入 ProxyIP 列表
                if (Array.isArray(config.proxyips)) {
                    PROXYIP_LIST = config.proxyips.map((ip, index) => ({
                        id: index + 1,
                        ip: ip,
                        name: `ProxyIP-${index + 1}`
                    }));
                }
                
                console.log(`[配置] 從 ${CONFIG.configFile} 載入配置`);
                if (PROXYIP_LIST.length > 0) {
                    console.log(`[配置] 載入了 ${PROXYIP_LIST.length} 個 ProxyIP`);
                }
            } else {
                console.error(`[配置] 找不到配置檔: ${configPath}`);
            }
        } catch (error) {
            console.error(`[配置] 載入配置檔失敗:`, error.message);
        }
    }
    
    // 從命令列參數載入 ProxyIP
    if (PROXYIP_LIST.length === 0 && CONFIG.proxyIPs) {
        const ips = CONFIG.proxyIPs.split(',').map(s => s.trim()).filter(s => s);
        PROXYIP_LIST = ips.map((ip, index) => ({
            id: index + 1,
            ip: ip,
            name: `ProxyIP-${index + 1}`
        }));
        console.log(`[配置] 從參數載入了 ${PROXYIP_LIST.length} 個 ProxyIP`);
    }
    
    // 如果沒有設定 ProxyIP，使用自動模式
    if (PROXYIP_LIST.length === 0) {
        CONFIG.autoProxyIP = true;
        console.log(`[配置] 未設定 ProxyIP，將使用自動模式（根據 CF 節點）`);
    }
}

// 獲取下一個 ProxyIP（輪換機制）
function getNextProxyIP() {
    if (PROXYIP_LIST.length === 0) {
        return null; // 使用自動模式
    }
    
    let proxyIP;
    if (CONFIG.rotationMode === 'random') {
        // 隨機選擇
        const randomIndex = Math.floor(Math.random() * PROXYIP_LIST.length);
        proxyIP = PROXYIP_LIST[randomIndex];
    } else {
        // 順序輪換
        proxyIP = PROXYIP_LIST[globalProxyIndex % PROXYIP_LIST.length];
        globalProxyIndex++;
    }
    
    return proxyIP;
}

// 生成帶有 ProxyIP 的 WebSocket 路徑
function generateWsPath(proxyIP) {
    let wsPath = CONFIG.wsPath || '/';
    
    // 確保路徑以 / 開頭
    if (!wsPath.startsWith('/')) {
        wsPath = '/' + wsPath;
    }
    
    // 如果有指定 ProxyIP，加入路徑參數
    if (proxyIP) {
        // 格式: /proxyip=xxx.xxx.xxx 或 /?proxyip=xxx
        if (wsPath === '/') {
            wsPath = `/proxyip=${proxyIP}`;
        } else if (wsPath.includes('?')) {
            wsPath += `&proxyip=${proxyIP}`;
        } else {
            wsPath += `?proxyip=${proxyIP}`;
        }
    }
    
    return wsPath;
}

// 發送 Discord Webhook 通知
async function sendDiscordNotification(content, isError = false) {
    if (!CONFIG.discordWebhook) {
        console.log('[Discord] Webhook URL 未設定，跳過通知');
        return;
    }

    const embed = {
        title: isError ? '❌ 點擊任務失敗' : '✅ 點擊任務完成',
        color: isError ? 0xFF0000 : 0x00FF00,
        fields: [],
        timestamp: new Date().toISOString(),
        footer: {
            text: `無頭瀏覽器點擊器 v4.0 | 第 ${globalRoundCount} 輪`
        }
    };

    if (typeof content === 'object') {
        if (content.round !== undefined) {
            embed.fields.push({ name: '🔄 執行輪次', value: `第 ${content.round} 輪`, inline: true });
        }
        if (content.proxyIP) {
            embed.fields.push({ name: '🌍 ProxyIP', value: content.proxyIP, inline: true });
        }
        if (content.targetUrl) {
            embed.fields.push({ name: '🌐 目標網址', value: content.targetUrl.substring(0, 100), inline: false });
        }
        if (content.clickCount !== undefined) {
            embed.fields.push({ name: '🖱️ 點擊次數', value: content.clickCount.toString(), inline: true });
        }
        if (content.duration !== undefined) {
            embed.fields.push({ name: '⏱️ 執行時間', value: `${(content.duration / 1000).toFixed(1)} 秒`, inline: true });
        }
        if (content.instanceId !== undefined) {
            embed.fields.push({ name: '📋 實例編號', value: `#${content.instanceId}`, inline: true });
        }
        if (content.proxyName) {
            embed.fields.push({ name: '🔌 代理名稱', value: content.proxyName, inline: true });
        }
        if (content.workerHost) {
            embed.fields.push({ name: '☁️ Worker', value: content.workerHost, inline: true });
        }
        if (content.proxyPort !== undefined) {
            embed.fields.push({ name: '🚪 本地端口', value: content.proxyPort.toString(), inline: true });
        }
        if (content.error) {
            embed.fields.push({ name: '❗ 錯誤訊息', value: `\`\`\`${content.error.substring(0, 1000)}\`\`\``, inline: false });
        }
        if (content.stack) {
            embed.fields.push({ name: '📜 堆疊追蹤', value: `\`\`\`${content.stack.substring(0, 500)}\`\`\``, inline: false });
        }
    } else {
        embed.description = String(content).substring(0, 2000);
    }

    try {
        const response = await fetch(CONFIG.discordWebhook, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: '點擊器機器人',
                avatar_url: 'https://cdn.discordapp.com/embed/avatars/0.png',
                embeds: [embed]
            })
        });

        if (!response.ok) {
            console.error('[Discord] 發送通知失敗:', response.status);
        } else {
            console.log('[Discord] 通知已發送');
        }
    } catch (error) {
        console.error('[Discord] 發送通知時發生錯誤:', error.message);
    }
}

// 隨機數生成器
function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

// 隨機延遲
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// 檢查端口是否可用
async function isPortAvailable(port) {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => {
            server.close();
            resolve(true);
        });
        server.listen(port, '127.0.0.1');
    });
}

// 找到可用端口
async function findAvailablePort(startPort) {
    let port = startPort;
    while (!(await isPortAvailable(port))) {
        port++;
        if (port > startPort + 100) {
            throw new Error('無法找到可用端口');
        }
    }
    return port;
}

// 生成 Xray 配置（帶有 ProxyIP 參數）
function generateXrayConfig(localPort, instanceId, proxyIP = null) {
    // 生成帶有 ProxyIP 的 WebSocket 路徑
    const wsPath = generateWsPath(proxyIP);
    
    const config = {
        log: { loglevel: "warning" },
        inbounds: [{
            tag: `socks-in-${instanceId}`,
            port: localPort,
            listen: "127.0.0.1",
            protocol: "socks",
            settings: { auth: "noauth", udp: true },
            sniffing: { enabled: true, destOverride: ["http", "tls"] }
        }],
        outbounds: [{
            tag: "proxy",
            protocol: CONFIG.protocol,
            settings: CONFIG.protocol === 'vless' ? {
                vnext: [{
                    address: CONFIG.workerHost,
                    port: 443,
                    users: [{ id: CONFIG.uuid, encryption: "none" }]
                }]
            } : {
                servers: [{
                    address: CONFIG.workerHost,
                    port: 443,
                    password: CONFIG.uuid
                }]
            },
            streamSettings: {
                network: "ws",
                security: "tls",
                tlsSettings: { serverName: CONFIG.workerHost, allowInsecure: false },
                wsSettings: { path: wsPath, headers: { Host: CONFIG.workerHost } }
            }
        }, { tag: "direct", protocol: "freedom" }],
        routing: {
            domainStrategy: "AsIs",
            rules: [{ type: "field", outboundTag: "proxy", network: "tcp,udp" }]
        }
    };
    return config;
}

// 測試 SOCKS5 代理是否可用
async function testProxyConnection(port, timeout = 5000) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        const timer = setTimeout(() => {
            socket.destroy();
            resolve(false);
        }, timeout);
        
        socket.connect(port, '127.0.0.1', () => {
            clearTimeout(timer);
            socket.destroy();
            resolve(true);
        });
        
        socket.on('error', () => {
            clearTimeout(timer);
            resolve(false);
        });
    });
}

// 啟動 Xray 代理進程（帶重試機制）
async function startXrayProxy(instanceId, proxyIP = null, retries = 3) {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            const localPort = await findAvailablePort(CONFIG.localProxyBasePort + instanceId - 1);
            const configPath = path.join('/tmp', `xray-config-${instanceId}-${Date.now()}.json`);
            
            const config = generateXrayConfig(localPort, instanceId, proxyIP);
            fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
            
            // 查找 xray 可執行檔
            let xrayBin = CONFIG.xrayPath;
            if (!xrayBin) {
                const possiblePaths = [
                    '/usr/local/bin/xray', '/usr/bin/xray',
                    path.join(process.cwd(), 'xray'), path.join(__dirname, 'xray'),
                ];
                for (const p of possiblePaths) {
                    if (fs.existsSync(p)) { xrayBin = p; break; }
                }
            }
            
            if (!xrayBin || !fs.existsSync(xrayBin)) {
                throw new Error('找不到 xray 可執行檔，請安裝 xray 或使用 --xray 參數指定路徑');
            }
            
            const proxyIPStr = proxyIP || '自動';
            console.log(`[實例 #${instanceId}] 啟動 Xray (嘗試 ${attempt}/${retries}): ${CONFIG.workerHost} (ProxyIP: ${proxyIPStr}) → 127.0.0.1:${localPort}`);
            
            const xrayProcess = spawn(xrayBin, ['run', '-config', configPath], {
                stdio: ['ignore', 'pipe', 'pipe'], detached: false
            });
            
            // 等待 Xray 啟動
            await new Promise((resolve, reject) => {
                let started = false;
                const timeout = setTimeout(() => { if (!started) reject(new Error('Xray 啟動超時')); }, 15000);
                
                xrayProcess.stderr.on('data', (data) => {
                    const output = data.toString();
                    if (output.includes('started') || output.includes('listening')) {
                        started = true; clearTimeout(timeout); resolve();
                    }
                    // 檢查錯誤
                    if (output.includes('error') || output.includes('failed')) {
                        console.error(`[實例 #${instanceId}] Xray 錯誤: ${output.trim()}`);
                    }
                });
                xrayProcess.on('error', (err) => { clearTimeout(timeout); reject(err); });
                xrayProcess.on('exit', (code) => {
                    if (!started) { clearTimeout(timeout); reject(new Error(`Xray 進程退出，代碼: ${code}`)); }
                });
                setTimeout(() => { if (!started) { started = true; clearTimeout(timeout); resolve(); } }, 3000);
            });
            
            // 測試代理連線
            await sleep(500); // 給 Xray 一點時間完全啟動
            const isConnected = await testProxyConnection(localPort);
            if (!isConnected) {
                xrayProcess.kill('SIGTERM');
                throw new Error('代理連線測試失敗');
            }
            
            console.log(`[實例 #${instanceId}] Xray 代理已就緒: 127.0.0.1:${localPort}`);
            return { process: xrayProcess, port: localPort, configPath, proxyIP };
            
        } catch (error) {
            console.error(`[實例 #${instanceId}] Xray 啟動失敗 (嘗試 ${attempt}/${retries}): ${error.message}`);
            if (attempt < retries) {
                console.log(`[實例 #${instanceId}] ${2 * attempt} 秒後重試...`);
                await sleep(2000 * attempt);
            } else {
                throw error;
            }
        }
    }
}

// 取得隨機可點擊元素
async function getRandomClickableElement(page) {
    try {
        const clickableSelectors = [
            'a[href]',
            'button:not([disabled])',
            'input[type="button"]:not([disabled])',
            'input[type="submit"]:not([disabled])',
            '[onclick]',
            '[role="button"]',
            '[tabindex]:not([tabindex="-1"])',
            'div[class*="btn"]',
            'div[class*="button"]',
            'span[class*="btn"]',
            'span[class*="button"]',
        ];

        const elements = await page.evaluate((selectors) => {
            const allElements = [];
            
            selectors.forEach(selector => {
                try {
                    const els = document.querySelectorAll(selector);
                    els.forEach(el => {
                        const rect = el.getBoundingClientRect();
                        const style = window.getComputedStyle(el);
                        
                        if (
                            rect.width > 0 &&
                            rect.height > 0 &&
                            rect.top >= 0 &&
                            rect.left >= 0 &&
                            rect.bottom <= window.innerHeight &&
                            rect.right <= window.innerWidth &&
                            style.visibility !== 'hidden' &&
                            style.display !== 'none' &&
                            style.opacity !== '0' &&
                            parseFloat(style.opacity) > 0.1
                        ) {
                            const href = el.getAttribute('href');
                            // 排除外部連結和新視窗
                            if (href) {
                                if (href.startsWith('http') && !href.includes(window.location.hostname)) return;
                                if (href.startsWith('javascript:void')) return;
                                if (href === '#') return;
                            }
                            const target = el.getAttribute('target');
                            if (target === '_blank') return;

                            allElements.push({
                                x: rect.x + rect.width / 2,
                                y: rect.y + rect.height / 2,
                                width: rect.width,
                                height: rect.height,
                                tag: el.tagName.toLowerCase(),
                                text: (el.textContent || '').substring(0, 50).trim()
                            });
                        }
                    });
                } catch (e) {}
            });
            
            return allElements;
        }, clickableSelectors);

        if (elements.length === 0) return null;
        return elements[randomInt(0, elements.length - 1)];
    } catch (error) {
        return null;
    }
}

// 模擬人類滑鼠移動（貝茲曲線）
async function humanMouseMove(page, startX, startY, endX, endY) {
    const steps = randomInt(10, 25);
    const controlX = (startX + endX) / 2 + randomInt(-50, 50);
    const controlY = (startY + endY) / 2 + randomInt(-50, 50);
    
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = Math.pow(1 - t, 2) * startX + 2 * (1 - t) * t * controlX + Math.pow(t, 2) * endX;
        const y = Math.pow(1 - t, 2) * startY + 2 * (1 - t) * t * controlY + Math.pow(t, 2) * endY;
        
        await page.mouse.move(x, y);
        await sleep(randomInt(5, 20));
    }
}

// 執行隨機頁面捲動
async function randomScroll(page) {
    const scrollAmount = randomInt(-300, 300);
    await page.evaluate((amount) => {
        window.scrollBy({ top: amount, behavior: 'smooth' });
    }, scrollAmount);
    await sleep(randomInt(100, 300));
}

// 單一瀏覽器實例的點擊任務
async function runClickerInstance(instanceId, proxyIPConfig = null) {
    let browser = null;
    let xrayProxy = null;
    let clickCount = 0;
    const startTime = Date.now();
    
    // 取得 ProxyIP
    const proxyIP = proxyIPConfig ? proxyIPConfig.ip : null;
    const proxyIPName = proxyIPConfig ? proxyIPConfig.name : '自動';
    
    console.log(`[實例 #${instanceId}] 開始執行... (ProxyIP: ${proxyIPName})`);

    try {
        // 啟動 Xray 代理
        let proxyPort = null;
        if (CONFIG.workerHost && CONFIG.uuid) {
            xrayProxy = await startXrayProxy(instanceId, proxyIP);
            proxyPort = xrayProxy.port;
        }

        // 啟動瀏覽器
        const launchOptions = {
            headless: 'new',
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--disable-gpu',
                `--window-size=${CONFIG.viewportWidth},${CONFIG.viewportHeight}`,
                '--disable-web-security',
                '--disable-features=IsolateOrigins,site-per-process',
                '--disable-popup-blocking',
                '--disable-notifications',
                '--disable-extensions',
            ],
            ignoreHTTPSErrors: true,
        };

        // 使用本地 SOCKS5 代理
        if (proxyPort) {
            launchOptions.args.push(`--proxy-server=socks5://127.0.0.1:${proxyPort}`);
            console.log(`[實例 #${instanceId}] 使用 SOCKS5 代理: 127.0.0.1:${proxyPort}`);
        }

        browser = await puppeteer.launch(launchOptions);
        const page = await browser.newPage();

        await page.setViewport({
            width: CONFIG.viewportWidth,
            height: CONFIG.viewportHeight,
        });

        // 設定隨機 User-Agent
        const userAgents = [
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
        ];
        await page.setUserAgent(userAgents[randomInt(0, userAgents.length - 1)]);

        // 設定額外的 headers 模擬真實瀏覽器
        await page.setExtraHTTPHeaders({
            'Accept-Language': 'zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7',
            'Accept-Encoding': 'gzip, deflate, br',
        });

        // 監聽並關閉新開啟的頁面（彈出視窗）
        const mainPage = page;
        browser.on('targetcreated', async (target) => {
            if (target.type() === 'page') {
                try {
                    const newPage = await target.page();
                    if (newPage && newPage !== mainPage) {
                        console.log(`[實例 #${instanceId}] 關閉彈出視窗`);
                        await newPage.close().catch(() => {});
                    }
                } catch (e) {}
            }
        });

        // 攔截對話框
        page.on('dialog', async dialog => {
            console.log(`[實例 #${instanceId}] 關閉對話框: ${dialog.type()}`);
            await dialog.dismiss().catch(() => {});
        });

        // 導航到目標頁面
        console.log(`[實例 #${instanceId}] 正在載入: ${CONFIG.targetUrl}`);
        await page.goto(CONFIG.targetUrl, {
            waitUntil: 'networkidle2',
            timeout: 60000,
        });

        console.log(`[實例 #${instanceId}] 頁面載入完成，開始點擊任務`);

        // 初始滑鼠位置
        let currentMouseX = randomInt(100, CONFIG.viewportWidth - 100);
        let currentMouseY = randomInt(100, CONFIG.viewportHeight - 100);
        await page.mouse.move(currentMouseX, currentMouseY);

        // 執行點擊任務直到時間結束
        const endTime = startTime + CONFIG.clickDuration;

        while (Date.now() < endTime) {
            try {
                // 檢查頁面是否還在
                if (page.isClosed()) {
                    console.log(`[實例 #${instanceId}] 頁面已關閉，結束任務`);
                    break;
                }

                const actionType = randomInt(1, 10);

                if (actionType <= 6) {
                    // 60% 機率：點擊可點擊元素
                    const element = await getRandomClickableElement(page);
                    
                    if (element) {
                        await humanMouseMove(page, currentMouseX, currentMouseY, element.x, element.y);
                        currentMouseX = element.x;
                        currentMouseY = element.y;

                        await page.mouse.click(element.x, element.y);
                        clickCount++;
                        console.log(`[實例 #${instanceId}] 點擊 #${clickCount}: ${element.tag} "${element.text.substring(0, 20)}"`);

                        await sleep(randomInt(500, 1500));
                        
                        // 等待頁面穩定
                        try {
                            await page.waitForNavigation({ timeout: 2000, waitUntil: 'domcontentloaded' }).catch(() => {});
                        } catch (e) {}
                    }
                } else if (actionType <= 8) {
                    // 20% 機率：隨機捲動
                    await randomScroll(page);
                } else {
                    // 20% 機率：隨機移動滑鼠
                    const newX = randomInt(50, CONFIG.viewportWidth - 50);
                    const newY = randomInt(50, CONFIG.viewportHeight - 50);
                    await humanMouseMove(page, currentMouseX, currentMouseY, newX, newY);
                    currentMouseX = newX;
                    currentMouseY = newY;
                }

                await sleep(randomInt(CONFIG.clickIntervalMin, CONFIG.clickIntervalMax));

            } catch (actionError) {
                console.warn(`[實例 #${instanceId}] 動作執行警告:`, actionError.message);
                await sleep(1000);
            }
        }

        const duration = Date.now() - startTime;
        console.log(`[實例 #${instanceId}] 任務完成! 點擊: ${clickCount}, 時間: ${(duration / 1000).toFixed(1)}秒, ProxyIP: ${proxyIPName}`);

        await sendDiscordNotification({
            instanceId,
            round: globalRoundCount,
            targetUrl: CONFIG.targetUrl,
            clickCount,
            duration,
            proxyPort,
            proxyIP: proxyIP || '自動',
            workerHost: CONFIG.workerHost,
        }, false);

        globalTotalClicks += clickCount;
        return { success: true, instanceId, clickCount, duration, proxyIP: proxyIP || '自動' };

    } catch (error) {
        const duration = Date.now() - startTime;
        console.error(`[實例 #${instanceId}] 執行失敗:`, error.message);

        await sendDiscordNotification({
            instanceId,
            round: globalRoundCount,
            targetUrl: CONFIG.targetUrl,
            clickCount,
            duration,
            proxyIP: proxyIP || '自動',
            workerHost: CONFIG.workerHost,
            error: error.message,
            stack: error.stack,
        }, true);

        globalTotalClicks += clickCount;
        return { success: false, instanceId, clickCount, duration, error: error.message, proxyIP: proxyIP || '自動' };

    } finally {
        // 清理資源
        if (browser) {
            await browser.close().catch(() => {});
        }
        if (xrayProxy) {
            try {
                xrayProxy.process.kill('SIGTERM');
                if (fs.existsSync(xrayProxy.configPath)) {
                    fs.unlinkSync(xrayProxy.configPath);
                }
            } catch (e) {}
        }
    }
}

// 執行單一輪次（所有實例）
async function runSingleRound(roundNumber) {
    globalRoundCount = roundNumber;
    console.log(`\n${'='.repeat(50)}`);
    console.log(`🔄 開始第 ${roundNumber} 輪`);
    console.log(`${'='.repeat(50)}`);
    
    const promises = [];
    for (let i = 1; i <= CONFIG.instances; i++) {
        await sleep(randomInt(300, 1000));
        
        // 每個實例獲取下一個 ProxyIP（自動輪換）
        const proxyIPConfig = getNextProxyIP();
        
        if (proxyIPConfig) {
            console.log(`[實例 #${i}] 分配 ProxyIP: ${proxyIPConfig.ip}`);
        } else {
            console.log(`[實例 #${i}] 使用自動 ProxyIP（根據 CF 節點）`);
        }
        
        promises.push(runClickerInstance(i, proxyIPConfig));
    }

    const results = await Promise.all(promises);

    // 統計本輪結果
    const successCount = results.filter(r => r.success).length;
    const roundClicks = results.reduce((sum, r) => sum + r.clickCount, 0);
    
    // 顯示本輪使用的 ProxyIP
    const usedProxyIPs = [...new Set(results.map(r => r.proxyIP))];
    console.log(`\n[第 ${roundNumber} 輪結束] 成功: ${successCount}/${CONFIG.instances}, 點擊: ${roundClicks}`);
    console.log(`[使用的 ProxyIP] ${usedProxyIPs.join(', ')}`);
    
    return { successCount, totalInstances: CONFIG.instances, clicks: roundClicks, results };
}

// 主程式入口
async function main() {
    parseArgs();
    loadConfig();

    // 驗證必要參數
    if (!CONFIG.targetUrl) {
        console.error('錯誤: 請提供目標網址 (--url="https://example.com")');
        console.error('\n使用方式:');
        console.error('\n  方式 1: 使用自動 ProxyIP（單一 Worker）');
        console.error('  node b.js --url="https://example.com" --worker="xxx.workers.dev" --uuid="xxx" --loop');
        console.error('\n  方式 2: 使用多個 ProxyIP 輪換（獲取不同出口 IP）');
        console.error('  node b.js --url="https://example.com" --worker="xxx.workers.dev" --uuid="xxx" \\');
        console.error('            --proxyips="ip1.com,ip2.com,ip3.com" --loop');
        console.error('\n  方式 3: 使用 JSON 配置檔');
        console.error('  node b.js --url="https://example.com" --config="config.json" --loop');
        console.error('\n參數說明:');
        console.error('  --url, --target       目標網址 (必填)');
        console.error('  --worker, --host      Cloudflare Worker 主機');
        console.error('  --uuid                VLESS/Trojan UUID');
        console.error('  --proxyips            多個 ProxyIP（逗號分隔，用於輪換出口 IP）');
        console.error('  --config              JSON 配置檔路徑');
        console.error('  --loop                啟用無限循環模式');
        console.error('  --rounds=N            指定循環次數（預設: 無限）');
        console.error('  --delay=N             每輪間隔秒數（預設: 5）');
        console.error('  --rotation=MODE       輪換模式: sequential(順序) 或 random(隨機)');
        console.error('  --instances=N         同時執行的瀏覽器實例數（預設: 1）');
        console.error('  --duration=N          每輪點擊持續時間（秒，預設: 60）');
        console.error('  --webhook, --discord  Discord Webhook URL');
        console.error('  --xray                xray 可執行檔路徑');
        process.exit(1);
    }
    
    // 檢查 Worker 設定
    if (!CONFIG.workerHost || !CONFIG.uuid) {
        console.error('錯誤: 請提供 Worker 主機和 UUID');
        console.error('  --worker="xxx.workers.dev" --uuid="your-uuid"');
        process.exit(1);
    }

    const isLoopMode = CONFIG.loopForever || CONFIG.maxRounds > 0;

    console.log('==========================================');
    console.log('無頭瀏覽器點擊器 v4.0 - ProxyIP 輪換');
    console.log('==========================================');
    console.log(`目標網址: ${CONFIG.targetUrl}`);
    console.log(`Worker: ${CONFIG.workerHost}`);
    console.log(`UUID: ${CONFIG.uuid.substring(0, 8)}...`);
    console.log(`ProxyIP 數量: ${PROXYIP_LIST.length || '自動模式'}`);
    if (PROXYIP_LIST.length > 0) {
        console.log('ProxyIP 列表:');
        PROXYIP_LIST.forEach(p => {
            console.log(`  - ${p.ip}`);
        });
    }
    console.log(`執行模式: ${isLoopMode ? (CONFIG.maxRounds > 0 ? `循環 ${CONFIG.maxRounds} 輪` : '無限循環') : '單次執行'}`);
    console.log(`ProxyIP 輪換: ${CONFIG.rotationMode === 'random' ? '隨機' : '順序'}`);
    console.log(`瀏覽器實例數: ${CONFIG.instances}`);
    console.log(`每輪持續時間: ${CONFIG.clickDuration / 1000} 秒`);
    console.log(`每輪間隔: ${CONFIG.roundDelay / 1000} 秒`);
    console.log(`Discord Webhook: ${CONFIG.discordWebhook ? '已設定' : '未設定'}`);
    console.log('==========================================\n');

    // 處理中斷信號
    let isShuttingDown = false;
    const handleShutdown = async () => {
        if (isShuttingDown) return;
        isShuttingDown = true;
        console.log('\n\n⚠️ 收到中斷信號，正在優雅關閉...');
        console.log(`總執行輪數: ${globalRoundCount}`);
        console.log(`總點擊次數: ${globalTotalClicks}`);
        
        if (CONFIG.discordWebhook) {
            await sendShutdownNotification();
        }
        
        process.exit(0);
    };
    
    process.on('SIGINT', handleShutdown);
    process.on('SIGTERM', handleShutdown);

    // 執行邏輯
    if (isLoopMode) {
        // 循環模式
        let roundNumber = 0;
        let totalSuccess = 0;
        let totalFailed = 0;
        
        while (!isShuttingDown) {
            roundNumber++;
            
            // 檢查是否達到最大輪數
            if (CONFIG.maxRounds > 0 && roundNumber > CONFIG.maxRounds) {
                console.log(`\n已達到最大輪數 (${CONFIG.maxRounds})，停止執行`);
                break;
            }
            
            const roundResult = await runSingleRound(roundNumber);
            totalSuccess += roundResult.successCount;
            totalFailed += (roundResult.totalInstances - roundResult.successCount);
            
            // 每 10 輪發送一次統計
            if (roundNumber % 10 === 0 && CONFIG.discordWebhook) {
                await sendPeriodicStats(roundNumber, totalSuccess, totalFailed);
            }
            
            // 輪次間隔
            if (!isShuttingDown && (CONFIG.maxRounds === 0 || roundNumber < CONFIG.maxRounds)) {
                console.log(`\n⏳ 休息 ${CONFIG.roundDelay / 1000} 秒後開始下一輪...`);
                await sleep(CONFIG.roundDelay);
            }
        }
        
        // 最終統計
        console.log('\n' + '='.repeat(50));
        console.log('🏁 所有循環執行完成');
        console.log('='.repeat(50));
        console.log(`總執行輪數: ${roundNumber}`);
        console.log(`總成功次數: ${totalSuccess}`);
        console.log(`總失敗次數: ${totalFailed}`);
        console.log(`總點擊次數: ${globalTotalClicks}`);
        
    } else {
        // 單次執行模式
        await runSingleRound(1);
    }

    // 發送最終總結
    if (CONFIG.discordWebhook) {
        await sendFinalSummary();
    }
}

// 發送定期統計到 Discord
async function sendPeriodicStats(roundNumber, totalSuccess, totalFailed) {
    const embed = {
        title: '📊 定期統計報告',
        color: 0x3498DB,
        fields: [
            { name: '🔄 已完成輪數', value: roundNumber.toString(), inline: true },
            { name: '✅ 總成功', value: totalSuccess.toString(), inline: true },
            { name: '❌ 總失敗', value: totalFailed.toString(), inline: true },
            { name: '🖱️ 總點擊次數', value: globalTotalClicks.toString(), inline: true },
            { name: '🔌 代理數量', value: PROXY_LIST.length.toString(), inline: true },
            { name: '⏰ 運行時間', value: formatUptime(roundNumber * (CONFIG.clickDuration + CONFIG.roundDelay)), inline: true },
        ],
        timestamp: new Date().toISOString(),
    };

    await fetch(CONFIG.discordWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '點擊器機器人', embeds: [embed] })
    }).catch(() => {});
}

// 發送關閉通知
async function sendShutdownNotification() {
    const embed = {
        title: '⚠️ 程式已停止',
        color: 0xE74C3C,
        fields: [
            { name: '🔄 已完成輪數', value: globalRoundCount.toString(), inline: true },
            { name: '🖱️ 總點擊次數', value: globalTotalClicks.toString(), inline: true },
        ],
        timestamp: new Date().toISOString(),
    };

    await fetch(CONFIG.discordWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '點擊器機器人', embeds: [embed] })
    }).catch(() => {});
}

// 發送最終總結
async function sendFinalSummary() {
    const embed = {
        title: '🏁 任務完成總結',
        color: 0x2ECC71,
        fields: [
            { name: '🌐 目標網址', value: CONFIG.targetUrl.substring(0, 100), inline: false },
            { name: '🔄 執行輪數', value: globalRoundCount.toString(), inline: true },
            { name: '🖱️ 總點擊次數', value: globalTotalClicks.toString(), inline: true },
            { name: '🔌 使用代理數', value: PROXY_LIST.length.toString(), inline: true },
        ],
        timestamp: new Date().toISOString(),
    };

    await fetch(CONFIG.discordWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: '點擊器機器人', embeds: [embed] })
    }).catch(() => {});
}

// 格式化運行時間
function formatUptime(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    
    if (hours > 0) {
        return `${hours}h ${minutes % 60}m`;
    } else if (minutes > 0) {
        return `${minutes}m ${seconds % 60}s`;
    }
    return `${seconds}s`;
}

// 執行主程式
main().catch(console.error);
