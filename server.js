const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const OWNER_PIN = process.env.OWNER_PIN || '4091';
const DATA_DIR = process.env.DATA_DIR || __dirname;
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB for catalog & customer review photos

const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function findStaticFile(urlPath) {
  const cleanPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const candidates = [
    path.resolve(__dirname, cleanPath),
    path.resolve(__dirname, 'public', cleanPath)
  ];
  for (const filePath of candidates) {
    const insideRoot =
      filePath.startsWith(path.resolve(__dirname) + path.sep) ||
      filePath === path.resolve(__dirname, 'index.html');
    if (insideRoot && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return filePath;
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsed.pathname;
  const method = req.method;

  // --- Health check ---
  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { ok: true });
  }

  // --- Catalog API (existing Saanjkala Studio Editor sync) ---
  if (pathname === '/api/catalog') {
    if (method === 'GET') {
      const catalog = readJsonFile(CATALOG_FILE, {});
      return sendJson(res, 200, catalog);
    }
    if (method === 'PUT') {
      const pin = req.headers['x-owner-pin'];
      if (pin !== OWNER_PIN) {
        return sendJson(res, 401, { error: 'Invalid owner PIN' });
      }
      try {
        const body = await readBody(req);
        writeJsonFile(CATALOG_FILE, {
          categories: Array.isArray(body.categories) ? body.categories : [],
          products: Array.isArray(body.products) ? body.products : [],
          updatedAt: body.updatedAt || new Date().toISOString()
        });
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        return sendJson(res, status, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // --- Customer Reviews API (shared live across all visitors) ---
  if (pathname === '/api/reviews') {
    if (method === 'GET') {
      const reviews = readJsonFile(REVIEWS_FILE, []);
      return sendJson(res, 200, { reviews: Array.isArray(reviews) ? reviews : [] });
    }
    if (method === 'POST') {
      try {
        const rev = await readBody(req);
        if (!rev || !rev.productId || !rev.rating || !rev.title || !rev.body || !rev.name) {
          return sendJson(res, 400, { error: 'Missing required review fields' });
        }
        const reviews = readJsonFile(REVIEWS_FILE, []);
        const list = Array.isArray(reviews) ? reviews : [];
        const entry = {
          id: String(rev.id || `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
          productId: String(rev.productId),
          productName: String(rev.productName || ''),
          rating: Math.min(5, Math.max(1, Number(rev.rating) || 5)),
          title: String(rev.title).trim().slice(0, 90),
          body: String(rev.body).trim().slice(0, 600),
          name: String(rev.name).trim().slice(0, 60),
          photos: Array.isArray(rev.photos) ? rev.photos.filter((p) => typeof p === 'string').slice(0, 4) : [],
          helpful: 0,
          createdAt: Number(rev.createdAt) || Date.now()
        };
        list.unshift(entry);
        writeJsonFile(REVIEWS_FILE, list);
        return sendJson(res, 201, { ok: true, review: entry });
      } catch (err) {
        const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
        return sendJson(res, status, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // --- Review Helpful Vote: POST /api/reviews/:id/helpful ---
  const helpfulMatch = pathname.match(/^\/api\/reviews\/([^/]+)\/helpful$/);
  if (helpfulMatch && method === 'POST') {
    const revId = decodeURIComponent(helpfulMatch[1]);
    try {
      const body = await readBody(req);
      const delta = Number(body.delta) === -1 ? -1 : 1;
      const reviews = readJsonFile(REVIEWS_FILE, []);
      const list = Array.isArray(reviews) ? reviews : [];
      const item = list.find((r) => r.id === revId);
      if (!item) return sendJson(res, 404, { error: 'Review not found' });
      item.helpful = Math.max(0, (Number(item.helpful) || 0) + delta);
      writeJsonFile(REVIEWS_FILE, list);
      return sendJson(res, 200, { ok: true, helpful: item.helpful });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // --- Delete Review: DELETE /api/reviews/:id ---
  const deleteMatch = pathname.match(/^\/api\/reviews\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    const revId = decodeURIComponent(deleteMatch[1]);
    const reviews = readJsonFile(REVIEWS_FILE, []);
    const list = (Array.isArray(reviews) ? reviews : []).filter((r) => r.id !== revId);
    writeJsonFile(REVIEWS_FILE, list);
    return sendJson(res, 200, { ok: true });
  }

  // --- Serve Static Files (index.html, images, etc.) ---
  if (method === 'GET' || method === 'HEAD') {
    const filePath = findStaticFile(pathname);
    if (filePath) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      if (method === 'HEAD') return res.end();
      return fs.createReadStream(filePath).pipe(res);
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`Saanjkala server running on port ${PORT}`);
});
