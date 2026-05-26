// popup.js

const STORAGE_KEY = 'listingqc_apikey';

let amazonData = null;
let vendorData = null;
let lastResult = null;

// ── INIT ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('btn-save-key').addEventListener('click', saveKey);
  document.getElementById('btn-clear-all').addEventListener('click', clearAll);
  document.getElementById('btn-settings').addEventListener('click', () => showView('settings'));
  document.getElementById('btn-capture-amazon').addEventListener('click', () => capture('amazon'));
  document.getElementById('btn-capture-vendor').addEventListener('click', () => capture('vendor'));
  document.getElementById('recapture-amazon').addEventListener('click', () => recapture('amazon'));
  document.getElementById('recapture-vendor').addEventListener('click', () => recapture('vendor'));
  document.getElementById('btn-compare').addEventListener('click', compare);
  document.getElementById('btn-reset-main').addEventListener('click', resetCaptures);
  document.getElementById('btn-export').addEventListener('click', exportResult);
  document.getElementById('btn-copy').addEventListener('click', copyResult);
  document.getElementById('btn-new').addEventListener('click', resetCaptures);
  document.getElementById('btn-back-error').addEventListener('click', () => showView('main'));

  document.getElementById('api-key-input').addEventListener('input', function() {
    const hint = document.getElementById('key-hint');
    const v = this.value.trim();
    if (!v) { hint.textContent = ''; return; }
    if (v.startsWith('sk-ant-')) { hint.textContent = '✓ Key format looks good'; hint.style.color = '#059669'; }
    else { hint.textContent = '⚠ Should start with sk-ant-'; hint.style.color = '#d97706'; }
  });

  const saved = tryLS('get');
  if (saved && saved.startsWith('sk-ant-')) {
    document.getElementById('api-key-input').value = saved;
    showView('main');
    loadState();
  } else {
    showView('settings');
  }
});

function tryLS(action, value) {
  try {
    if (action === 'get') return localStorage.getItem(STORAGE_KEY) || '';
    if (action === 'set') { localStorage.setItem(STORAGE_KEY, value); return true; }
    if (action === 'remove') { localStorage.removeItem(STORAGE_KEY); return true; }
  } catch(e) { return ''; }
}

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  const el = document.getElementById('view-' + name);
  if (el) el.classList.add('active');
}

function saveKey() {
  const key = document.getElementById('api-key-input').value.trim();
  if (!key) { alert('Please paste your API key first.'); return; }
  if (!key.startsWith('sk-ant-')) { alert('Key should start with sk-ant-'); return; }
  tryLS('set', key);
  try { chrome.storage.local.set({ [STORAGE_KEY]: key }); } catch(e) {}
  const btn = document.getElementById('btn-save-key');
  btn.textContent = '✓ Saved!';
  btn.style.background = '#059669';
  setTimeout(() => { btn.textContent = 'Save Key & Continue →'; btn.style.background = ''; showView('main'); loadState(); }, 600);
}

function clearAll() {
  tryLS('remove');
  try { chrome.storage.local.clear(); } catch(e) {}
  amazonData = null; vendorData = null; lastResult = null;
  document.getElementById('api-key-input').value = '';
  document.getElementById('key-hint').textContent = '';
  showView('settings');
}

function getKey() { return tryLS('get') || document.getElementById('api-key-input').value.trim(); }

function loadState() {
  try {
    chrome.storage.local.get(['qc_amazon','qc_vendor'], (result) => {
      if (!result) return;
      if (result.qc_amazon) {
        amazonData = result.qc_amazon;
        renderCaptured('amazon', amazonData);
        document.getElementById('btn-capture-vendor').disabled = false;
      }
      if (result.qc_vendor) { vendorData = result.qc_vendor; renderCaptured('vendor', vendorData); }
      updateCompareBtn();
    });
  } catch(e) {}
}

function saveState() {
  try { chrome.storage.local.set({ qc_amazon: amazonData, qc_vendor: vendorData }); } catch(e) {}
}

