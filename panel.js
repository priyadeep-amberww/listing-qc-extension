// panel.js — ListingQC Side Panel v3.0
// Full UI/UX overhaul: nav stack, interactive history, token calculator, safe reset

'use strict';

// ── CONSTANTS ──────────────────────────────────────────────────────────────
const STORAGE_KEY_API  = 'listingqc_apikey';
const STORAGE_KEY_HIST = 'listingqc_history';
const MAX_HISTORY      = 200;

// Claude 3.5 Haiku pricing (per token)
const PRICE_INPUT  = 0.0000008;  // $0.80 per 1M input tokens
const PRICE_OUTPUT = 0.000004;   // $4.00 per 1M output tokens

// ── STATE ──────────────────────────────────────────────────────────────────
let amazonData         = null;
let vendorData         = null;
let lastResult         = null;
let currentView        = 'main';

// Navigation
let resultsSource      = 'main';   // 'main' | 'history' — where results view was opened from
let settingsReturnView = 'main';   // where to go back from settings

// History UI state
let activeFilter       = 'all';    // 'all' | 'PASS' | 'FAIL' | 'NEEDS REVIEW'
let activeSearchQuery  = '';       // live search text

// Results context
let currentHistoryItem = null;     // null = fresh run, object = history detail view
let historyViewData    = null;     // {amazon, vendor} used for image display in history detail

// ── VIEW CONFIG ────────────────────────────────────────────────────────────
const CONTENT_VIEWS = ['main', 'loading', 'results', 'history', 'error'];
const OVERLAY_VIEWS = ['settings'];
const ALL_VIEWS     = [...CONTENT_VIEWS, ...OVERLAY_VIEWS];

// ── INIT ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {

  // ── Settings
  document.getElementById('btn-save-key').addEventListener('click', saveKey);
  document.getElementById('btn-clear-all').addEventListener('click', clearAll);
  document.getElementById('btn-settings').addEventListener('click', () => {
    settingsReturnView = currentView;
    navigate('settings');
  });
  document.getElementById('api-key-input').addEventListener('input', function () {
    const hint = document.getElementById('key-hint');
    const v = this.value.trim();
    if (!v) { hint.textContent = ''; return; }
    if (v.startsWith('sk-ant-')) {
      hint.textContent = '✓ Key format looks good';
      hint.style.color = '#10b981';
    } else {
      hint.textContent = '⚠ Key should start with sk-ant-';
      hint.style.color = '#d97706';
    }
  });

  // ── Capture
  document.getElementById('btn-capture-amazon').addEventListener('click', () => capture('amazon'));
  document.getElementById('btn-capture-vendor').addEventListener('click', () => capture('vendor'));
  document.getElementById('recapture-amazon').addEventListener('click', () => recapture('amazon'));
  document.getElementById('recapture-vendor').addEventListener('click', () => recapture('vendor'));

  // ── Compare / main actions
  document.getElementById('btn-compare').addEventListener('click', compare);
  document.getElementById('btn-reset-main').addEventListener('click', resetCaptures);
  document.getElementById('btn-reset-session').addEventListener('click', resetSession);
  document.getElementById('btn-view-last').addEventListener('click', viewLastRun);

  // ── Results actions
  document.getElementById('btn-export').addEventListener('click', exportSingleResult);
  document.getElementById('btn-copy-csv').addEventListener('click', copyCsvResult);
  document.getElementById('btn-copy').addEventListener('click', copyResult);
  document.getElementById('btn-new').addEventListener('click', resetCaptures);
  document.getElementById('btn-load-active').addEventListener('click', loadHistoryToQC);

  // ── Error
  document.getElementById('btn-back-error').addEventListener('click', navBack);

  // ── Back button
  document.getElementById('btn-nav-back').addEventListener('click', navBack);

  // ── History
  document.getElementById('btn-batch-export').addEventListener('click', batchExport);
  document.getElementById('btn-clear-history').addEventListener('click', clearHistory);

  // ── History search
  document.getElementById('history-search').addEventListener('input', function () {
    activeSearchQuery = this.value;
    loadHistory().then(h => filterAndRenderHistory(h));
  });

  // ── Filter chips
  document.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter;
      // Update active chip styles
      document.querySelectorAll('.chip').forEach(c => {
        c.className = 'chip';
      });
      const classMap = {
        'all': 'chip-active-all', 'PASS': 'chip-active-pass',
        'FAIL': 'chip-active-fail', 'NEEDS REVIEW': 'chip-active-review'
      };
      chip.classList.add(classMap[activeFilter] || 'chip-active-all');
      loadHistory().then(h => filterAndRenderHistory(h));
    });
  });

  // ── Tabs
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      if (tab === 'history') {
        renderHistoryView();
        navigate('history');
      } else {
        navigate('main');
      }
    });
  });

  // ── Boot
  const savedKey = tryLS('get');
  if (savedKey && savedKey.startsWith('sk-ant-')) {
    document.getElementById('api-key-input').value = savedKey;
    loadState();
    navigate('main');
  } else {
    navigate('settings');
  }
});

// ── LOCAL STORAGE WRAPPER ──────────────────────────────────────────────────
function tryLS(action, value) {
  try {
    if (action === 'get')    return localStorage.getItem(STORAGE_KEY_API) || '';
    if (action === 'set')  { localStorage.setItem(STORAGE_KEY_API, value); return true; }
    if (action === 'remove'){ localStorage.removeItem(STORAGE_KEY_API); return true; }
  } catch (e) { return ''; }
}

// ── NAVIGATION ─────────────────────────────────────────────────────────────

/**
 * Primary navigation function. Replaces showContent() and showOverlay().
 * @param {string} view - target view name
 * @param {object} opts - { source: 'main'|'history' } for results view
 */
function navigate(view, opts = {}) {
  if (opts.source !== undefined) resultsSource = opts.source;
  currentView = view;

  // Tab bar: hide for settings overlay only
  document.getElementById('tab-bar').style.display = (view === 'settings') ? 'none' : 'flex';

  // Swap views
  ALL_VIEWS.forEach(v => {
    const el = document.getElementById('view-' + v);
    if (el) el.classList.remove('active');
  });
  const el = document.getElementById('view-' + view);
  if (el) el.classList.add('active');

  // Update header
  updateHeader(view);

  // Update results-specific action buttons
  if (view === 'results') updateResultsActions();
}

