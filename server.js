const express = require('express');
const path = require('path');
const db = require('./db');
const { generateDigest } = require('./digest');

const app = express();
const PORT = process.env.PORT || 3900;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- API ---

// Get digest for a specific date (defaults to latest)
app.get('/api/digest', (req, res) => {
  try {
    let date = req.query.date;
    if (!date) {
      const latest = db.prepare('SELECT date FROM digests ORDER BY date DESC LIMIT 1').get();
      date = latest?.date;
    }
    if (!date) return res.json({ articles: [], date: null, categories: [] });

    const digest = db.prepare('SELECT * FROM digests WHERE date = ?').get(date);
    const articles = db.prepare(
      'SELECT * FROM articles WHERE digest_date = ? ORDER BY category, type DESC, pub_date DESC'
    ).all(date);

    // Get available digest dates for navigation
    const dates = db.prepare('SELECT date FROM digests ORDER BY date DESC LIMIT 30').all().map(r => r.date);

    // Get user prefs
    const prefs = db.prepare('SELECT fields FROM user_prefs WHERE id = 1').get();
    const fields = JSON.parse(prefs.fields);

    res.json({ articles, date, dates, fields, digest });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// List all available digests
app.get('/api/digests', (req, res) => {
  try {
    const digests = db.prepare('SELECT * FROM digests ORDER BY date DESC LIMIT 60').all();
    res.json({ digests });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Trigger digest generation
app.post('/api/digest/generate', async (req, res) => {
  try {
    const result = await generateDigest();
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// User preferences
app.get('/api/prefs', (req, res) => {
  const prefs = db.prepare('SELECT * FROM user_prefs WHERE id = 1').get();
  res.json({ fields: JSON.parse(prefs.fields) });
});

app.put('/api/prefs', (req, res) => {
  const { fields } = req.body;
  if (!Array.isArray(fields)) return res.status(400).json({ error: 'fields must be array' });
  db.prepare('UPDATE user_prefs SET fields = ?, updated_at = datetime(\'now\') WHERE id = 1')
    .run(JSON.stringify(fields));
  res.json({ ok: true, fields });
});

// All available categories
app.get('/api/categories', (req, res) => {
  const feedConfig = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'feeds.json'), 'utf-8'));
  res.json({ categories: Object.keys(feedConfig.categories) });
});

// Serve frontend for all non-API routes
app.get('/{*splat}', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Generate first digest on startup if none exists
(async () => {
  const latest = db.prepare('SELECT date FROM digests ORDER BY date DESC LIMIT 1').get();
  const today = new Date().toISOString().split('T')[0];
  if (!latest || latest.date !== today) {
    console.log('No digest for today, generating...');
    await generateDigest().catch(console.error);
  }
})();

// Auto-generate digest daily at 6 AM UTC
function scheduleDailyDigest() {
  const now = new Date();
  const next6am = new Date(now);
  next6am.setUTCHours(6, 0, 0, 0);
  if (now >= next6am) next6am.setUTCDate(next6am.getUTCDate() + 1);
  const msUntil = next6am - now;
  console.log(`Next digest in ${Math.round(msUntil / 60000)} minutes`);
  setTimeout(async () => {
    await generateDigest().catch(console.error);
    // Then repeat every 24h
    setInterval(() => generateDigest().catch(console.error), 24 * 60 * 60 * 1000);
  }, msUntil);
}
scheduleDailyDigest();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Mindstream v2 running on http://localhost:${PORT}`);
});
