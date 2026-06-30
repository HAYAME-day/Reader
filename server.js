const express = require('express');
const multer = require('multer');
const cookieParser = require('cookie-parser');
const JSZip = require('jszip');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');

// --- Config ---
const PORT = process.env.PORT || 3456;
const PASSWORD = process.env.READING_PASSWORD || 'changeme';
const AUTH_TOKEN_KEY = 'reading_auth';
const DATA_DIR = path.join(__dirname, 'data');
const BOOKS_DIR = path.join(DATA_DIR, 'books');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');

// Ensure dirs exist
fs.mkdirSync(BOOKS_DIR, { recursive: true });

// --- Library persistence ---
function loadLibrary() {
  try {
    return JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf-8'));
  } catch {
    return { books: [] };
  }
}

function saveLibrary(lib) {
  fs.writeFileSync(LIBRARY_FILE, JSON.stringify(lib, null, 2), 'utf-8');
}

// --- Chapter detection for TXT ---
const CHAPTER_PATTERNS = [
  // 第X章/回/节/卷/篇 (Chinese numbering or digits)
  /^第[一二三四五六七八九十百千万零〇\d]+[章回节卷篇]/,
  // 卷X
  /^卷[一二三四五六七八九十百千万零〇\d]+/,
  // Chinese number + punctuation: 一、 二. 三）
  /^[一二三四五六七八九十百千万]+[、．.\)）]/,
  // Digit(s) + dot/punct: "10." "10、" "10 "
  /^\d{1,4}[\.、．\s]\s*/,
  // Chapter N / CHAPTER N
  /^[Cc]hapter\s+\d+/i,
  // Prologue / Epilogue / 楔子 / 序章 / 尾声
  /^(楔子|序章|序言|引子|尾声|番外|后记|前言|Prologue|Epilogue)/,
];

function detectChapters(text) {
  const lines = text.split(/\r?\n/);
  const chapters = [];
  let currentTitle = null;
  let currentLines = [];
  let foundChapters = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    let isChapterHead = false;

    if (line.length > 0 && line.length <= 50) {
      for (const pat of CHAPTER_PATTERNS) {
        if (pat.test(line)) {
          isChapterHead = true;
          break;
        }
      }
    }

    if (isChapterHead) {
      foundChapters = true;
      // Save previous chapter
      if (currentTitle !== null || currentLines.length > 0) {
        chapters.push({
          title: currentTitle || '开篇',
          content: currentLines.join('\n').trim()
        });
      }
      currentTitle = line;
      currentLines = [];
    } else {
      currentLines.push(lines[i]);
    }
  }

  // Last chunk
  if (currentTitle !== null || currentLines.length > 0) {
    chapters.push({
      title: currentTitle || (foundChapters ? '附录' : '正文'),
      content: currentLines.join('\n').trim()
    });
  }

  // If no chapters detected, split into one big chapter
  if (chapters.length === 0) {
    chapters.push({ title: '正文', content: text.trim() });
  }

  // Filter out empty chapters
  return chapters.filter(ch => ch.content.length > 0);
}

// --- EPUB parsing ---
function stripHtml(html) {
  // Remove all tags, decode basic entities
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function xmlAttr(xml, tag, attr) {
  const re = new RegExp(`<${tag}[^>]*\\s${attr}=["']([^"']+)["']`, 'i');
  const m = xml.match(re);
  return m ? m[1] : null;
}

function xmlAllAttrs(xml, tag, attrs) {
  const re = new RegExp(`<${tag}[^>]*?(/?>)`, 'gi');
  const results = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    const el = m[0];
    const obj = {};
    for (const a of attrs) {
      const ar = new RegExp(`${a}=["']([^"']+)["']`, 'i');
      const am = el.match(ar);
      obj[a] = am ? am[1] : null;
    }
    results.push(obj);
  }
  return results;
}

