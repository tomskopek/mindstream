const express = require('express');
const Parser = require('rss-parser');
const fs = require('fs');
const path = require('path');

const app = express();
const parser = new Parser({
  timeout: 10000,
  headers: { 'User-Agent': 'Mindstream/1.0 (News Aggregator)' },
});

const PORT = process.env.PORT || 3900;
const CACHE_TTL = 15 * 60 * 1000; // 15 min

// Load feed config
const feedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'feeds.json'), 'utf-8'));

// Cache
let cache = { articles: [], lastFetch: 0, byCategory: {} };

async function fetchFeed(source) {
  try {
    const feed = await parser.parseURL(source.url);
    return (feed.items || []).slice(0, 15).map(item => ({
      title: item.title || '',
      link: item.link || '',
      pubDate: item.pubDate || item.isoDate || '',
      source: source.name,
      snippet: stripHtml(item.contentSnippet || item.content || item.summary || '').slice(0, 280),
      category: source._category,
    }));
  } catch (e) {
    console.error(`Failed to fetch ${source.name}: ${e.message}`);
    return [];
  }
}

function stripHtml(str) {
  return str.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

async function fetchAll() {
  if (Date.now() - cache.lastFetch < CACHE_TTL && cache.articles.length > 0) {
    return cache;
  }

  console.log('Fetching feeds...');
  const allSources = [];
  for (const [cat, sources] of Object.entries(feedConfig.categories)) {
    for (const s of sources) {
      allSources.push({ ...s, _category: cat });
    }
  }

  // Fetch in parallel batches of 6
  const articles = [];
  for (let i = 0; i < allSources.length; i += 6) {
    const batch = allSources.slice(i, i + 6);
    const results = await Promise.allSettled(batch.map(fetchFeed));
    for (const r of results) {
      if (r.status === 'fulfilled') articles.push(...r.value);
    }
  }

  // Sort by date, deduplicate by title similarity
  articles.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));

  const seen = new Set();
  const deduped = articles.filter(a => {
    const key = a.title.toLowerCase().slice(0, 60);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Group by category
  const byCategory = {};
  for (const cat of Object.keys(feedConfig.categories)) {
    byCategory[cat] = deduped.filter(a => a.category === cat).slice(0, 25);
  }

  cache = { articles: deduped.slice(0, 100), lastFetch: Date.now(), byCategory };
  console.log(`Fetched ${deduped.length} articles`);
  return cache;
}

// API
app.get('/api/articles', async (req, res) => {
  try {
    const data = await fetchAll();
    const cat = req.query.category;
    if (cat && data.byCategory[cat]) {
      res.json({ articles: data.byCategory[cat], categories: Object.keys(feedConfig.categories) });
    } else {
      res.json({ articles: data.articles, categories: Object.keys(feedConfig.categories) });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Serve frontend
app.use(express.static(path.join(__dirname, 'public')));

// Pre-fetch on startup
fetchAll().catch(console.error);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Mindstream running on http://localhost:${PORT}`);
});