async function capture(type) {
  const btn = document.getElementById('btn-capture-' + type);
  const orig = btn.textContent;
  btn.textContent = '⏳ Capturing...';
  btn.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab found.');
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }); } catch(e) {}
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Page did not respond. Try refreshing the page.')), 5000);
      chrome.tabs.sendMessage(tab.id, { action: 'extractData' }, (result) => {
        clearTimeout(timeout);
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(result);
      });
    });
    if (!response || !response.success) throw new Error((response && response.error) || 'No data returned');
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
  } catch(e) {
    btn.textContent = orig;
    btn.disabled = false;
    showError('Capture failed: ' + e.message);
  }
}

function renderCaptured(type, data) {
  document.getElementById('step-' + type).classList.add('captured');
  const url = data.url || '';
  document.getElementById(type + '-url').textContent = url.length > 55 ? url.substring(0, 55) + '…' : url;
  const title = (data.title || '').substring(0, 60);
  document.getElementById(type + '-data').textContent = title ? '✓ ' + title : '✓ Data captured';
  document.getElementById('btn-capture-' + type).style.display = 'none';
  document.getElementById('recapture-' + type).style.display = 'inline';
}

function recapture(type) {
  document.getElementById('step-' + type).classList.remove('captured');
  document.getElementById(type + '-url').textContent = type === 'amazon' ? 'Navigate to an Amazon product page' : 'Navigate to the vendor product page';
  document.getElementById(type + '-data').textContent = '';
  const btn = document.getElementById('btn-capture-' + type);
  btn.style.display = 'block';
  btn.disabled = (type === 'vendor' && !amazonData);
  btn.textContent = type === 'amazon' ? '📋 Capture This Amazon Page' : '📋 Capture This Vendor Page';
  document.getElementById('recapture-' + type).style.display = 'none';
  if (type === 'amazon') amazonData = null; else vendorData = null;
  saveState(); updateCompareBtn();
}

function updateCompareBtn() {
  document.getElementById('btn-compare').disabled = !(amazonData && vendorData);
}

async function compare() {
  showView('loading');
  document.getElementById('loading-text').textContent = 'Analyzing listings...';
  document.getElementById('loading-step').textContent = 'QC analyst mode — may take 10–15 sec';

  try {
    const key = getKey();
    if (!key) throw new Error('No API key. Click ⚙ to add your key.');

    const prompt = `You are a senior QC analyst comparing an Amazon product listing against the vendor's official product page. Your job is to identify whether the listings match and flag any discrepancies that could cause customer confusion, returns, or compliance issues.

AMAZON LISTING (${amazonData.url}):
Title: ${(amazonData.title||'').substring(0,200)}
Main Image URL: ${amazonData.mainImageSrc || 'not found'}
Main Image Alt: ${amazonData.mainImageAlt || 'none'}
Bullet Points: ${(amazonData.bullets||'(not found)').substring(0,600)}
Description: ${(amazonData.description||'(not found)').substring(0,600)}
Specs: ${(amazonData.specs||'(not found)').substring(0,400)}

VENDOR LISTING (${vendorData.url}):
Title: ${(vendorData.title||'').substring(0,200)}
Main Image URL: ${vendorData.mainImageSrc || 'not found'}
Main Image Alt: ${vendorData.mainImageAlt || 'none'}
Bullet Points / Features: ${(vendorData.bullets||vendorData.mainText||'(not found)').substring(0,600)}
Description: ${(vendorData.description||vendorData.mainText||'(not found)').substring(0,600)}
Specs: ${(vendorData.specs||'(not found)').substring(0,400)}

Write a QC report like a real analyst would. For each field below, give a clear PASS, FAIL, or FLAG verdict followed by 1-3 sentences explaining your finding. If something fails or is flagged, say specifically what the discrepancy is and what action needs to be taken.

Do NOT ignore price — skip it.
Focus on: Title, Main Image, Bullet Points/Features, Description, Dimensions/Specs, Quantity (single vs set).

Return ONLY valid JSON (no markdown fences):
{
  "verdict": "PASS | FAIL | NEEDS REVIEW",
  "overallScore": 75,
  "summary": "2-3 sentence executive summary a manager would read first.",
  "fields": [
    { "name": "Title", "status": "PASS|FAIL|FLAG", "finding": "Specific finding in plain English. If fail/flag, state exactly what is wrong and what action is needed." },
    { "name": "Main Image", "status": "PASS|FAIL|FLAG", "finding": "..." },
    { "name": "Bullet Points", "status": "PASS|FAIL|FLAG", "finding": "..." },
    { "name": "Description", "status": "PASS|FAIL|FLAG", "finding": "..." },
    { "name": "Dimensions & Specs", "status": "PASS|FAIL|FLAG", "finding": "..." },
    { "name": "Quantity / Set Size", "status": "PASS|FAIL|FLAG", "finding": "..." }
  ]
}`;

    document.getElementById('loading-step').textContent = 'Claude is writing the QC report...';

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1200,
        messages: [{ role: 'user', content: prompt }]
      })
    });

    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e?.error?.message || 'API error ' + res.status);
    }

    const data = await res.json();
    const text = data.content.map(i => i.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error('Could not parse response: ' + text.substring(0, 200));
    const result = JSON.parse(m[0]);

    lastResult = { result, amazonData, vendorData, timestamp: new Date().toISOString() };
    renderResults(result);
    showView('results');

  } catch(e) { showError(e.message); }
}