/** Updates the header logo/back-button/nav-title based on current view */
function updateHeader(view) {
  const logoEl   = document.getElementById('header-logo');
  const backBtn  = document.getElementById('btn-nav-back');
  const navTitle = document.getElementById('header-nav-title');

  const isTopLevel = (view === 'main' || view === 'history');

  if (isTopLevel) {
    logoEl.style.display   = 'flex';
    backBtn.style.display  = 'none';
    navTitle.style.display = 'none';
  } else {
    logoEl.style.display   = 'none';
    navTitle.style.display = 'flex';

    const TITLES = { loading: 'Analyzing…', results: 'QC Report', error: 'Error', settings: 'Settings' };
    navTitle.textContent = TITLES[view] || '';

    // Loading: no back button (can't cancel mid-flight)
    if (view === 'loading') {
      backBtn.style.display = 'none';
    } else {
      backBtn.style.display = 'flex';
      const backLabels = {
        results:  resultsSource === 'history' ? 'History' : 'QC Check',
        error:    'QC Check',
        settings: settingsReturnView === 'history' ? 'History' : 'QC Check',
      };
      document.getElementById('nav-back-label').textContent = backLabels[view] || 'Back';
    }
  }
}

/** Smart back button — routes depending on where results came from */
function navBack() {
  if (currentView === 'results') {
    // Clean up history view state
    historyViewData    = null;
    currentHistoryItem = null;

    if (resultsSource === 'history') {
      setTabActive('history');
      renderHistoryView();
      navigate('history');
    } else {
      setTabActive('qc');
      navigate('main');
    }
  } else if (currentView === 'error') {
    setTabActive('qc');
    navigate('main');
  } else if (currentView === 'settings') {
    navigate(settingsReturnView);
    setTabActive(settingsReturnView === 'history' ? 'history' : 'qc');
  }
}

function setTabActive(which) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  const id = which === 'history' ? 'tab-history' : 'tab-qc';
  const el = document.getElementById(id);
  if (el) el.classList.add('active');
}

// ── RESULTS CONTEXT SWITCHER ───────────────────────────────────────────────
/** Shows/hides buttons depending on whether we're viewing a fresh run or history item */
function updateResultsActions() {
  const reloadRow = document.getElementById('results-reload-row');
  const newBtn    = document.getElementById('btn-new');
  const sourceTag = document.getElementById('results-source-tag');

  if (currentHistoryItem) {
    reloadRow.style.display = 'block';
    newBtn.style.display    = 'none';
    const d = new Date(currentHistoryItem.timestamp);
    const fmt = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    sourceTag.textContent   = `HISTORY · ${fmt}`;
    sourceTag.style.color   = 'var(--text2)';
    sourceTag.style.borderColor = 'var(--border2)';
  } else {
    reloadRow.style.display = 'none';
    newBtn.style.display    = '';
    sourceTag.textContent   = 'LIVE RESULT';
    sourceTag.style.color   = '';
    sourceTag.style.borderColor = '';
  }
}

// ── API KEY ────────────────────────────────────────────────────────────────
function saveKey() {
  const key = document.getElementById('api-key-input').value.trim();
  if (!key)                    { alert('Please paste your Anthropic API key first.'); return; }
  if (!key.startsWith('sk-ant-')) { alert('Key should start with sk-ant-'); return; }
  tryLS('set', key);
  try { chrome.storage.local.set({ [STORAGE_KEY_API]: key }); } catch (e) {}
  const btn = document.getElementById('btn-save-key');
  btn.textContent = '✓ Saved!';
  btn.style.background = '#10b981';
  setTimeout(() => {
    btn.textContent = 'Save Key & Continue →';
    btn.style.background = '';
    loadState();
    navigate('main');
    setTabActive('qc');
  }, 700);
}

function clearAll() {
  if (!confirm('This will delete your API key and all stored capture data. Continue?')) return;
  tryLS('remove');
  try { chrome.storage.local.clear(); } catch (e) {}
  amazonData = null; vendorData = null; lastResult = null;
  currentHistoryItem = null; historyViewData = null;
  document.getElementById('api-key-input').value = '';
  document.getElementById('key-hint').textContent = '';
  navigate('settings');
}

function getKey() { return tryLS('get') || document.getElementById('api-key-input').value.trim(); }

// ── STATE PERSISTENCE ──────────────────────────────────────────────────────
function loadState() {
  try {
    chrome.storage.local.get(['qc_amazon', 'qc_vendor', 'qc_last_usage'], (result) => {
      if (!result) return;
      if (result.qc_amazon) {
        amazonData = result.qc_amazon;
        renderCaptured('amazon', amazonData);
        document.getElementById('btn-capture-vendor').disabled = false;
      }
      if (result.qc_vendor) {
        vendorData = result.qc_vendor;
        renderCaptured('vendor', vendorData);
      }
      // Restore token footer from last run
      if (result.qc_last_usage) updateTokenFooter(result.qc_last_usage);
      updateCompareBtn();
    });
  } catch (e) {}
}

function saveState() {
  try { chrome.storage.local.set({ qc_amazon: amazonData, qc_vendor: vendorData }); } catch (e) {}
}

// ── CAPTURE ────────────────────────────────────────────────────────────────
async function capture(type) {
  const btn  = document.getElementById('btn-capture-' + type);
  const orig = btn.textContent;
  btn.textContent = '⏳ Capturing…';
  btn.disabled = true;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found.');

    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    } catch (e) { /* may fail on restricted pages */ }

    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Page did not respond. Try refreshing the page first.')), 6000
      );
      chrome.tabs.sendMessage(tab.id, { action: 'extractData' }, (result) => {
        clearTimeout(timeout);
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(result);
      });
    });

    if (!response?.success) throw new Error(response?.error || 'No data returned from page');

    const data = { ...response.data, url: response.data.url || tab.url || '', capturedAt: new Date().toISOString() };

    if (type === 'amazon') {
      amazonData = data;
      renderCaptured('amazon', data);
      document.getElementById('btn-capture-vendor').disabled = false;
    } else {
      vendorData = data;
      renderCaptured('vendor', data);
    }
    saveState();
    updateCompareBtn();

  } catch (e) {
    btn.textContent = orig;
    btn.disabled = false;
    showError('Capture failed: ' + e.message);
    navigate('error');
  }
}

function renderCaptured(type, data) {
  document.getElementById('step-' + type).classList.add('captured');
  const url = data.url || '';
  document.getElementById(type + '-url').textContent = url.length > 60 ? url.substring(0, 60) + '…' : url;
  const title = (data.title || '').substring(0, 65);
  document.getElementById(type + '-data').textContent = title ? '✓ ' + title : '✓ Data captured';

  const badge = document.getElementById('badge-' + type);
  if (badge) {
    const platform = data.source || 'vendor';
    const labels   = { amazon: '🟠 AMAZON', walmart: '🔵 WALMART', vendor: '🟢 VENDOR' };
    badge.textContent = labels[platform] || '⚪ UNKNOWN';
    badge.className   = 'platform-badge ' + platform;
  }

  document.getElementById('btn-capture-' + type).style.display = 'none';
  document.getElementById('recapture-' + type).style.display   = 'inline';
}

