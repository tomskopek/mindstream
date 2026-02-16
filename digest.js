const Parser = require('rss-parser');
const fs = require('fs');
const path = require('path');
const db = require('./db');

const parser = new Parser({
  timeout: 10000,
  headers: { 'User-Agent': 'Mindstream/2.0 (Research Digest)' },
});

const feedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'feeds.json'), 'utf-8'));

function stripHtml(str) {
  return (str || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function extractDOI(text, link) {
  // Try to find DOI in content or link
  const doiMatch = (text + ' ' + link).match(/10\.\d{4,}\/[^\s<>"]+/);
  return doiMatch ? doiMatch[0] : null;
}

function extractPaperLink(item, source) {
  // Prefer direct paper links (DOI, PubMed, bioRxiv)
  if (item.link && /doi\.org|pubmed|biorxiv|arxiv|nature\.com\/articles/.test(item.link)) {
    return item.link;
  }
  // Check for DOI in content
  const doi = extractDOI(
    (item.content || '') + (item.contentSnippet || ''),
    item.link || ''
  );
  if (doi) return `https://doi.org/${doi}`;
  return null;
}

async function fetchFeed(source) {
  try {
    const feed = await parser.parseURL(source.url);
    return (feed.items || []).slice(0, 20).map(item => {
      const snippet = stripHtml(item.contentSnippet || item.content || item.summary || '').slice(0, 500);
      const paperLink = extractPaperLink(item, source);
      const doi = extractDOI(snippet + ' ' + (item.link || ''), item.link || '');

      return {
        title: (item.title || '').trim(),
        link: item.link || '',
        pubDate: item.pubDate || item.isoDate || new Date().toISOString(),
        source: source.name,
        category: source._category,
        type: source.type || 'news',
        snippet,
        paperLink,
        doi,
      };
    });
  } catch (e) {
    console.error(`Failed: ${source.name} — ${e.message}`);
    return [];
  }
}

// Score articles: prioritize papers over news, recency, snippet quality
function scoreArticle(a) {
  let score = 0;
  // Papers/preprints get priority
  if (a.type === 'journal') score += 30;
  if (a.type === 'preprint') score += 25;
  if (a.paperLink || a.doi) score += 20;
  // Has a real snippet
  if (a.snippet && a.snippet.length > 100) score += 10;
  // Recency
  try {
    const age = (Date.now() - new Date(a.pubDate).getTime()) / 3600000;
    if (age < 24) score += 15;
    else if (age < 48) score += 10;
    else if (age < 72) score += 5;
  } catch {}
  return score;
}

async function generateDigest() {
  const today = new Date().toISOString().split('T')[0];

  // Check if digest already exists for today
  const existingDigest = db.prepare('SELECT id FROM digests WHERE date = ?').get(today);
  if (existingDigest) {
    console.log(`Digest for ${today} already exists, skipping generation`);
    return existingDigest;
  }

  console.log(`Generating digest for ${today}...`);

  // Get user prefs for active fields
  const prefs = db.prepare('SELECT fields FROM user_prefs WHERE id = 1').get();
  const activeFields = JSON.parse(prefs.fields);

  // Collect all sources for active fields
  const allSources = [];
  for (const [cat, sources] of Object.entries(feedConfig.categories)) {
    if (!activeFields.includes(cat)) continue;
    for (const s of sources) {
      allSources.push({ ...s, _category: cat });
    }
  }

  // Fetch in parallel batches of 5
  const articles = [];
  for (let i = 0; i < allSources.length; i += 5) {
    const batch = allSources.slice(i, i + 5);
    const results = await Promise.allSettled(batch.map(fetchFeed));
    for (const r of results) {
      if (r.status === 'fulfilled') articles.push(...r.value);
    }
  }

  // Score, sort, deduplicate
  const scored = articles.map(a => ({ ...a, _score: scoreArticle(a) }));
  scored.sort((a, b) => b._score - a._score);

  const seen = new Set();
  const deduped = scored.filter(a => {
    const key = a.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Take top articles per category (max 8 each, papers first)
  const digestArticles = [];
  for (const cat of activeFields) {
    const catArticles = deduped.filter(a => a.category === cat).slice(0, 8);
    digestArticles.push(...catArticles);
  }

  // Insert into DB
  const insertArticle = db.prepare(`
    INSERT OR IGNORE INTO articles (title, link, pub_date, source, category, type, snippet, paper_link, doi, digest_date)
    VALUES (@title, @link, @pubDate, @source, @category, @type, @snippet, @paperLink, @doi, @digestDate)
  `);

  const insertMany = db.transaction((articles) => {
    let count = 0;
    for (const a of articles) {
      const result = insertArticle.run({
        title: a.title,
        link: a.link,
        pubDate: a.pubDate,
        source: a.source,
        category: a.category,
        type: a.type,
        snippet: a.snippet,
        paperLink: a.paperLink || null,
        doi: a.doi || null,
        digestDate: today,
      });
      if (result.changes > 0) count++;
    }
    return count;
  });

  const inserted = insertMany(digestArticles);

  // Create digest record
  db.prepare(`
    INSERT OR REPLACE INTO digests (date, article_count, categories)
    VALUES (?, ?, ?)
  `).run(today, inserted, JSON.stringify(activeFields));

  console.log(`Digest ${today}: ${inserted} new articles from ${digestArticles.length} total`);
  return { date: today, count: inserted };
}

module.exports = { generateDigest, fetchFeed };