async function parseEpub(buffer) {
  const zip = await JSZip.loadAsync(buffer);

  // 1. Find rootfile from container.xml
  const containerXml = await zip.file('META-INF/container.xml')?.async('string');
  if (!containerXml) throw new Error('Invalid EPUB: no container.xml');

  const rootfilePath = xmlAttr(containerXml, 'rootfile', 'full-path');
  if (!rootfilePath) throw new Error('Invalid EPUB: no rootfile');

  const rootDir = rootfilePath.includes('/') ? rootfilePath.substring(0, rootfilePath.lastIndexOf('/') + 1) : '';

  // 2. Parse content.opf
  const opfXml = await zip.file(rootfilePath)?.async('string');
  if (!opfXml) throw new Error('Invalid EPUB: no OPF file');

  // Get manifest items
  const manifestItems = xmlAllAttrs(opfXml, 'item', ['id', 'href', 'media-type']);
  const manifestMap = {};
  for (const item of manifestItems) {
    if (item.id) manifestMap[item.id] = item;
  }

  // Get spine order
  const spineRefs = xmlAllAttrs(opfXml, 'itemref', ['idref']);
  const spineIds = spineRefs.map(s => s.idref).filter(Boolean);

  // 3. Try to parse NCX TOC for chapter titles
  const tocTitles = {};
  const ncxItem = manifestItems.find(i => i['media-type'] === 'application/x-dtbncx+xml');
  if (ncxItem) {
    const ncxPath = rootDir + ncxItem.href;
    const ncxXml = await zip.file(ncxPath)?.async('string');
    if (ncxXml) {
      // Extract navPoint text and src
      const navPointRe = /<navPoint[^>]*>[\s\S]*?<text>([^<]+)<\/text>[\s\S]*?<content\s+src="([^"]+)"[\s\S]*?<\/navPoint>/gi;
      let nm;
      while ((nm = navPointRe.exec(ncxXml)) !== null) {
        const title = nm[1].trim();
        let src = nm[2].split('#')[0]; // Remove fragment
        tocTitles[src] = title;
      }
    }
  }

  // 4. Read each spine item
  const chapters = [];
  for (const id of spineIds) {
    const item = manifestMap[id];
    if (!item || !item.href) continue;
    if (!item['media-type']?.includes('html') && !item['media-type']?.includes('xml')) continue;

    const filePath = rootDir + item.href;
    const file = zip.file(filePath);
    if (!file) continue;

    const html = await file.async('string');
    const text = stripHtml(html);
    if (text.length < 10) continue; // Skip near-empty

    // Find title from TOC or generate one
    const title = tocTitles[item.href] || `第${chapters.length + 1}章`;

    chapters.push({ title, content: text });
  }

  if (chapters.length === 0) {
    throw new Error('EPUB中未找到有效章节内容');
  }

  // Try to extract book title/author from OPF metadata
  const titleMatch = opfXml.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
  const authorMatch = opfXml.match(/<dc:creator[^>]*>([^<]+)<\/dc:creator>/i);

  return {
    title: titleMatch ? titleMatch[1].trim() : null,
    author: authorMatch ? authorMatch[1].trim() : null,
    chapters
  };
}

// --- Auth token ---
function generateToken() {
  return uuidv4() + '-' + Date.now().toString(36);
}

const validTokens = new Set();

// --- Express App ---
const app = express();
app.use(express.json());
app.use(cookieParser());

// Static files (no auth needed for assets)
app.use(express.static(path.join(__dirname, 'public')));

// Auth middleware for API routes
function requireAuth(req, res, next) {
  const token = req.cookies[AUTH_TOKEN_KEY];
  if (token && validTokens.has(token)) {
    return next();
  }
  res.status(401).json({ error: '请先登录' });
}

// --- API Routes ---

// Login
app.post('/api/login', (req, res) => {
  const { password } = req.body;
  if (password === PASSWORD) {
    const token = generateToken();
    validTokens.add(token);
    res.cookie(AUTH_TOKEN_KEY, token, {
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      httpOnly: true,
      sameSite: 'lax'
    });
    res.json({ ok: true });
  } else {
    res.status(403).json({ error: '密码不对哦' });
  }
});