function recapture(type) {
  document.getElementById('step-' + type).classList.remove('captured');
  document.getElementById(type + '-url').textContent =
    type === 'amazon' ? 'Navigate to an Amazon or Walmart product page' : "Navigate to the vendor's product page";
  document.getElementById(type + '-data').textContent = '';

  const badge = document.getElementById('badge-' + type);
  if (badge) { badge.textContent = ''; badge.className = 'platform-badge'; }

  const btn = document.getElementById('btn-capture-' + type);
  btn.style.display = 'block';
  btn.disabled      = (type === 'vendor' && !amazonData);
  btn.textContent   = '📋 Capture This Page';
  document.getElementById('recapture-' + type).style.display = 'none';

  if (type === 'amazon') { amazonData = null; } else { vendorData = null; }
  saveState();
  updateCompareBtn();
}

function updateCompareBtn() {
  const ready = !!(amazonData && vendorData);
  document.getElementById('btn-compare').disabled  = !ready;
  document.getElementById('btn-view-last').disabled = !lastResult;
}

// ── COMPARE (MAIN QC LOGIC) ────────────────────────────────────────────────
async function compare() {
  // Reset history context — this is a fresh run
  currentHistoryItem = null;
  historyViewData    = null;

  navigate('loading');
  setLoading('Fetching product images…', 'Running CORS-bypass image fetch', '');

  try {
    const key = getKey();
    if (!key) throw new Error('No API key set. Click ⚙ to add your key.');

    // ── STEP 1: Fetch images via background.js (CORS bypass)
    const [amazonImgResult, vendorImgResult] = await Promise.all([
      fetchImageBase64(amazonData.mainImageSrc),
      fetchImageBase64(vendorData.mainImageSrc)
    ]);

    const amazonImgB64 = amazonImgResult?.base64 || null;
    const vendorImgB64 = vendorImgResult?.base64 || null;

    // FIX: Separate flags per image — one failure should NOT kill the other.
    // Previously both were discarded if either failed (binary hasImages flag).
    const hasAmazonImg = !!amazonImgB64;
    const hasVendorImg = !!vendorImgB64;
    const hasImages    = hasAmazonImg && hasVendorImg; // true only when BOTH fetched

    // Build notes for the prompt about any fetch failures
    const imgFetchNotes = [
      hasAmazonImg ? '' : `Retailer image unavailable (${amazonImgResult?.error || 'unknown error'})`,
      hasVendorImg ? '' : `Vendor image unavailable (${vendorImgResult?.error || 'unknown error'})`
    ].filter(Boolean).join(' | ');

    // ── STEP 2: Build Claude Vision prompt
    setLoading('Sending to Claude Vision…', 'Building QC analysis payload', '');

    // FIX: Pass individual image flags so prompt labels images correctly.
    const promptText = buildPrompt(amazonData, vendorData, hasAmazonImg, hasVendorImg, imgFetchNotes);

    // FIX: Build message content with CORRECT LABELS.
    // Track which image is first so prompt references are always accurate.
    const messageContent = [];
    const imageOrder = []; // tracks which image is which position
    if (amazonImgB64) {
      messageContent.push({ type: 'image', source: { type: 'base64', media_type: stripMediaType(amazonImgB64), data: stripDataPrefix(amazonImgB64) } });
      imageOrder.push('amazon');
    }
    if (vendorImgB64) {
      messageContent.push({ type: 'image', source: { type: 'base64', media_type: stripMediaType(vendorImgB64), data: stripDataPrefix(vendorImgB64) } });
      imageOrder.push('vendor');
    }
    messageContent.push({ type: 'text', text: promptText });

    // ── STEP 3: Call Anthropic API (with 1-retry on server errors)
    const imageStatus = hasImages
      ? '🖼 Visual image comparison enabled'
      : hasAmazonImg ? '⚠ Retailer image only'
      : hasVendorImg ? '⚠ Vendor image only'
      : '⚠ Text-only mode (no images)';

    setLoading('Claude is writing the QC report…', 'Analysis in progress (10–20 sec)', imageStatus);

    let apiData = null;
    for (let attempt = 0; attempt <= 1; attempt++) {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model:      'claude-haiku-4-5-20251001',
          max_tokens: 1500,
          messages:   [{ role: 'user', content: messageContent }]
        })
      });

      if (res.ok) {
        apiData = await res.json();
        break;
      }

      // On overload (529) or server error (5xx), retry once
      const errBody = await res.json().catch(() => ({}));
      if (attempt === 0 && (res.status === 529 || res.status >= 500)) {
        setLoading('Claude is writing the QC report…', 'Retrying after server error…', '');
        await new Promise(r => setTimeout(r, 2500));
        continue;
      }
      throw new Error(errBody?.error?.message || `API error ${res.status}`);
    }

    if (!apiData) throw new Error('API did not respond after retry.');

    const rawText   = apiData.content.map(i => i.text || '').join('');
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Could not parse AI response. Raw: ' + rawText.substring(0, 200));

    const result = JSON.parse(jsonMatch[0]);

    // FIX: Deep field-level validation + programmatic score recalculation
    validateAndCorrectResult(result);

    // ── Capture token usage from API response
    const usage = apiData.usage || null;

    lastResult = { result, amazonData, vendorData, hasImages, timestamp: new Date().toISOString(), usage };

    if (usage) {
      try { chrome.storage.local.set({ qc_last_usage: usage }); } catch (e) {}
    }

    await saveToHistory(lastResult);
    updateTokenFooter(usage);

    renderResults(result, hasImages);
    navigate('results', { source: 'main' });

    document.getElementById('btn-view-last').disabled = false;

  } catch (e) {
    showError(e.message);
    navigate('error');
  }
}

function setLoading(text, step, substep) {
  document.getElementById('loading-text').textContent    = text;
  document.getElementById('loading-step').textContent    = step;
  document.getElementById('loading-substep').textContent = substep;
}

// ── IMAGE HELPERS ──────────────────────────────────────────────────────────
async function fetchImageBase64(url) {
  if (!url) return { error: 'No URL' };
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'fetchImageAsBase64', url }, (response) => {
      if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
      else resolve(response || { error: 'No response from background' });
    });
  });
}

function stripDataPrefix(dataUrl) {
  const idx = dataUrl.indexOf(',');
  return idx !== -1 ? dataUrl.substring(idx + 1) : dataUrl;
}

function stripMediaType(dataUrl) {
  // Claude Vision only accepts these four MIME types — anything else causes a 400 error.
  const CLAUDE_ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
  const match = dataUrl.match(/^data:(image\/[a-z+\-]+);base64,/);
  const detected = match ? match[1] : 'image/jpeg';
  // If the detected type is not in the allowed list, fall back to image/jpeg.
  return CLAUDE_ALLOWED.includes(detected) ? detected : 'image/jpeg';
}

