const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const OWNER_PIN = process.env.OWNER_PIN || '4091';
const DATA_DIR = process.env.DATA_DIR || __dirname;
const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB for catalog & customer review photos

// Permanent cloud storage (Supabase PostgreSQL via built-in fetch — zero npm packages needed)
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '';
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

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

// --- Supabase REST helpers for permanent lifetime reviews ---
async function sbRequest(restPath, options = {}) {
  const authHeaders = { apikey: SUPABASE_KEY };
  // Send Bearer header only for legacy JWT keys (eyJ...); new sb_secret_ keys authenticate via apikey
  if (SUPABASE_KEY.startsWith('eyJ')) {
    authHeaders.Authorization = `Bearer ${SUPABASE_KEY}`;
  }
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${restPath}`, {
    ...options,
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Supabase HTTP ${res.status}: ${errText}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function mapRowToReview(row) {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name || '',
    rating: Number(row.rating) || 5,
    title: row.title || '',
    body: row.body || '',
    name: row.name || '',
    photos: Array.isArray(row.photos) ? row.photos : [],
    helpful: Number(row.helpful) || 0,
    createdAt: Number(row.created_at) || Date.now()
  };
}

async function getAllReviews() {
  if (USE_SUPABASE) {
    const rows = await sbRequest('reviews?select=*&order=created_at.desc');
    return Array.isArray(rows) ? rows.map(mapRowToReview) : [];
  }
  const local = readJsonFile(REVIEWS_FILE, []);
  return Array.isArray(local) ? local : [];
}

async function createReview(entry) {
  if (USE_SUPABASE) {
    await sbRequest('reviews', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({
        id: entry.id,
        product_id: entry.productId,
        product_name: entry.productName,
        rating: entry.rating,
        title: entry.title,
        body: entry.body,
        name: entry.name,
        photos: entry.photos,
        helpful: entry.helpful,
        created_at: entry.createdAt
      })
    });
    return entry;
  }
  const list = readJsonFile(REVIEWS_FILE, []);
  const arr = Array.isArray(list) ? list : [];
  arr.unshift(entry);
  writeJsonFile(REVIEWS_FILE, arr);
  return entry;
}

async function updateHelpful(revId, delta) {
  if (USE_SUPABASE) {
    const rows = await sbRequest(`reviews?id=eq.${encodeURIComponent(revId)}&select=helpful`);
    if (!Array.isArray(rows) || !rows.length) return null;
    const nextHelpful = Math.max(0, (Number(rows[0].helpful) || 0) + delta);
    await sbRequest(`reviews?id=eq.${encodeURIComponent(revId)}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify({ helpful: nextHelpful })
    });
    return nextHelpful;
  }
  const list = readJsonFile(REVIEWS_FILE, []);
  const arr = Array.isArray(list) ? list : [];
  const item = arr.find((r) => r.id === revId);
  if (!item) return null;
  item.helpful = Math.max(0, (Number(item.helpful) || 0) + delta);
  writeJsonFile(REVIEWS_FILE, arr);
  return item.helpful;
}

async function removeReview(revId) {
  if (USE_SUPABASE) {
    await sbRequest(`reviews?id=eq.${encodeURIComponent(revId)}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=minimal' }
    });
    return;
  }
  const list = readJsonFile(REVIEWS_FILE, []);
  const arr = (Array.isArray(list) ? list : []).filter((r) => r.id !== revId);
  writeJsonFile(REVIEWS_FILE, arr);
}

function findStaticFile(urlPath) {
  const cleanPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  // Check public/ first so public/index.html is always preferred
  const candidates = [
    path.resolve(__dirname, 'public', cleanPath),
    path.resolve(__dirname, cleanPath)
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
    return sendJson(res, 200, { ok: true, storage: USE_SUPABASE ? 'supabase' : 'local' });
  }

  // --- Catalog API ---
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

  // --- Customer Reviews API (permanent via Supabase, local fallback if unset) ---
  if (pathname === '/api/reviews') {
    if (method === 'GET') {
      try {
        const reviews = await getAllReviews();
        return sendJson(res, 200, { reviews });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }
    if (method === 'POST') {
      try {
        const rev = await readBody(req);
        if (!rev || !rev.productId || !rev.rating || !rev.title || !rev.body || !rev.name) {
          return sendJson(res, 400, { error: 'Missing required review fields' });
        }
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
        await createReview(entry);
        return sendJson(res, 201, { ok: true, review: entry });
      } catch (err) {
        const status = err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
        return sendJson(res, status, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // --- Review Helpful Vote ---
  const helpfulMatch = pathname.match(/^\/api\/reviews\/([^/]+)\/helpful$/);
  if (helpfulMatch && method === 'POST') {
    const revId = decodeURIComponent(helpfulMatch[1]);
    try {
      const body = await readBody(req);
      const delta = Number(body.delta) === -1 ? -1 : 1;
      const helpful = await updateHelpful(revId, delta);
      if (helpful === null) return sendJson(res, 404, { error: 'Review not found' });
      return sendJson(res, 200, { ok: true, helpful });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // --- Delete Review ---
  const deleteMatch = pathname.match(/^\/api\/reviews\/([^/]+)$/);
  if (deleteMatch && method === 'DELETE') {
    const revId = decodeURIComponent(deleteMatch[1]);
    try {
      await removeReview(revId);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // --- Serve Static Files ---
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
  console.log(`Saanjkala server running on port ${PORT} (reviews storage: ${USE_SUPABASE ? 'Supabase' : 'local file'})`);
});