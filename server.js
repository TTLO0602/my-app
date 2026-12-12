const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8081;
const ROOT = __dirname;
// 存储目录可配置：Render 上挂 Persistent Disk 就改成 /var/data
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'cards.json');
// token 签名密钥走环境变量，没设就用本地默认值
const SECRET = process.env.SECRET || 'change-this-secret-0513';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

/* ================= 数据库（JSON 文件） ================= */
function loadDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (e) {
    return { cards: [] };
  }
}
function saveDB(db) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

/* ================= 工具 ================= */
function sendJson(res, code, obj, extraHeaders) {
  const h = { 'Content-Type': 'application/json; charset=utf-8' };
  Object.assign(h, extraHeaders || {});
  res.writeHead(code, h);
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// 生成卡密：XXXX-XXXX-XXXX-XXXX
function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';  // 去掉易混淆的 I O 0 1
  const part = () => Array.from({ length: 4 }, () =>
    chars[crypto.randomInt(0, chars.length)]).join('');
  return [part(), part(), part(), part()].join('-');
}

// 签发 token（HMAC 签名）
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
  return data + '.' + sig;
}

// 验证 token
function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
  if (sig !== expect) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString());
    if (payload.exp < Date.now()) return null;   // 过期
    return payload;
  } catch (e) { return null; }
}

const DAY = 86400000;

/* ================= 服务 ================= */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  // 允许跨域
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  console.log(`[${new Date().toLocaleTimeString()}] ${req.method} ${p}`);

  /* ---------- 管理端：生成卡密 ---------- */
  if (p === '/api/admin/generate' && req.method === 'POST') {
    try {
      const { days = 30, count = 1 } = await readBody(req);
      if (count < 1 || count > 100) return sendJson(res, 400, { ok: false, msg: '数量 1-100' });
      if (days < 1 || days > 3650) return sendJson(res, 400, { ok: false, msg: '天数 1-3650' });

      const db = loadDB();
      const created = [];
      for (let i = 0; i < count; i++) {
        const card = {
          code: genCode(),
          days: Number(days),
          createdAt: Date.now(),
          used: false,
          usedAt: null,
          device: null,
        };
        db.cards.push(card);
        created.push(card);
      }
      saveDB(db);
      return sendJson(res, 200, { ok: true, data: created });
    } catch (e) {
      return sendJson(res, 400, { ok: false, msg: '参数错误' });
    }
  }

  /* ---------- 管理端：卡密列表 ---------- */
  if (p === '/api/admin/cards' && req.method === 'GET') {
    const db = loadDB();
    const cards = db.cards.map(c => ({
      ...c,
      expired: c.used && c.usedAt + c.days * DAY < Date.now(),
    }));
    return sendJson(res, 200, { ok: true, data: cards, stat: {
      total: cards.length,
      used: cards.filter(c => c.used).length,
      unused: cards.filter(c => !c.used).length,
    }});
  }

  /* ---------- 管理端：删除卡密 ---------- */
  const dm = p.match(/^\/api\/admin\/cards\/([A-Z0-9-]+)$/);
  if (dm && req.method === 'DELETE') {
    const db = loadDB();
    const before = db.cards.length;
    db.cards = db.cards.filter(c => c.code !== dm[1]);
    if (db.cards.length === before) return sendJson(res, 404, { ok: false, msg: '卡密不存在' });
    saveDB(db);
    return sendJson(res, 200, { ok: true });
  }

  /* ---------- 用户端：激活卡密 ---------- */
  if (p === '/api/activate' && req.method === 'POST') {
    try {
      const { code, device = 'unknown' } = await readBody(req);
      if (!code) return sendJson(res, 400, { ok: false, msg: '请输入卡密' });

      const db = loadDB();
      const card = db.cards.find(c => c.code === code.trim().toUpperCase());

      if (!card) return sendJson(res, 404, { ok: false, msg: '卡密不存在' });
      if (card.used) return sendJson(res, 400, { ok: false, msg: '该卡密已被使用' });

      // 激活
      card.used = true;
      card.usedAt = Date.now();
      card.device = device;
      saveDB(db);

      const exp = card.usedAt + card.days * DAY;
      const token = signToken({ code: card.code, exp, device });

      return sendJson(res, 200, {
        ok: true,
        token,
        days: card.days,
        expiresAt: exp,
        msg: '激活成功',
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, msg: '格式错误' });
    }
  }

  /* ---------- 验证 token ---------- */
  if (p === '/api/verify' && req.method === 'GET') {
    const auth = req.headers['authorization'] || '';
    const token = auth.replace(/^Bearer\s+/i, '');
    const payload = verifyToken(token);
    if (!payload) return sendJson(res, 401, { ok: false, msg: '无效或已过期' });
    return sendJson(res, 200, {
      ok: true,
      code: payload.code,
      expiresAt: payload.exp,
      remainDays: Math.ceil((payload.exp - Date.now()) / DAY),
    });
  }

  /* ---------- 受保护资源：只有带有效 token 才能用 ---------- */
  if (p === '/api/premium/data' && req.method === 'GET') {
    const auth = req.headers['authorization'] || '';
    const payload = verifyToken(auth.replace(/^Bearer\s+/i, ''));
    if (!payload) return sendJson(res, 401, { ok: false, msg: '无权限' });

    return sendJson(res, 200, {
      ok: true,
      data: {
        secret: '这是付费内容',
        anything: ['附件1', '附件2', '附件3'],
        note: '你的卡密到期于 ' + new Date(payload.exp).toLocaleDateString('zh-CN'),
      }
    });
  }

  /* ---------- 实时状态（SSE） ---------- */
  if (p === '/api/stream' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    const send = () => {
      const mem = process.memoryUsage();
      res.write('data: ' + JSON.stringify({
        t: Date.now(),
        uptime: Math.floor(process.uptime()),
        rss: Math.round(mem.rss / 1048576),
        heap: Math.round(mem.heapUsed / 1048576),
        cards: loadDB().cards.length,
      }) + '\n\n');
    };
    send();
    const timer = setInterval(send, 1000);
    req.on('close', () => clearInterval(timer));
    return;
  }

  /* ---------- 静态文件 ---------- */
  let file = p === '/' ? '/index.html' : p;
  file = path.join(ROOT, 'public', file);
  if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end('403'); }

  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('=====================================');
  console.log('  卡密系统后端已启动，端口 ' + PORT);
  console.log('  数据目录: ' + DATA_DIR);
  console.log('  http://127.0.0.1:' + PORT);
  console.log('  管理页: http://127.0.0.1:' + PORT + '/admin.html');
  console.log('  用户页: http://127.0.0.1:' + PORT + '/index.html');
  console.log('=====================================');
});