// ── PROMPT BUILDER ─────────────────────────────────────────────────────────
// FIX: hasAmazonImg + hasVendorImg are now separate flags.
// The image note is now dynamically built to correctly label WHICH images Claude received.
// This prevents the bug where only one image fetched but was labelled incorrectly.
function buildPrompt(amz, ven, hasAmazonImg, hasVendorImg, imgNotes) {
  // FIX: Removed double-truncation. content.js already truncates to 600/500 chars.
  // We take the data as-is and trim slightly more in the prompt to keep token cost down.
  const amzBullets = (amz.bullets || '(not found)').substring(0, 500);
  const amzDesc    = (amz.description || '(not found)').substring(0, 400);
  const venBullets = (ven.bullets || ven.mainText || '(not found)').substring(0, 500);
  const venDesc    = (ven.description || ven.mainText || '(not found)').substring(0, 400);

  // Build accurate image context note based on what actually fetched
  let imageNote;
  if (hasAmazonImg && hasVendorImg) {
    imageNote = 'Image 1 (above) = Retailer/Amazon product image. Image 2 (above) = Vendor/Brand product image. Compare them visually.';
  } else if (hasAmazonImg && !hasVendorImg) {
    imageNote = `Image 1 (above) = Retailer/Amazon product image ONLY. Vendor image could not be fetched (${imgNotes}). Score Image Match based on partial visual evidence and text data.`;
  } else if (!hasAmazonImg && hasVendorImg) {
    imageNote = `Image 1 (above) = Vendor/Brand product image ONLY. Retailer image could not be fetched (${imgNotes}). Score Image Match based on partial visual evidence and text data.`;
  } else {
    imageNote = `No images available for visual comparison. ${imgNotes || 'Both image fetches failed.'} Score Image Match at 0-15 to reflect inability to confirm visually.`;
  }

  return `You are a senior QC analyst. Compare these two product listings and produce a JSON QC report.

${imageNote}

LISTING A — ${(amz.source || 'retailer').toUpperCase()} (${amz.url}):
Title: ${(amz.title || '').substring(0, 150)}
Brand: ${(amz.brand || 'not found').substring(0, 60)}
MPN/Model: ${amz.mpn || 'not found'}
Bullets: ${amzBullets}
Description: ${amzDesc}
Specs: ${(amz.specs || '(not found)').substring(0, 300)}

LISTING B — VENDOR (${ven.url}):
Title: ${(ven.title || '').substring(0, 150)}
Brand: ${(ven.brand || 'not found').substring(0, 60)}
MPN/Model: ${ven.mpn || 'not found'}
Bullets/Features: ${venBullets}
Description: ${venDesc}
Specs: ${(ven.specs || '(not found)').substring(0, 300)}

SCORING RUBRIC — total 100 points. Follow EXACTLY:

Image Match (max 60 pts):
  60 = visually identical product
  40-55 = same product, different angle or minor variant
  20-35 = visually similar but cannot confirm same product
  0-15 = clearly different product OR no images to compare

Title Match (max 10 pts):
  10 = same product, key attributes match
  5-8 = minor wording differences, same product
  0-3 = different model or significant discrepancy

MPN / Model Number (max 10 pts):
  10 = exact match on both sides
  5 = only one side has MPN (cannot confirm)
  0 = MPNs present but don't match, or both missing

Bullet Points / Features (max 10 pts):
  10 = all key features present and consistent
  5-8 = most match, minor omissions
  0-4 = significant missing or contradictory features

Dimensions & Specs (max 5 pts):
  5 = specs match or consistent
  2-3 = minor discrepancies
  0-1 = major contradictions

Quantity / Set Size (max 5 pts):
  5 = quantity matches (e.g., both single unit)
  0 = mismatch (e.g., single vs 2-pack)

IMPORTANT RULES:
- overallScore MUST equal the exact arithmetic sum of all 6 field scores
- verdict: PASS if score >= 80, NEEDS REVIEW if 50-79, FAIL if < 50
- status for each field: PASS if score > 70% of maxScore, FLAG if 40-70%, FAIL if < 40%
- Be specific — name exact discrepancies, not vague statements
- summary: 2-3 sentences an e-commerce manager reads first

Return ONLY valid JSON, no markdown fences, no extra text:
{
  "verdict": "PASS|FAIL|NEEDS REVIEW",
  "overallScore": 75,
  "summary": "Executive summary here.",
  "fields": [
    { "name": "Image Match",        "status": "PASS|FAIL|FLAG", "finding": "...", "score": 55, "maxScore": 60 },
    { "name": "Title",              "status": "PASS|FAIL|FLAG", "finding": "...", "score": 8,  "maxScore": 10 },
    { "name": "MPN / Model Number", "status": "PASS|FAIL|FLAG", "finding": "...", "score": 10, "maxScore": 10 },
    { "name": "Bullet Points",      "status": "PASS|FAIL|FLAG", "finding": "...", "score": 7,  "maxScore": 10 },
    { "name": "Dimensions & Specs", "status": "PASS|FAIL|FLAG", "finding": "...", "score": 4,  "maxScore": 5  },
    { "name": "Quantity / Set Size","status": "PASS|FAIL|FLAG", "finding": "...", "score": 5,  "maxScore": 5  }
  ]
}`;
}

/**
 * FIX: Deep field-level validation + programmatic score recalculation.
 * Replaces the old validateResult() which only checked that 2 keys existed.
 *
 * This function:
 * 1. Validates structure (throws if broken)
 * 2. Clamps each field score to [0, maxScore]
 * 3. Recalculates overallScore as the JS sum of field scores (prevents LLM math hallucinations)
 * 4. Derives status from score percentage (cross-validates status vs score)
 * 5. Derives verdict from computed score (programmatic)
 * 6. Applies critical image-fail safeguard — image FAIL can never produce a PASS verdict
 *
 * Mutates the result object in-place so renderResults() always sees correct values.
 */