function renderResults(result) {
  const verdict = result.verdict || 'NEEDS REVIEW';
  const verdictColors = { 'PASS': '#059669', 'FAIL': '#dc2626', 'NEEDS REVIEW': '#d97706' };
  const verdictBg = { 'PASS': '#052e16', 'FAIL': '#1f0a0a', 'NEEDS REVIEW': '#1c1200' };
  const verdictBorder = { 'PASS': '#059669', 'FAIL': '#dc2626', 'NEEDS REVIEW': '#d97706' };
  const color = verdictColors[verdict] || '#d97706';

  // Verdict banner
  document.getElementById('verdict-banner').innerHTML = `
    <div style="background:${verdictBg[verdict]};border:1px solid ${verdictBorder[verdict]};border-radius:8px;padding:10px 14px;margin-bottom:12px;display:flex;align-items:center;gap:10px;">
      <div style="font-size:18px;font-weight:800;color:${color};font-family:monospace;flex-shrink:0;">${verdict}</div>
      <div style="font-size:11px;color:${color};opacity:0.8;">Score: ${result.overallScore}/100</div>
    </div>
    <div style="font-size:12px;color:#94a3b8;line-height:1.7;margin-bottom:14px;">${result.summary || ''}</div>
  `;

  // Image preview
  const imgHtml = (amazonData.mainImageSrc || vendorData.mainImageSrc) ? `
    <div style="display:flex;gap:8px;margin-bottom:14px;">
      <div style="flex:1;text-align:center;">
        <div style="font-size:10px;color:#64748b;font-family:monospace;margin-bottom:4px;">AMAZON</div>
        ${amazonData.mainImageSrc
          ? `<img src="${amazonData.mainImageSrc}" style="width:100%;max-height:90px;object-fit:contain;border-radius:4px;background:#1e1e2c;" onerror="this.parentElement.innerHTML='<div style=height:60px;background:#1e1e2c;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:10px;color:#475569>No image</div>'"/>`
          : '<div style="height:60px;background:#1e1e2c;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:10px;color:#475569;">No image</div>'}
      </div>
      <div style="flex:1;text-align:center;">
        <div style="font-size:10px;color:#64748b;font-family:monospace;margin-bottom:4px;">VENDOR</div>
        ${vendorData.mainImageSrc
          ? `<img src="${vendorData.mainImageSrc}" style="width:100%;max-height:90px;object-fit:contain;border-radius:4px;background:#1e1e2c;" onerror="this.parentElement.innerHTML='<div style=height:60px;background:#1e1e2c;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:10px;color:#475569>No image</div>'"/>`
          : '<div style="height:60px;background:#1e1e2c;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:10px;color:#475569;">No image</div>'}
      </div>
    </div>` : '';
  document.getElementById('image-preview').innerHTML = imgHtml;

  // Field findings
  const fields = result.fields || [];
  const statusConfig = {
    'PASS':  { icon: '✓', color: '#059669', bg: '#052e16', border: '#6ee7b7' },
    'FAIL':  { icon: '✗', color: '#dc2626', bg: '#1f0a0a', border: '#fca5a5' },
    'FLAG':  { icon: '⚠', color: '#d97706', bg: '#1c1200', border: '#fcd34d' },
  };

  document.getElementById('field-results').innerHTML = fields.map(f => {
    const s = statusConfig[f.status] || statusConfig['FLAG'];
    return `
      <div style="background:${s.bg};border:1px solid ${s.border};border-radius:7px;padding:10px 12px;margin-bottom:7px;">
        <div style="display:flex;align-items:center;gap:7px;margin-bottom:5px;">
          <span style="font-size:11px;font-weight:700;color:${s.color};font-family:monospace;">${s.icon} ${f.status}</span>
          <span style="font-size:12px;font-weight:600;color:#f1f5f9;">${f.name}</span>
        </div>
        <div style="font-size:11px;color:#94a3b8;line-height:1.6;">${f.finding || '—'}</div>
      </div>`;
  }).join('');
}

