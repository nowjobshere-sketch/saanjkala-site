const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const OWNER_PIN = process.env.OWNER_PIN || '4091';
const DATA_DIR = path.join(__dirname, 'data');
const CATALOG_FILE = path.join(DATA_DIR, 'catalog.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Public endpoint: every visitor automatically fetches the latest saved prices, products & categories
app.get('/api/catalog', (req, res) => {
  try {
    if (!fs.existsSync(CATALOG_FILE)) {
      return res.json({ categories: null, products: null });
    }
    const raw = fs.readFileSync(CATALOG_FILE, 'utf8');
    res.json(JSON.parse(raw));
  } catch (err) {
    console.error('Read catalog error:', err);
    res.status(500).json({ error: 'Could not read catalog' });
  }
});

// Owner-only endpoint: saves price edits, new products (with photos), and new categories directly to disk
app.put('/api/catalog', (req, res) => {
  const pin = String(req.headers['x-owner-pin'] || '');
  if (pin !== OWNER_PIN) {
    return res.status(401).json({ error: 'Unauthorized: invalid owner PIN' });
  }

  const { categories, products, updatedAt } = req.body || {};
  if (!Array.isArray(products) || products.length === 0) {
    return res.status(400).json({ error: 'Invalid products payload' });
  }

  try {
    const tmpFile = CATALOG_FILE + '.tmp';
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({ categories, products, updatedAt: updatedAt || new Date().toISOString() }, null, 2),
      'utf8'
    );
    fs.renameSync(tmpFile, CATALOG_FILE);
    res.json({ ok: true, count: products.length });
  } catch (err) {
    console.error('Write catalog error:', err);
    res.status(500).json({ error: 'Could not save catalog' });
  }
});

app.listen(PORT, () => {
  console.log(`Saanjkala storefront running at http://localhost:${PORT}`);
});
