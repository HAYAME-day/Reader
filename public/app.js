// --- State ---
const state = {
  theme: localStorage.getItem('reading-theme') || 'day',
  fontSize: parseInt(localStorage.getItem('reading-fontsize')) || 20,
  books: [],
  currentBook: null,
  currentChapter: 0,
  chapterContent: null,
  showToc: false,
  showFontPanel: false,
};

const THEMES = ['day', 'sepia', 'night'];
const THEME_ICONS = {
  day: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>`,
  night: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  sepia: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
};
const FONT_SIZES = [16, 18, 20, 22, 24];

// --- DOM helpers ---
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// --- API ---
async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...opts.headers },
    ...opts,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '请求失败');
  return data;
}

// --- Theme ---
function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  localStorage.setItem('reading-theme', state.theme);
  // Update all theme buttons
  $$('#theme-btn-shelf, #theme-btn-reader').forEach(btn => {
    btn.innerHTML = THEME_ICONS[state.theme];
  });
}

function cycleTheme() {
  const idx = THEMES.indexOf(state.theme);
  state.theme = THEMES[(idx + 1) % THEMES.length];
  applyTheme();
}

// --- Views ---
function showView(name) {
  ['login-view', 'shelf-view', 'reader-view'].forEach(id => {
    $(`#${id}`).style.display = 'none';
  });
  $(`#${name}-view`).style.display = '';
}

// --- Login ---
async function checkAuth() {
  try {
    const data = await api('/api/auth');
    if (data.authenticated) {
      await loadBooks();
      showView('shelf');
    } else {
      showView('login');
    }
  } catch {
    showView('login');
  }
}

async function doLogin() {
  const input = $('#password-input');
  const error = $('#login-error');
  const pwd = input.value.trim();
  if (!pwd) return;

  try {
    error.textContent = '';
    await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ password: pwd }),
    });
    await loadBooks();
    showView('shelf');
  } catch (e) {
    error.textContent = e.message;
    input.value = '';
    input.focus();
  }
}

// --- Shelf ---
async function loadBooks() {
  const data = await api('/api/books');
  state.books = data.books;
  renderShelf();
}

function renderShelf() {
  const list = $('#book-list');
  const count = $('#book-count');
  count.textContent = `${state.books.length} 本在读`;

  if (state.books.length === 0) {
    list.innerHTML = '<div class="empty-state">书架空空如也，上传一本开始阅读吧</div>';
    return;
  }

  list.innerHTML = state.books.map(book => {
    const ch = book.progress?.chapter || 0;
    const pct = book.chapterCount > 1
      ? Math.round(((ch + (book.progress?.scroll || 0)) / book.chapterCount) * 100)
      : Math.round((book.progress?.scroll || 0) * 100);
    const currentTitle = book.chapterTitles?.[ch] || '未开始';

    return `
      <div class="book-card" data-id="${book.id}">
        <button class="book-delete" data-id="${book.id}" title="删除">×</button>
        <div class="book-card-main">
          <div class="book-info">
            <div class="book-title-row">
              <span class="book-title">${esc(book.title)}</span>
              <span class="book-format">${book.format}</span>
            </div>
            <p class="book-author">${esc(book.author)}</p>
            <p class="book-status">${esc(currentTitle)} · ${pct}%</p>
          </div>
          <div class="book-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          </div>
        </div>
        <div class="book-progress-bar">
          <div class="book-progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
    `;
  }).join('');

  // Card click -> open book
  $$('.book-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.book-delete')) return;
      openBook(card.dataset.id);
    });
  });

  // Delete buttons
  $$('.book-delete').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      const book = state.books.find(b => b.id === id);
      if (!confirm(`确定要删除《${book?.title}》吗？`)) return;
      await api(`/api/book/${id}`, { method: 'DELETE' });
      await loadBooks();
    });
  });
}

// --- Upload ---
async function uploadFile(file) {
  const zone = $('#upload-zone');
  zone.classList.add('uploading');
  zone.querySelector('.upload-text').textContent = '正在解析…';

  try {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/upload', { method: 'POST', body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '上传失败');
    await loadBooks();
  } catch (e) {
    alert(e.message);
  } finally {
    zone.classList.remove('uploading');
    zone.querySelector('.upload-text').textContent = '拖入或点击上传';
  }
}

// --- Reader ---
async function openBook(bookId) {
  const book = state.books.find(b => b.id === bookId);
  if (!book) return;
  state.currentBook = book;
  state.currentChapter = book.progress?.chapter || 0;
  state.showToc = false;
  state.showFontPanel = false;

  await loadChapter(state.currentChapter);
  showView('reader');
  document.title = book.title;

  // Restore scroll position
  const scrollEl = $('#reader-content');
  if (book.progress?.scroll && state.currentChapter === (book.progress?.chapter || 0)) {
    requestAnimationFrame(() => {
      scrollEl.scrollTop = book.progress.scroll * (scrollEl.scrollHeight - scrollEl.clientHeight);
    });
  }
}

async function loadChapter(idx) {
  const book = state.currentBook;
  if (!book) return;

  try {
    const data = await api(`/api/book/${book.id}/chapter/${idx}`);
    state.currentChapter = idx;
    state.chapterContent = data;
    renderReader();

    // Scroll to top
    const scrollEl = $('#reader-content');
    scrollEl.scrollTop = 0;
  } catch (e) {
    alert(e.message);
  }
}