function validateAndCorrectResult(r) {
  if (!r || typeof r !== 'object') throw new Error('AI returned invalid data. Please try again.');
  if (!r.fields || !Array.isArray(r.fields) || r.fields.length === 0) {
    throw new Error('AI returned an unexpected format (missing fields). Please try again.');
  }

  const EXPECTED_FIELDS = [
    { name: 'Image Match',        maxScore: 60 },
    { name: 'Title',              maxScore: 10 },
    { name: 'MPN / Model Number', maxScore: 10 },
    { name: 'Bullet Points',      maxScore: 10 },
    { name: 'Dimensions & Specs', maxScore: 5  },
    { name: 'Quantity / Set Size',maxScore: 5  },
  ];

  // Repair missing fields if Claude dropped any, and enforce maxScore values
  const repairedFields = EXPECTED_FIELDS.map(expected => {
    const found = r.fields.find(f =>
      (f.name || '').toLowerCase().includes(expected.name.toLowerCase().split(' ')[0])
    );
    if (!found) {
      // Claude dropped this field — insert a default
      return { name: expected.name, status: 'FLAG', finding: 'Not assessed.', score: 0, maxScore: expected.maxScore };
    }
    // Enforce correct maxScore regardless of what Claude returned
    found.maxScore = expected.maxScore;
    // Clamp score to valid range [0, maxScore]
    found.score = Math.min(Math.max(Number(found.score) || 0, 0), expected.maxScore);
    // Cross-validate status vs score percentage
    const pct = found.score / found.maxScore;
    if      (pct > 0.70) found.status = 'PASS';
    else if (pct >= 0.40) found.status = 'FLAG';
    else                 found.status = 'FAIL';
    // Ensure finding is always a string
    found.finding = found.finding || '—';
    return found;
  });

  r.fields = repairedFields;

  // Programmatic overall score — JS arithmetic, not LLM output
  const computedScore = r.fields.reduce((sum, f) => sum + (f.score || 0), 0);
  r.overallScore = computedScore;

  // Programmatic verdict from computed score
  if      (computedScore >= 80) r.verdict = 'PASS';
  else if (computedScore >= 50) r.verdict = 'NEEDS REVIEW';
  else                          r.verdict = 'FAIL';

  // Critical safeguard: if Image Match is FAIL, verdict cannot be PASS.
  // A clearly wrong or unconfirmed image is a critical QC failure regardless of text match.
  const imageField = r.fields.find(f => (f.name || '').toLowerCase().includes('image'));
  if (imageField && imageField.status === 'FAIL' && r.verdict === 'PASS') {
    r.verdict = 'NEEDS REVIEW';
  }

  // Ensure summary is always a string
  r.summary = r.summary || 'QC comparison complete.';
}

// ── RESULTS RENDERER ───────────────────────────────────────────────────────

/** Returns theme-aware color sets so the results look correct in both light and dark mode */
function getThemeColors() {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  return {
    VERDICT: {
      'PASS':         isDark
        ? { text: '#10b981', bg: '#052e16',  border: '#059669' }
        : { text: '#276749', bg: '#f0fff4',  border: '#68d391' },
      'FAIL':         isDark
        ? { text: '#ef4444', bg: '#1f0a0a',  border: '#dc2626' }
        : { text: '#c53030', bg: '#fff5f5',  border: '#fc8181' },
      'NEEDS REVIEW': isDark
        ? { text: '#f59e0b', bg: '#1c1200',  border: '#d97706' }
        : { text: '#975a16', bg: '#fffff0',  border: '#f6e05e' },
    },
    STATUS: {
      'PASS': isDark
        ? { icon: '✓', bg: '#052e16', border: '#6ee7b7', badgeBg: '#d1fae5', badgeText: '#065f46' }
        : { icon: '✓', bg: '#f0fff4', border: '#68d391', badgeBg: '#c6f6d5', badgeText: '#276749' },
      'FAIL': isDark
        ? { icon: '✗', bg: '#1f0a0a', border: '#fca5a5', badgeBg: '#fee2e2', badgeText: '#991b1b' }
        : { icon: '✗', bg: '#fff5f5', border: '#fc8181', badgeBg: '#fed7d7', badgeText: '#c53030' },
      'FLAG': isDark
        ? { icon: '⚠', bg: '#1c1200', border: '#fcd34d', badgeBg: '#fef3c7', badgeText: '#92400e' }
        : { icon: '⚠', bg: '#fffff0', border: '#f6e05e', badgeBg: '#fefcbf', badgeText: '#975a16' },
    },
    imgWarnColor: isDark ? '#64748b' : '#718096',
    barPass:  '#38a169',
    barFail:  isDark ? '#ef4444' : '#e53e3e',
    barFlag:  isDark ? '#f59e0b' : '#d69e2e',
  };
}

function renderResults(result, hasImages) {
  const verdict = result.verdict || 'NEEDS REVIEW';
  const score   = result.overallScore ?? 0;

  const TC = getThemeColors();
  const COLORS     = TC.VERDICT;
  const STATUS_CFG = TC.STATUS;

  const c = COLORS[verdict] || COLORS['NEEDS REVIEW'];

  // ── Verdict banner
  document.getElementById('verdict-banner').innerHTML = `
    <div class="verdict-banner" style="background:${c.bg};border-color:${c.border};">
      <div class="verdict-top">
        <div class="verdict-label" style="color:${c.text};">${verdict}</div>
        <div class="verdict-score">
          <div class="verdict-score-val" style="color:${c.text};">${score}</div>
          <div class="verdict-score-label">/ 100</div>
        </div>
      </div>
      <div class="verdict-summary">${escHtml(result.summary || '')}</div>
    </div>`;

  // ── Determine image sources: fresh run uses globals, history uses historyViewData
  const dispAmz = historyViewData ? historyViewData.amazon : amazonData;
  const dispVen = historyViewData ? historyViewData.vendor  : vendorData;

  // ── Image comparison panel
  const imgEl = document.getElementById('image-compare');
  if (dispAmz?.mainImageSrc || dispVen?.mainImageSrc) {
    imgEl.style.display = 'flex';
    imgEl.innerHTML = `
      <div class="img-slot">
        <div class="img-slot-label">${(dispAmz?.source || 'retailer').toUpperCase()}</div>
        ${dispAmz?.mainImageSrc
          ? `<img src="${escAttr(dispAmz.mainImageSrc)}" alt="Retailer product image"
               onerror="this.outerHTML='<div class=img-slot-placeholder>No image</div>'">`
          : '<div class="img-slot-placeholder">No image</div>'}
      </div>
      <div class="img-slot">
        <div class="img-slot-label">VENDOR</div>
        ${dispVen?.mainImageSrc
          ? `<img src="${escAttr(dispVen.mainImageSrc)}" alt="Vendor product image"
               onerror="this.outerHTML='<div class=img-slot-placeholder>No image</div>'">`
          : '<div class="img-slot-placeholder">No image</div>'}
      </div>
      ${!hasImages ? `<div style="position:absolute;bottom:0;left:0;right:0;text-align:center;font-size:11px;color:${TC.imgWarnColor};">⚠ Images not loaded for visual AI comparison</div>` : ''}`;
  } else {
    imgEl.style.display = 'none';
  }

  // ── Field results
  const fields = result.fields || [];
  document.getElementById('field-results').innerHTML = fields.map(f => {
    const s   = STATUS_CFG[f.status] || STATUS_CFG['FLAG'];
    const pct = f.maxScore ? Math.round((f.score / f.maxScore) * 100) : 0;
    const barColor = f.status === 'PASS' ? TC.barPass : f.status === 'FAIL' ? TC.barFail : TC.barFlag;
    return `
      <div class="field-row" style="background:${s.bg};border-color:${s.border};">
        <div class="field-row-top">
          <span class="field-status-badge" style="background:${s.badgeBg};color:${s.badgeText};">${s.icon} ${f.status}</span>
          <span class="field-name-label">${escHtml(f.name)}</span>
          <span class="field-score-chip">${f.score ?? '?'}/${f.maxScore ?? '?'}</span>
        </div>
        <div class="field-finding">${escHtml(f.finding || '—')}</div>
        <div class="score-bar-wrap">
          <div class="score-bar-bg">
            <div class="score-bar-fill" style="width:${pct}%;background:${barColor};"></div>
          </div>
        </div>
      </div>`;
  }).join('');
}

