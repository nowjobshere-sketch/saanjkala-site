const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const OWNER_PIN = process.env.OWNER_PIN || '4091';

// --- GitHub persistence for catalog (keeps product edits permanent on Render) ---
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_REPO = process.env.GITHUB_REPO || 'nowjobshere-sketch/saanjkala-site';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_CATALOG_PATH = 'data/catalog.json';

// --- Supabase PostgreSQL persistence for customer reviews (permanent lifetime storage) ---
const SUPABASE_URL = (process.env.SUPABASE_URL || '')
  .trim()
  .replace(/\/rest\/v1\/?$/i, '')
  .replace(/\/+$/, '');
const SUPABASE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_KEY ||
  ''
).trim();
const USE_SUPABASE = Boolean(SUPABASE_URL && SUPABASE_KEY);

const DATA_DIR = path.join(__dirname, 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ========================
// GitHub Catalog Helpers
// ========================
function githubHeaders() {
  return {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'saanjkala-storefront'
  };
}

async function readFromGitHub() {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_CATALOG_PATH}?ref=${encodeURIComponent(GITHUB_BRANCH)}`;
  const res = await fetch(url, { headers: githubHeaders() });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub read HTTP ${res.status}`);
  const file = await res.json();
  const decoded = Buffer.from(file.content || '', 'base64').toString('utf8');
  return {
    sha: file.sha,
    data: JSON.parse(decoded || '{}')
  };
}

async function writeToGitHub(payload) {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${GITHUB_CATALOG_PATH}`;
  let existingSha = null;

  const getRes = await fetch(`${url}?ref=${encodeURIComponent(GITHUB_BRANCH)}`, {
    headers: githubHeaders()
  });
  if (getRes.ok) {
    const existing = await getRes.json();
    existingSha = existing.sha;
  } else if (getRes.status !== 404) {
    throw new Error(`GitHub SHA lookup HTTP ${getRes.status}`);
  }

  const contentBase64 = Buffer.from(JSON.stringify(payload, null, 2), 'utf8').toString('base64');
  const body = {
    message: `Update Saanjkala catalog (${new Date().toISOString()})`,
    content: contentBase64,
    branch: GITHUB_BRANCH
  };
  if (existingSha) body.sha = existingSha;

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: { ...githubHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`GitHub write HTTP ${putRes.status}: ${errText}`);
  }
}

function readLocalCatalog() {
  if (!fs.existsSync(CATALOG_FILE)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.products) && parsed.products.length > 0) {
      return parsed;
    }
  } catch (err) {}
  return null;
}

function writeLocalCatalog(payload) {
  const tmpFile = CATALOG_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpFile, CATALOG_FILE);
}

// ========================
// Supabase Reviews Helpers
// ========================
function readLocalReviews() {
  if (!fs.existsSync(REVIEWS_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(REVIEWS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function writeLocalReviews(list) {
  const tmpFile = REVIEWS_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmpFile, REVIEWS_FILE);
}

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
  return readLocalReviews();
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
  const arr = readLocalReviews();
  arr.unshift(entry);
  writeLocalReviews(arr);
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
  const arr = readLocalReviews();
  const item = arr.find((r) => r.id === revId);
  if (!item) return null;
  item.helpful = Math.max(0, (Number(item.helpful) || 0) + delta);
  writeLocalReviews(arr);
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
  const arr = readLocalReviews().filter((r) => r.id !== revId);
  writeLocalReviews(arr);
}

// ========================
// Health Check Endpoint
// ========================
app.get('/health', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    storage: USE_SUPABASE ? 'supabase' : 'local',
    reviewsStorage: USE_SUPABASE ? 'supabase' : 'local',
    catalogStorage: GITHUB_TOKEN ? 'github' : 'local'
  });
});

// ========================
// Catalog API
// ========================
app.get('/api/catalog', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (GITHUB_TOKEN) {
      const gh = await readFromGitHub();
      if (gh && gh.data && Array.isArray(gh.data.products) && gh.data.products.length > 0) {
        writeLocalCatalog(gh.data);
        return res.json(gh.data);
      }
    }
    const local = readLocalCatalog();
    if (local) return res.json(local);
    res.json({ categories: null, products: null });
  } catch (err) {
    console.error('Read catalog error:', err.message);
    const fallback = readLocalCatalog();
    if (fallback) return res.json(fallback);
    res.json({ categories: null, products: null });
  }
});

app.put('/api/catalog', async (req, res) => {
  const pin = String(req.headers['x-owner-pin'] || '');
  if (pin !== OWNER_PIN) {
    return res.status(401).json({ error: 'Unauthorized: invalid owner PIN' });
  }

  const { categories, products, updatedAt } = req.body || {};
  if (!Array.isArray(products) || products.length === 0) {
    return res.status(400).json({ error: 'Invalid products payload' });
  }

  const payload = {
    categories,
    products,
    updatedAt: updatedAt || new Date().toISOString()
  };

  try {
    writeLocalCatalog(payload);
    if (GITHUB_TOKEN) {
      await writeToGitHub(payload);
    }
    res.json({ ok: true, count: products.length, savedToGitHub: Boolean(GITHUB_TOKEN) });
  } catch (err) {
    console.error('Write catalog error:', err.message);
    res.status(500).json({ error: 'Could not save catalog permanently: ' + err.message });
  }
});

// ========================
// Customer Reviews API
// ========================
app.get('/api/reviews', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const reviews = await getAllReviews();
    res.json({ reviews });
  } catch (err) {
    console.error('Read reviews error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/reviews', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const rev = req.body || {};
    if (!rev || !rev.productId || !rev.rating || !rev.title || !rev.body || !rev.name) {
      return res.status(400).json({ error: 'Missing required review fields' });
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
    res.status(201).json({ ok: true, review: entry });
  } catch (err) {
    console.error('Create review error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/reviews/:id/helpful', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const revId = req.params.id;
    const delta = Number((req.body || {}).delta) === -1 ? -1 : 1;
    const helpful = await updateHelpful(revId, delta);
    if (helpful === null) return res.status(404).json({ error: 'Review not found' });
    res.json({ ok: true, helpful });
  } catch (err) {
    console.error('Helpful vote error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/reviews/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await removeReview(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete review error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(
    `Saanjkala storefront running on port ${PORT} (catalog: ${GITHUB_TOKEN ? 'GitHub' : 'local'}, reviews: ${USE_SUPABASE ? 'Supabase' : 'local'})`
  );
});