function renderReader() {
  const book = state.currentBook;
  const ch = state.chapterContent;
  if (!book || !ch) return;

  const body = $('#reader-body');
  const fs = state.fontSize;

  // Chapter title
  let html = `<h2 class="chapter-title" style="font-size:${fs + 6}px">${esc(ch.title)}</h2>`;

  // Paragraphs
  const lines = ch.content.split('\n');
  for (const line of lines) {
    if (line.trim() === '') {
      html += `<div class="chapter-break"></div>`;
    } else {
      html += `<p class="chapter-para" style="font-size:${fs}px">${esc(line)}</p>`;
    }
  }

  // Chapter nav
  const hasPrev = state.currentChapter > 0;
  const hasNext = state.currentChapter < book.chapterCount - 1;
  html += `
    <div class="chapter-nav">
      <button class="chapter-nav-btn" id="prev-chapter" ${hasPrev ? '' : 'disabled'}>← 上一章</button>
      <span class="chapter-nav-info">${state.currentChapter + 1} / ${book.chapterCount}</span>
      <button class="chapter-nav-btn" id="next-chapter" ${hasNext ? '' : 'disabled'}>下一章 →</button>
    </div>
  `;

  body.innerHTML = html;

  // Nav buttons
  $('#prev-chapter')?.addEventListener('click', () => goChapter(state.currentChapter - 1));
  $('#next-chapter')?.addEventListener('click', () => goChapter(state.currentChapter + 1));

  // TOC
  renderToc();
  renderFontPanel();
}

function renderToc() {
  const book = state.currentBook;
  if (!book) return;

  const list = $('#toc-list');
  list.innerHTML = book.chapterTitles.map((title, i) =>
    `<div class="toc-item ${i === state.currentChapter ? 'active' : ''}" data-idx="${i}">${esc(title)}</div>`
  ).join('');

  $$('.toc-item').forEach(item => {
    item.addEventListener('click', () => {
      goChapter(parseInt(item.dataset.idx));
      toggleToc(false);
    });
  });

  $('#toc-sidebar').style.display = state.showToc ? '' : 'none';
  $('#toc-btn').classList.toggle('active', state.showToc);
}

function renderFontPanel() {
  const container = $('#font-sizes');
  container.innerHTML = FONT_SIZES.map(s =>
    `<button class="font-size-btn ${s === state.fontSize ? 'active' : ''}" data-size="${s}">${s}</button>`
  ).join('');

  $$('.font-size-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.fontSize = parseInt(btn.dataset.size);
      localStorage.setItem('reading-fontsize', state.fontSize);
      renderReader();
    });
  });

  $('#font-panel').style.display = state.showFontPanel ? '' : 'none';
  $('#font-btn').classList.toggle('active', state.showFontPanel);
}

async function goChapter(idx) {
  if (idx < 0 || idx >= state.currentBook.chapterCount) return;
  await loadChapter(idx);
  await saveProgress(0);
}

// --- Progress tracking ---
let saveTimer = null;

function onReaderScroll() {
  const el = $('#reader-content');
  if (!el || !state.currentBook) return;
  const scrollable = el.scrollHeight - el.clientHeight;
  const pct = scrollable > 0 ? el.scrollTop / scrollable : 0;
  const clamped = Math.min(1, Math.max(0, pct));

  // Update progress bar
  $('#reader-progress-bar').style.width = `${clamped * 100}%`;
  $('#reader-pct').textContent = `${Math.round(clamped * 100)}%`;

  // Debounced save
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveProgress(clamped), 1000);
}

async function saveProgress(scroll) {
  if (!state.currentBook) return;
  try {
    await api(`/api/book/${state.currentBook.id}/progress`, {
      method: 'POST',
      body: JSON.stringify({
        chapter: state.currentChapter,
        scroll: scroll
      }),
    });
    // Update local state
    const book = state.books.find(b => b.id === state.currentBook.id);
    if (book) {
      book.progress = { chapter: state.currentChapter, scroll };
    }
  } catch {
    // Silent fail, will retry on next scroll
  }
}

// --- Toggle panels ---
function toggleToc(force) {
  state.showToc = force !== undefined ? force : !state.showToc;
  state.showFontPanel = false;
  renderToc();
  renderFontPanel();
}

function toggleFontPanel(force) {
  state.showFontPanel = force !== undefined ? force : !state.showFontPanel;
  state.showToc = false;
  renderToc();
  renderFontPanel();
}

// --- Escape HTML ---
function esc(str) {
  const d = document.createElement('div');
  d.textContent = str || '';
  return d.innerHTML;
}

// --- Init ---
function init() {
  applyTheme();

  // Login
  $('#login-btn').addEventListener('click', doLogin);
  $('#password-input').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

  // Theme buttons
  $('#theme-btn-shelf').addEventListener('click', cycleTheme);
  $('#theme-btn-reader').addEventListener('click', cycleTheme);

  // Upload
  const zone = $('#upload-zone');
  const fileInput = $('#file-input');

  zone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) uploadFile(fileInput.files[0]);
    fileInput.value = '';
  });

  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file) uploadFile(file);
  });

  // Reader controls
  $('#back-btn').addEventListener('click', () => {
    showView('shelf');
    document.title = '书架';
    state.currentBook = null;
    renderShelf();
  });
  $('#toc-btn').addEventListener('click', () => toggleToc());
  $('#font-btn').addEventListener('click', () => toggleFontPanel());
  $('#reader-content').addEventListener('scroll', onReaderScroll);

  // Close panels when clicking content
  $('#reader-content').addEventListener('click', () => {
    if (state.showToc || state.showFontPanel) {
      toggleToc(false);
      toggleFontPanel(false);
    }
  });

  // Check auth
  checkAuth();
}

document.addEventListener('DOMContentLoaded', init);