// ── HISTORY DETAIL — Load a past run into the full results page ────────────
function loadHistoryDetail(historyItem) {
  currentHistoryItem = historyItem;

  // Build image display data from stored URLs
  historyViewData = {
    amazon: {
      url: historyItem.amazonUrl || '', title: historyItem.amazonTitle || '',
      mainImageSrc: historyItem.amazonImgSrc || '', source: 'amazon'
    },
    vendor: {
      url: historyItem.vendorUrl || '', title: historyItem.vendorTitle || '',
      mainImageSrc: historyItem.vendorImgSrc || '', source: historyItem.platform || 'vendor'
    }
  };

  // Build a result object from history storage schema
  const result = {
    verdict:      historyItem.verdict,
    overallScore: historyItem.score,
    summary:      historyItem.summary || '',
    fields:       historyItem.fields  || []
  };

  renderResults(result, historyItem.hasImages);
  updateTokenFooter(historyItem.usage || null);
  navigate('results', { source: 'history' });
}

// ── LOAD LISTINGS TO ACTIVE QC ─────────────────────────────────────────────
function loadHistoryToQC() {
  if (!currentHistoryItem) return;
  const h = currentHistoryItem;

  // Reconstruct capture data from history (lightweight — URL + title + image URL only)
  amazonData = {
    url: h.amazonUrl || '', title: h.amazonTitle || '',
    mainImageSrc: h.amazonImgSrc || '', source: 'amazon',
    capturedAt: h.timestamp
  };
  vendorData = {
    url: h.vendorUrl || '', title: h.vendorTitle || '',
    mainImageSrc: h.vendorImgSrc || '', source: h.platform || 'vendor',
    capturedAt: h.timestamp
  };

  saveState();
  renderCaptured('amazon', amazonData);
  renderCaptured('vendor', vendorData);

  // Add a subtle note in the data fields
  document.getElementById('amazon-data').textContent = '⚠ Loaded from history — re-capture for full data quality';
  document.getElementById('vendor-data').textContent  = '⚠ Loaded from history — re-capture for full data quality';

  updateCompareBtn();

  // Clean up and navigate
  currentHistoryItem = null;
  historyViewData    = null;
  setTabActive('qc');
  navigate('main');
}

// ── VIEW LAST RUN ──────────────────────────────────────────────────────────
function viewLastRun() {
  if (!lastResult) return;
  currentHistoryItem = null;
  historyViewData    = null;
  renderResults(lastResult.result, lastResult.hasImages);
  updateTokenFooter(lastResult.usage || null);
  navigate('results', { source: 'main' });
}

// ── SAFE RESET (keeps history & lastResult intact) ─────────────────────────
function resetSession() {
  if (!confirm('Reset active captures (Steps 1 & 2)?\n\nYour QC history and last result will NOT be affected.')) return;

  amazonData = null;
  vendorData = null;
  // Note: lastResult is intentionally preserved — "View Last Run" stays active

  try { chrome.storage.local.remove(['qc_amazon', 'qc_vendor']); } catch (e) {}

  ['amazon', 'vendor'].forEach(type => {
    document.getElementById('step-' + type).classList.remove('captured');
    document.getElementById(type + '-url').textContent =
      type === 'amazon' ? 'Navigate to an Amazon or Walmart product page' : "Navigate to the vendor's product page";
    document.getElementById(type + '-data').textContent = '';

    const badge = document.getElementById('badge-' + type);
    if (badge) { badge.textContent = ''; badge.className = 'platform-badge'; }

    const btn = document.getElementById('btn-capture-' + type);
    btn.style.display = 'block';
    btn.disabled      = (type === 'vendor');
    btn.textContent   = '📋 Capture This Page';
    document.getElementById('recapture-' + type).style.display = 'none';
  });

  document.getElementById('btn-compare').disabled = true;
  // View Last Run stays enabled (lastResult preserved)
  document.getElementById('btn-view-last').disabled = !lastResult;

  setTabActive('qc');
  navigate('main');
}

// ── FULL RESET (new QC / start over) ──────────────────────────────────────
function resetCaptures() {
  amazonData = null; vendorData = null; lastResult = null;
  currentHistoryItem = null; historyViewData = null;

  try { chrome.storage.local.remove(['qc_amazon', 'qc_vendor']); } catch (e) {}

  ['amazon', 'vendor'].forEach(type => {
    document.getElementById('step-' + type).classList.remove('captured');
    document.getElementById(type + '-url').textContent =
      type === 'amazon' ? 'Navigate to an Amazon or Walmart product page' : "Navigate to the vendor's product page";
    document.getElementById(type + '-data').textContent = '';

    const badge = document.getElementById('badge-' + type);
    if (badge) { badge.textContent = ''; badge.className = 'platform-badge'; }

    const btn = document.getElementById('btn-capture-' + type);
    btn.style.display = 'block';
    btn.disabled      = (type === 'vendor');
    btn.textContent   = '📋 Capture This Page';
    document.getElementById('recapture-' + type).style.display = 'none';
  });

  document.getElementById('btn-compare').disabled   = true;
  document.getElementById('btn-view-last').disabled = true;

  setTabActive('qc');
  navigate('main');
}

// ── TOKEN & COST CALCULATOR ────────────────────────────────────────────────
function updateTokenFooter(usage) {
  const footer = document.getElementById('panel-footer');
  if (!usage || !usage.input_tokens) {
    footer.style.display = 'none';
    return;
  }

  const input  = usage.input_tokens  || 0;
  const output = usage.output_tokens || 0;

  // Claude Haiku 3.5: $0.80/M input, $4.00/M output
  const cost = (input * PRICE_INPUT) + (output * PRICE_OUTPUT);

  document.getElementById('footer-tokens-in').textContent  = input.toLocaleString();
  document.getElementById('footer-tokens-out').textContent = output.toLocaleString();
  document.getElementById('footer-cost').textContent       = '$' + cost.toFixed(5);

  // Trigger slide-up animation by briefly toggling display
  footer.style.display = 'none';
  requestAnimationFrame(() => {
    footer.style.display = 'flex';
  });
}