function exportResult() {
  if (!lastResult) return;
  const { result, amazonData, vendorData, timestamp } = lastResult;
  const esc = v => `"${String(v||'').replace(/"/g,'""')}"`;
  const headers = ['Timestamp','Verdict','Score','Amazon URL','Vendor URL','Summary',
    ...( result.fields||[] ).flatMap(f => [f.name+' Status', f.name+' Finding'])
  ];
  const row = [timestamp, result.verdict, result.overallScore, amazonData.url||'', vendorData.url||'', result.summary||'',
    ...( result.fields||[] ).flatMap(f => [f.status||'', f.finding||''])
  ];
  const csv = [headers.map(esc).join(','), row.map(esc).join(',')].join('\n');
  const blob = new Blob([csv], {type:'text/csv'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'listingqc-report.csv'; a.click();
  URL.revokeObjectURL(url);
}

function copyResult() {
  if (!lastResult) return;
  const { result, amazonData, vendorData, timestamp } = lastResult;
  const lines = [
    `ListingQC Report — ${result.verdict} (${result.overallScore}/100)`,
    `Amazon: ${amazonData.url}`,
    `Vendor: ${vendorData.url}`,
    `Date: ${timestamp}`,
    '',
    result.summary,
    '',
    ...(result.fields||[]).map(f => `${f.status} — ${f.name}\n${f.finding}`)
  ];
  navigator.clipboard.writeText(lines.join('\n')).then(() => {
    const btn = document.getElementById('btn-copy');
    btn.textContent = '✓ Copied!';
    setTimeout(() => btn.textContent = '📋 Copy', 1500);
  });
}

function showError(msg) {
  document.getElementById('error-msg').textContent = msg;
  showView('error');
}

function resetCaptures() {
  amazonData = null; vendorData = null; lastResult = null;
  try { chrome.storage.local.remove(['qc_amazon','qc_vendor']); } catch(e) {}
  ['amazon','vendor'].forEach(type => {
    document.getElementById('step-'+type).classList.remove('captured');
    document.getElementById(type+'-url').textContent = type === 'amazon' ? 'Navigate to an Amazon product page' : 'Navigate to the vendor product page';
    document.getElementById(type+'-data').textContent = '';
    const btn = document.getElementById('btn-capture-'+type);
    btn.style.display = 'block'; btn.disabled = (type === 'vendor');
    btn.textContent = type === 'amazon' ? '📋 Capture This Amazon Page' : '📋 Capture This Vendor Page';
    document.getElementById('recapture-'+type).style.display = 'none';
  });
  document.getElementById('btn-compare').disabled = true;
  showView('main');
}
