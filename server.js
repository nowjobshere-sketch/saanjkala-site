const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const OWNER_PIN = process.env.OWNER_PIN || '4091';

// Optional GitHub persistence (100% free — prevents resets on Render free tier!)
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_REPO = process.env.GITHUB_REPO || 'nowjobshere-sketch/saanjkala-site';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_CATALOG_PATH = 'data/catalog.json';

const DATA_DIR = path.join(__dirname, 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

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

  // Fetch current SHA (required by GitHub API to update an existing file)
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

// Public endpoint: loads the latest saved catalog (GitHub first if configured, else local disk)
app.get('/api/catalog', async (req, res) => {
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

// Owner-only endpoint: saves to local disk AND commits permanently to GitHub when GITHUB_TOKEN is set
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

app.listen(PORT, () => {
  console.log(`Saanjkala storefront running on port ${PORT} (GitHub persistence: ${GITHUB_TOKEN ? 'ON' : 'OFF'})`);
});