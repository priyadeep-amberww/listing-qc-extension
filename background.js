// background.js — Service Worker for ListingQC v3.0
// GRAND FIX: Updated User-Agent to Chrome 136, added Sec-Fetch headers, added 1-retry on timeout

// ── SIDE PANEL ──────────────────────────────────────────────────────────────
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setOptions({ enabled: true });
});

// ── MESSAGE HANDLER ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'fetchImageAsBase64') {
    fetchImageAsBase64(request.url)
      .then(result => sendResponse(result))
      .catch(e => sendResponse({ error: e.message }));
    return true; // Keep message channel open for async response
  }
});

// ── IMAGE FETCHER (CORS BYPASS) ─────────────────────────────────────────────
/**
 * Fetches an image URL from the service worker context (no CORS restrictions).
 * Converts the image to a base64 data URL for use with Claude Vision.
 * GRAND FIX: Updated User-Agent, added Sec-Fetch headers, 1-retry on timeout.
 */
async function fetchImageAsBase64(url, isRetry = false) {
  if (!url || typeof url !== 'string') {
    return { error: 'No URL provided' };
  }

  const trimmed = url.trim();

  // Only allow HTTP/HTTPS URLs for security
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return { error: 'Only HTTP/HTTPS URLs are supported' };
  }

  try {
    const controller = new AbortController();
    // FIX: Increased timeout to 12s (was 8s) — large vendor images often need more time
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    const response = await fetch(trimmed, {
      signal: controller.signal,
      headers: {
        // FIX: Updated to Chrome 136 (current as of 2026).
        // Old "Chrome/124" was flagged as suspicious by Amazon CloudFront and Shopify CDNs.
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        // Only request formats Claude can accept. Prefer JPEG/PNG/WebP.
        // Avoid requesting image/avif or image/svg+xml — Claude rejects them.
        'Accept': 'image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9',
        // FIX: Added Sec-Fetch-* headers — modern CDNs (Amazon, Shopify, Cloudflare)
        // require these to serve images without 403/redirect. Without them, the request
        // looks like a basic scraper and gets blocked.
        'Sec-Fetch-Dest': 'image',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Site': 'cross-site',
        'Cache-Control': 'no-cache',
      }
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      return { error: `HTTP ${response.status}: ${response.statusText}` };
    }

    const blob = await response.blob();

    // Reject images over 4MB to control token costs (increased from 3MB for high-res products)
    if (blob.size > 4 * 1024 * 1024) {
      return { error: 'Image too large (>4MB). Score will be based on URL metadata only.' };
    }

    // Validate it's actually an image MIME type
    if (blob.type && !blob.type.startsWith('image/')) {
      return { error: `Unexpected content type: ${blob.type}` };
    }

    const mediaType = blob.type && blob.type.startsWith('image/')
      ? blob.type
      : 'image/jpeg';

    // Claude Vision only accepts: image/jpeg, image/png, image/gif, image/webp
    const CLAUDE_ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    const rawType = (blob.type || '').toLowerCase().split(';')[0].trim();
    let finalBlob   = blob;
    let finalType   = CLAUDE_ALLOWED.includes(rawType) ? rawType : null;

    if (!finalType) {
      // Format is not supported by Claude (e.g. image/avif, image/svg+xml, image/webp+xml).
      // Re-encode to JPEG using OffscreenCanvas — available in service workers.
      try {
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx    = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        finalBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
        finalType = 'image/jpeg';
        bitmap.close();
      } catch (convErr) {
        // OffscreenCanvas unavailable or bitmap decode failed — skip this image
        return { error: `Unsupported image format (${rawType}) and conversion failed: ${convErr.message}` };
      }
    }

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        // Replace the data URL MIME type with the (possibly converted) finalType
        // so panel.js always receives a Claude-compatible media type.
        const raw = reader.result;
        const fixedDataUrl = raw.replace(
          /^data:[^;]+;base64,/,
          `data:${finalType};base64,`
        );
        resolve({ base64: fixedDataUrl, mediaType: finalType });
      };
      reader.onerror = () => resolve({ error: 'Failed to read image data' });
      reader.readAsDataURL(finalBlob);
    });

  } catch (e) {
    if (e.name === 'AbortError') {
      // FIX: 1-retry on timeout (with slightly longer window)
      if (!isRetry) {
        return fetchImageAsBase64(trimmed, true);
      }
      return { error: 'Image fetch timed out after retry. Proceeding without visual comparison.' };
    }
    return { error: e.message || 'Unknown fetch error' };
  }
}