// ── HISTORY STORAGE ────────────────────────────────────────────────────────
async function saveToHistory(entry) {
  try {
    const stored = await new Promise(resolve =>
      chrome.storage.local.get(STORAGE_KEY_HIST, r => resolve(r[STORAGE_KEY_HIST] || []))
    );
    const newEntry = {
      id:           Date.now(),
      timestamp:    entry.timestamp,
      verdict:      entry.result.verdict,
      score:        entry.result.overallScore,
      summary:      entry.result.summary,
      amazonUrl:    entry.amazonData.url,
      vendorUrl:    entry.vendorData.url,
      amazonTitle:  entry.amazonData.title,
      vendorTitle:  entry.vendorData.title,
      amazonImgSrc: entry.amazonData.mainImageSrc || '',  // stored for history detail view
      vendorImgSrc: entry.vendorData.mainImageSrc || '',  // stored for history detail view
      platform:     entry.vendorData.source,
      hasImages:    entry.hasImages,
      fields:       entry.result.fields,
      usage:        entry.usage || null   // stored for calculator memory
    };
    const updated = [...stored, newEntry].slice(-MAX_HISTORY);
    await new Promise(resolve => chrome.storage.local.set({ [STORAGE_KEY_HIST]: updated }, resolve));
  } catch (e) {
    console.warn('ListingQC: Could not save to history', e);
  }
}

async function loadHistory() {
  return new Promise(resolve =>
    chrome.storage.local.get(STORAGE_KEY_HIST, r => resolve(r[STORAGE_KEY_HIST] || []))
  );
}

// ── HISTORY VIEW RENDERER ──────────────────────────────────────────────────
function renderHistoryView() {
  loadHistory().then(history => {
    // ── Stats dashboard
    const statsBar = document.getElementById('history-stats-bar');
    if (history.length > 0) {
      statsBar.style.display = 'grid';
      const passes   = history.filter(h => h.verdict === 'PASS').length;
      const passRate = Math.round((passes / history.length) * 100);
      const avgScore = Math.round(history.reduce((s, h) => s + (h.score || 0), 0) / history.length);
      document.getElementById('stat-total-runs').textContent = history.length;
      document.getElementById('stat-pass-rate').textContent  = passRate + '%';
      document.getElementById('stat-avg-score').textContent  = avgScore;
    } else {
      statsBar.style.display = 'none';
    }

    // ── Export controls
    document.getElementById('export-controls').style.display = history.length ? 'block' : 'none';

    // ── Count
    document.getElementById('history-count').textContent =
      `${history.length} comparison${history.length !== 1 ? 's' : ''} stored (max ${MAX_HISTORY})`;

    // ── Restore filter chip states
    document.querySelectorAll('.chip').forEach(c => {
      c.className = 'chip';
      const classMap = {
        'all': 'chip-active-all', 'PASS': 'chip-active-pass',
        'FAIL': 'chip-active-fail', 'NEEDS REVIEW': 'chip-active-review'
      };
      if (c.dataset.filter === activeFilter) c.classList.add(classMap[activeFilter] || 'chip-active-all');
    });

    // ── Restore search query in input
    const searchInput = document.getElementById('history-search');
    if (searchInput) searchInput.value = activeSearchQuery;

    // ── Render filtered list
    filterAndRenderHistory(history);
  });
}

function filterAndRenderHistory(history) {
  const q = activeSearchQuery.toLowerCase().trim();
  const f = activeFilter;

  const filtered = history.filter(h => {
    const matchesFilter = f === 'all' || h.verdict === f;
    const matchesSearch = !q ||
      (h.amazonTitle || '').toLowerCase().includes(q) ||
      (h.vendorTitle || '').toLowerCase().includes(q) ||
      (h.amazonUrl   || '').toLowerCase().includes(q) ||
      (h.vendorUrl   || '').toLowerCase().includes(q) ||
      (h.summary     || '').toLowerCase().includes(q) ||
      (h.fields      || []).some(fi => (fi.finding || '').toLowerCase().includes(q));
    return matchesFilter && matchesSearch;
  });

  const listEl = document.getElementById('history-list');

  if (!history.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">📋</div>
        No QC comparisons yet.<br>Run your first comparison to see history here.
      </div>`;
    return;
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="no-results-msg">No results match your search or filter.</div>`;
    return;
  }

  // Show newest first
  const reversed = [...filtered].reverse();
  listEl.innerHTML = reversed.map(h => {
    const verdictClass = h.verdict === 'PASS' ? 'pass' : h.verdict === 'FAIL' ? 'fail' : 'review';
    const VCOL = { PASS: '#10b981', FAIL: '#ef4444', 'NEEDS REVIEW': '#f59e0b' };
    const vColor = VCOL[h.verdict] || '#f59e0b';
    const date = h.timestamp
      ? new Date(h.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    return `
      <div class="history-item ${verdictClass}" data-id="${h.id}">
        <div class="history-item-top">
          <span class="history-verdict" style="background:${vColor}22;color:${vColor};">${h.verdict}</span>
          <span class="history-score">${h.score}/100</span>
          <span class="history-date">${date}</span>
        </div>
        <div class="history-titles">
          <span class="history-title-a">${escHtml((h.amazonTitle || h.amazonUrl || '—').substring(0, 52))}</span><br>
          <span style="color:var(--text3)">vs  </span>${escHtml((h.vendorTitle || h.vendorUrl || '—').substring(0, 52))}
        </div>
      </div>`;
  }).join('');

  // Attach click handlers — clicking opens full detail view
  listEl.querySelectorAll('.history-item').forEach(item => {
    item.addEventListener('click', () => {
      const id = parseInt(item.dataset.id, 10);
      loadHistory().then(allHistory => {
        const entry = allHistory.find(h => h.id === id);
        if (entry) loadHistoryDetail(entry);
      });
    });
  });
}

function trimUrl(url, len) {
  if (!url) return '—';
  try { url = decodeURIComponent(url); } catch (e) {}
  return url.length > len ? url.substring(0, len) + '…' : url;
}

// ── BATCH EXPORT ───────────────────────────────────────────────────────────
async function batchExport() {
  const limitInput = document.getElementById('export-limit');
  const limit      = Math.min(Math.max(parseInt(limitInput.value, 10) || 50, 1), MAX_HISTORY);
  const history    = await loadHistory();

  if (!history.length) { alert('No history to export yet.'); return; }

  const slice = history.slice(-limit);

  const headers = [
    'Timestamp', 'Verdict', 'Score', 'Has Images',
    'Retailer Platform', 'Amazon/Retailer URL', 'Vendor URL',
    'Amazon Title', 'Vendor Title', 'Summary',
    'Image Match Status', 'Image Match Score', 'Image Match Finding',
    'Title Status', 'Title Score', 'Title Finding',
    'MPN Status', 'MPN Score', 'MPN Finding',
    'Bullets Status', 'Bullets Score', 'Bullets Finding',
    'Specs Status', 'Specs Score', 'Specs Finding',
    'Quantity Status', 'Quantity Score', 'Quantity Finding'
  ];

  const rows = slice.map(h => {
    const f = (name) => (h.fields || []).find(fi => fi.name.toLowerCase().includes(name.toLowerCase())) || {};
    const imgF   = f('image');
    const titleF = f('title');
    const mpnF   = f('mpn');
    const bullF  = f('bullet');
    const specF  = f('spec');
    const qtyF   = f('quantity');
    return [
      h.timestamp || '', h.verdict || '', h.score ?? '',
      h.hasImages ? 'Yes' : 'No', h.platform || 'vendor',
      h.amazonUrl || '', h.vendorUrl || '',
      h.amazonTitle || '', h.vendorTitle || '', h.summary || '',
      imgF.status || '', imgF.score ?? '', imgF.finding || '',
      titleF.status || '', titleF.score ?? '', titleF.finding || '',
      mpnF.status || '', mpnF.score ?? '', mpnF.finding || '',
      bullF.status || '', bullF.score ?? '', bullF.finding || '',
      specF.status || '', specF.score ?? '', specF.finding || '',
      qtyF.status || '', qtyF.score ?? '', qtyF.finding || '',
    ].map(v => csvEscape(String(v)));
  });

  const csvContent = [headers.map(csvEscape).join(','), ...rows.map(r => r.join(','))].join('\n');
  const dateStr    = new Date().toISOString().split('T')[0];
  downloadFile(csvContent, `listingqc-history-${dateStr}-last${limit}.csv`, 'text/csv');

  const btn = document.getElementById('btn-batch-export');
  btn.textContent = `✓ Exported ${slice.length} rows`;
  setTimeout(() => { btn.textContent = 'Export'; }, 2200);
}

// ── SINGLE RESULT EXPORT ───────────────────────────────────────────────────
/** Works for both fresh results (lastResult) and history detail (currentHistoryItem) */
function exportSingleResult() {
  const data = getActiveResultData();
  if (!data) return;
  const { result, ad, vd, timestamp } = data;

  const headers = ['Timestamp', 'Verdict', 'Score', 'Retailer URL', 'Vendor URL', 'Summary',
    ...(result.fields || []).flatMap(f => [f.name + ' Status', f.name + ' Score', f.name + ' Finding'])
  ];
  const row = [
    timestamp, result.verdict, result.overallScore,
    ad.url || '', vd.url || '', result.summary || '',
    ...(result.fields || []).flatMap(f => [f.status || '', f.score ?? '', f.finding || ''])
  ].map(v => csvEscape(String(v)));

  const csv     = [headers.map(csvEscape).join(','), row.join(',')].join('\n');
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 16);
  downloadFile(csv, `listingqc-report-${dateStr}.csv`, 'text/csv');
}