// Check auth status
app.get('/api/auth', (req, res) => {
  const token = req.cookies[AUTH_TOKEN_KEY];
  res.json({ authenticated: !!(token && validTokens.has(token)) });
});

// List books
app.get('/api/books', requireAuth, (req, res) => {
  const lib = loadLibrary();
  // Return metadata without full content
  const books = lib.books.map(b => ({
    id: b.id,
    title: b.title,
    author: b.author,
    format: b.format,
    chapterCount: b.chapters.length,
    chapterTitles: b.chapters.map(c => c.title),
    progress: b.progress || { chapter: 0, scroll: 0 },
    addedAt: b.addedAt
  }));
  res.json({ books });
});

// Get chapter content
app.get('/api/book/:id/chapter/:idx', requireAuth, (req, res) => {
  const lib = loadLibrary();
  const book = lib.books.find(b => b.id === req.params.id);
  if (!book) return res.status(404).json({ error: '找不到这本书' });

  const idx = parseInt(req.params.idx);
  if (idx < 0 || idx >= book.chapters.length) {
    return res.status(404).json({ error: '章节不存在' });
  }

  res.json({
    title: book.chapters[idx].title,
    content: book.chapters[idx].content,
    chapterIndex: idx,
    totalChapters: book.chapters.length
  });
});

// Save progress
app.post('/api/book/:id/progress', requireAuth, (req, res) => {
  const lib = loadLibrary();
  const book = lib.books.find(b => b.id === req.params.id);
  if (!book) return res.status(404).json({ error: '找不到这本书' });

  book.progress = {
    chapter: req.body.chapter ?? 0,
    scroll: req.body.scroll ?? 0
  };
  saveLibrary(lib);
  res.json({ ok: true });
});

// Upload
const upload = multer({
  dest: BOOKS_DIR,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.txt', '.epub'].includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('只支持 .txt 和 .epub 文件'));
    }
  }
});

app.post('/api/upload', requireAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '没有收到文件' });

    const ext = path.extname(req.file.originalname).toLowerCase();
    const rawName = path.basename(req.file.originalname, ext);
    const filePath = req.file.path;

    let bookData;

    if (ext === '.txt') {
      // Try different encodings
      let text;
      const buf = fs.readFileSync(filePath);
      // Try UTF-8 first
      text = buf.toString('utf-8');
      // Simple BOM removal
      if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

      const chapters = detectChapters(text);
      bookData = {
        title: rawName,
        author: '未知',
        format: 'txt',
        chapters
      };
    } else if (ext === '.epub') {
      const buf = fs.readFileSync(filePath);
      const parsed = await parseEpub(buf);
      bookData = {
        title: parsed.title || rawName,
        author: parsed.author || '未知',
        format: 'epub',
        chapters: parsed.chapters
      };
    }

    // Clean up temp file
    fs.unlinkSync(filePath);

    // Save to library
    const lib = loadLibrary();
    const book = {
      id: uuidv4(),
      ...bookData,
      progress: { chapter: 0, scroll: 0 },
      addedAt: new Date().toISOString()
    };
    lib.books.push(book);
    saveLibrary(lib);

    res.json({
      ok: true,
      book: {
        id: book.id,
        title: book.title,
        author: book.author,
        format: book.format,
        chapterCount: book.chapters.length,
        chapterTitles: book.chapters.map(c => c.title),
        progress: book.progress
      }
    });
  } catch (err) {
    console.error('Upload error:', err);
    // Clean up temp file on error
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch {}
    }
    res.status(500).json({ error: err.message || '上传失败' });
  }
});

// Delete book
app.delete('/api/book/:id', requireAuth, (req, res) => {
  const lib = loadLibrary();
  lib.books = lib.books.filter(b => b.id !== req.params.id);
  saveLibrary(lib);
  res.json({ ok: true });
});

// --- Start ---
app.listen(PORT, () => {
  console.log(`📖 阅读器已启动: http://localhost:${PORT}`);
  console.log(`   密码: ${PASSWORD === 'changeme' ? '⚠️  使用默认密码 changeme，请设置 READING_PASSWORD 环境变量' : '✓ 已配置'}`);
});
