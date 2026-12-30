# सांजकला · Saanjkala Storefront (Self-Hosted, No Firebase)

A complete self-hosted Node.js + Express storefront for **Saanjkala**. Whenever you edit prices, add products with photos, or create new categories in your hidden Owner Studio, changes save directly to `data/catalog.json` on your server and **auto-update live for every customer**.

## Run Locally (2 Commands)
```bash
npm install
npm start
```
Then open `http://localhost:3000`.

## Unlock Your Hidden Owner Studio
Customers never see any admin controls. Unlock your private Owner Studio using any of these 3 triggers and enter your PIN (`4091` by default, or set `OWNER_PIN` as an environment variable):
- Press **`Ctrl + Shift + E`** (or **`Cmd + Shift + E`** on Mac)
- Tap the **सांजकला** logo in the footer **5 times quickly**
- Visit `https://your-site-url/#admin`

## Publish Live (Zero Firebase)
1. Upload this folder to a free GitHub repository.
2. Connect that repository to **Render** (`render.com` → New Web Service → Build: `npm install`, Start: `npm start`) or **Railway** (`railway.app`), or run it on any Node.js VPS.
3. Optional: Set environment variable `OWNER_PIN` to change your studio PIN from `4091`.