// ── COPY CSV TO CLIPBOARD ──────────────────────────────────────────────────
async function copyCsvResult() {
  const data = getActiveResultData();
  if (!data) return;
  const { result, ad, vd, timestamp } = data;

  const headers = ['Timestamp', 'Verdict', 'Score', 'Retailer URL', 'Vendor URL', 'Summary',
    ...(result.fields || []).flatMap(f => [f.name + ' Status', f.name + ' Score', f.name + ' Finding'])
  ];
  const row = [
    timestamp, result.verdict, result.overallScore,
    ad.url || '', vd.url || '', result.summary || '',
    ...(result.fields || []).flatMap(f => [f.status || '', f.score ?? '', f.finding || ''])
  ].map(v => csvEscape(String(v)));

  const csv = [headers.map(csvEscape).join(','), row.join(',')].join('\n');

  const btn = document.getElementById('btn-copy-csv');
  try {
    await navigator.clipboard.writeText(csv);
    btn.textContent = '✓ Copied!';
    btn.style.background = '#10b981';
    btn.style.color = '#fff';
    btn.style.borderColor = '#059669';
  } catch (e) {
    btn.textContent = '✗ Failed';
    btn.style.background = '#ef4444';
    btn.style.color = '#fff';
  }
  setTimeout(() => {
    btn.textContent = '📄 Copy CSV';
    btn.style.background = '';
    btn.style.color = '';
    btn.style.borderColor = '';
  }, 2000);
}

// ── COPY RESULT (text format) ──────────────────────────────────────────────
function copyResult() {
  const data = getActiveResultData();
  if (!data) return;
  const { result, ad, vd, timestamp } = data;

  const lines = [
    `ListingQC Report — ${result.verdict} (${result.overallScore}/100)`,
    `Retailer: ${ad.url}`,
    `Vendor:   ${vd.url}`,
    `Date:     ${timestamp}`,
    '',
    result.summary,
    '',
    ...(result.fields || []).map(f => `${f.status} [${f.score}/${f.maxScore}] — ${f.name}\n  ${f.finding}`)
  ];

  navigator.clipboard.writeText(lines.join('\n')).then(() => {
    const btn = document.getElementById('btn-copy');
    btn.textContent = '✓ Copied!';
    setTimeout(() => { btn.textContent = '📋 Copy'; }, 1600);
  }).catch(() => alert('Copy failed. Please use Export CSV instead.'));
}

// ── ACTIVE RESULT DATA RESOLVER ─────────────────────────────────────────────
/** Returns the correct result data regardless of whether we're in fresh-run or history-detail mode */
function getActiveResultData() {
  if (currentHistoryItem) {
    const h = currentHistoryItem;
    return {
      result: {
        verdict: h.verdict, overallScore: h.score,
        summary: h.summary || '', fields: h.fields || []
      },
      ad: { url: h.amazonUrl || '', title: h.amazonTitle || '' },
      vd: { url: h.vendorUrl || '', title: h.vendorTitle || '' },
      timestamp: h.timestamp || ''
    };
  }
  if (!lastResult) return null;
  return {
    result:    lastResult.result,
    ad:        lastResult.amazonData,
    vd:        lastResult.vendorData,
    timestamp: lastResult.timestamp || ''
  };
}

// ── HISTORY MANAGEMENT ─────────────────────────────────────────────────────
async function clearHistory() {
  if (!confirm('Delete all stored QC history? This cannot be undone.')) return;
  await new Promise(resolve => chrome.storage.local.remove(STORAGE_KEY_HIST, resolve));
  renderHistoryView();
}

// ── ERROR ──────────────────────────────────────────────────────────────────
function showError(msg) {
  document.getElementById('error-msg').textContent = msg;
}

// ── UTILITIES ──────────────────────────────────────────────────────────────
function csvEscape(val) {
  const str = String(val || '');
  return '"' + str.replace(/"/g, '""') + '"';
}

function downloadFile(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escAttr(str) {
  return String(str || '').replace(/"/g, '&quot;');
}
