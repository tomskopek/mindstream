const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'mindstream.db'));

// WAL mode for better concurrent reads
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS articles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    link TEXT UNIQUE NOT NULL,
    pub_date TEXT,
    source TEXT,
    category TEXT,
    type TEXT DEFAULT 'news',
    snippet TEXT,
    summary TEXT,
    paper_link TEXT,
    doi TEXT,
    fetched_at TEXT DEFAULT (datetime('now')),
    digest_date TEXT
  );

  CREATE TABLE IF NOT EXISTS digests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT UNIQUE NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    article_count INTEGER DEFAULT 0,
    categories TEXT
  );

  CREATE TABLE IF NOT EXISTS user_prefs (
    id INTEGER PRIMARY KEY DEFAULT 1,
    fields TEXT DEFAULT '["Psychology","Neuroscience","Psychedelics","Psychiatry"]',
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_articles_digest ON articles(digest_date);
  CREATE INDEX IF NOT EXISTS idx_articles_category ON articles(category);
  CREATE INDEX IF NOT EXISTS idx_articles_link ON articles(link);
`);

// Initialize default user prefs if not exist
const existing = db.prepare('SELECT id FROM user_prefs WHERE id = 1').get();
if (!existing) {
  db.prepare('INSERT INTO user_prefs (id) VALUES (1)').run();
}

module.exports = db;
