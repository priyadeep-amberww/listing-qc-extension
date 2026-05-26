// content.js — Multi-platform product data extractor v3.0
// Supports: Amazon (US/UK/CA/DE/FR/JP/IN/AU/NL/SE/PL/SG), Walmart, and generic vendor e-commerce sites
// GRAND FIX: resolveUrl, isPlaceholder, sequential selectors, unified getImgSrc, correct priority order

// ── IDEMPOTENCY GUARD ──────────────────────────────────────────────────────
// Prevents double-injection from manifest content_scripts + manual executeScript
if (typeof window.__listingqc_loaded !== 'undefined') {
  // Already loaded — just ensure the message listener is live and exit
} else {
  window.__listingqc_loaded = true;

// ── PLATFORM DETECTION ─────────────────────────────────────────────────────
function getPlatform(url) {
  if (/amazon\.(com|co\.uk|ca|de|fr|es|it|co\.jp|in|com\.au|nl|se|pl|sg)(\/|$)/.test(url)) return 'amazon';
  if (/walmart\.com/.test(url)) return 'walmart';
  return 'vendor';
}

// ── ENTRY POINT ────────────────────────────────────────────────────────────
function extractPageData() {
  const url = window.location.href || document.URL || '';
  const platform = getPlatform(url);
  switch (platform) {
    case 'amazon':  return extractAmazon(url);
    case 'walmart': return extractWalmart(url);
    default:        return extractGeneric(url);
  }
}

// ── SHARED HELPERS ─────────────────────────────────────────────────────────
const get    = (sel) => document.querySelector(sel)?.innerText?.trim() || '';
const getAll = (sel) => [...document.querySelectorAll(sel)].map(el => el.innerText.trim()).filter(Boolean);

/**
 * Resolves any URL to a fully qualified absolute URL using the page's origin.
 * Handles: relative paths (/img/prod.jpg), protocol-relative (//cdn.shopify.com/...),
 * and already-absolute URLs (https://...).
 */
function resolveUrl(url) {
  if (!url) return '';
  const trimmed = String(url).trim();
  if (!trimmed) return '';
  try {
    // new URL() handles all cases: absolute, protocol-relative, relative
    return new URL(trimmed, window.location.href).href;
  } catch (e) {
    return trimmed; // Return as-is if parsing fails
  }
}

/**
 * Detects lazy-load placeholders, transparent pixels, and loading spinners.
 * Returns true if the URL should be skipped in favour of a better source.
 */
function isPlaceholder(url) {
  if (!url) return true;
  const s = String(url).trim().toLowerCase();

  // Very short base64 data URLs are always 1×1 pixel placeholders
  if (s.startsWith('data:image/') && s.length < 300) return true;

  return (
    s.includes('transparent-pixel') ||
    s.includes('blank.gif')         ||
    s.includes('pixel.gif')         ||
    s.includes('spacer.gif')        ||
    s.includes('placeholder')       ||
    s.includes('transparent.gif')   ||
    s.includes('cleardot.gif')      ||
    s.includes('loading.gif')       ||
    s.includes('spinner')           ||
    s.includes('noimage')           ||
    s.includes('no-image')          ||
    s.includes('default.jpg')       ||
    s.includes('default.png')       ||
    s.includes('missing')           ||
    // Amazon-specific lazy-load pixel
    s.includes('transparent-pixel._v1_')
  );
}

/**
 * Universal high-resolution image extractor for a DOM element.
 * Checks high-res data attributes FIRST (before src) to bypass lazy-load placeholders.
 * All returned URLs are resolved to absolute.
 */
function getImgSrc(el) {
  if (!el) return '';

  // Priority order: high-res / zoom attrs first, standard src last
  const attrsToCheck = [
    'data-old-hires',       // Amazon high-res
    'data-zoom-image',      // Magento, many generic sites
    'data-large-image',     // Various platforms
    'data-hi-res-src',      // Various platforms
    'data-full-size-src',   // Some custom platforms
    'data-original',        // LazyLoad.js
    'data-lazy-src',        // WP LazyLoad plugins
    'data-src',             // Intersection Observer lazy loaders
    'data-origin-src',      // Some Shopify themes
  ];

  for (const attr of attrsToCheck) {
    const val = el.getAttribute(attr);
    if (val && !isPlaceholder(val)) return resolveUrl(val);
  }

  // Fall back to src — but still skip placeholders
  if (el.src && !isPlaceholder(el.src)) return resolveUrl(el.src);

  // Last resort: return whatever src is (even if placeholder) so we're not empty
  return el.src ? resolveUrl(el.src) : '';
}

// ── JSON-LD PARSER ─────────────────────────────────────────────────────────
function getJsonLD() {
  const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
  for (const s of scripts) {
    try {
      const data = JSON.parse(s.textContent);
      const candidates = Array.isArray(data) ? data : [data];
      for (const item of candidates) {
        const type = item['@type'];
        if (type === 'Product' || (Array.isArray(type) && type.includes('Product'))) {
          return item;
        }
        if (item['@graph']) {
          for (const node of item['@graph']) {
            if (node['@type'] === 'Product') return node;
          }
        }
      }
    } catch (e) { /* malformed JSON-LD, skip */ }
  }
  return null;
}

// ── MPN / MODEL NUMBER EXTRACTOR ───────────────────────────────────────────
function extractMPN(jsonLd) {
  // 1. JSON-LD (highest reliability — explicit structured data)
  if (jsonLd) {
    if (jsonLd.mpn)    return cleanStr(jsonLd.mpn);
    if (jsonLd.sku)    return cleanStr(jsonLd.sku);
    if (jsonLd.gtin13) return cleanStr(jsonLd.gtin13);
    if (jsonLd.gtin12) return cleanStr(jsonLd.gtin12);
    if (jsonLd.gtin8)  return cleanStr(jsonLd.gtin8);
    if (jsonLd.gtin)   return cleanStr(jsonLd.gtin);
  }

  // 2. Meta tags
  const metaSels = [
    'meta[property="product:mfr_part_no"]',
    'meta[itemprop="mpn"]',
    'meta[name="mpn"]',
    'meta[property="og:mpn"]',
    'meta[name="model_number"]',
  ];
  for (const sel of metaSels) {
    const val = document.querySelector(sel)?.content?.trim();
    if (val) return val;
  }

  // 3. itemprop attributes
  const itempropEl = document.querySelector('[itemprop="mpn"], [itemprop="sku"], [itemprop="productID"]');
  if (itempropEl) {
    const v = (itempropEl.content || itempropEl.innerText || '').trim();
    if (v) return v;
  }

  // 4. Spec/detail table rows — scan for MPN-related labels
  const mpnLabels = [
    'model number', 'item model number', 'mpn', 'manufacturer part number',
    'part number', 'model #', 'model no', 'mfr. part #', 'manufacturer model',
    'product code', 'item no', 'product number', 'upc', 'gtin'
  ];

  // Check <tr> rows using a TARGETED lookup — not the last split segment
  const rows = [...document.querySelectorAll('tr')];
  for (const row of rows) {
    const cells = [...row.querySelectorAll('td, th')];
    if (cells.length >= 2) {
      const labelText = cells[0].innerText?.toLowerCase() || '';
      if (mpnLabels.some(label => labelText.includes(label))) {
        const val = cells[1].innerText?.trim();
        if (val && val.length < 80 && val.toLowerCase() !== 'n/a' && val !== '-') return val;
      }
    }
  }

  // 5. dt/dd pairs (definition lists)
  const dts = [...document.querySelectorAll('dt')];
  for (const dt of dts) {
    const text = dt.innerText?.toLowerCase() || '';
    if (mpnLabels.some(label => text.includes(label))) {
      const dd = dt.nextElementSibling;
      if (dd?.tagName === 'DD') {
        const val = dd.innerText?.trim();
        if (val && val.length < 80 && val.toLowerCase() !== 'n/a' && val !== '-') return val;
      }
    }
  }

  return '';
}

function cleanStr(val) {
  if (typeof val !== 'string') return String(val || '').trim();
  return val.trim();
}

// ── AMAZON EXTRACTOR ───────────────────────────────────────────────────────
function extractAmazon(url) {
  const title = get('#productTitle') || get('h1');
  const brand  = get('#bylineInfo, #brand, .po-brand .po-break-word') || '';

  // ── Main Image
  // FIX: Use sequential getElementById / querySelector OR-chain (not comma-selector)
  // so that specific product IDs are evaluated FIRST before generic class selectors.
  // This prevents sponsored product images higher in the DOM from being returned first.
  const mainImgEl =
    document.getElementById('landingImage') ||
    document.getElementById('imgBlkFront') ||
    document.getElementById('ebooksImgBlkFront') ||
    document.getElementById('main-image') ||
    document.querySelector('#imgTagWrapperId img') ||
    document.querySelector('#main-image-container img') ||
    document.querySelector('.imgTagWrapper img') ||
    document.querySelector('[data-action="main-image-click"] img') ||
    document.querySelector('#imageBlock img') ||
    document.querySelector('#rwImages img') ||
    // Only fall through to generic .a-dynamic-image as absolute last resort
    document.querySelector('.a-dynamic-image[data-a-dynamic-image]') ||
    document.querySelector('.a-dynamic-image');

  // FIX: Now use the unified getImgSrc() — checks high-res attrs first
  let mainImageSrc = mainImgEl ? getImgSrc(mainImgEl) : '';

  // Amazon also stores a JSON map of {url: [width, height]} in data-a-dynamic-image.
  // If getImgSrc returned a placeholder or nothing, parse this map and pick largest.
  if ((!mainImageSrc || isPlaceholder(mainImageSrc)) && mainImgEl) {
    const dynRaw = mainImgEl.getAttribute('data-a-dynamic-image');
    if (dynRaw) {
      try {
        const dynObj = JSON.parse(dynRaw);
        const urls = Object.keys(dynObj);
        const best = urls
          .filter(u => !isPlaceholder(u))
          .sort((a, b) => (dynObj[b][0] || 0) - (dynObj[a][0] || 0))[0];
        if (best) mainImageSrc = resolveUrl(best);
      } catch (e) { /* ignore malformed JSON */ }
    }
  }

  // FIX: SEO meta tag fallbacks (Amazon always has these and they are fully rendered)
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    mainImageSrc =
      resolveUrl(document.querySelector('meta[property="og:image"]')?.content || '') ||
      resolveUrl(document.querySelector('meta[name="twitter:image"]')?.content || '') ||
      resolveUrl(document.querySelector('link[rel="image_src"]')?.href || '');
  }

  const mainImageAlt = mainImgEl?.alt || '';
  const totalImages  = document.querySelectorAll('#altImages img, #imageBlock img').length;

  // ── Bullet points
  // FIX: Deduplicated — use only .a-list-item to avoid double-counting spans
  // that match both .a-list-item AND :not(.aok-hidden) simultaneously
  const bulletEls = [...document.querySelectorAll('#feature-bullets li span.a-list-item')];
  const bullets = [...new Set(bulletEls.map(el => el.innerText.trim()).filter(Boolean))].join('\n');

  // ── Description
  const description = get('#productDescription p') || get('#productDescription') || get('#aplus') || '';

  // ── Specs table
  const specRows = [...document.querySelectorAll(
    '#productDetails_techSpec_section_1 tr, ' +
    '#productDetails_detailBullets_sections1 tr, ' +
    '#detailBullets_feature_div li, ' +
    '.a-keyvalue tr'
  )];
  const specs = specRows
    .map(row => [...row.querySelectorAll('td, th, span.a-text-bold, span:not(.a-text-bold)')]
      .map(c => c.innerText.trim()).filter(Boolean).join(': '))
    .filter(s => s && s.length > 2 && !s.includes('›'))
    .slice(0, 20)
    .join('\n');

  const jsonLd = getJsonLD();
  const mpn    = extractMPN(jsonLd);

  return {
    title, brand, mpn,
    mainImageSrc, mainImageAlt,
    imageSummary: `Total images: ${totalImages}`,
    bullets:     bullets.substring(0, 600),
    description: description.substring(0, 500),
    specs:       specs.substring(0, 350),
    url,
    source: 'amazon'
  };
}

// ── WALMART EXTRACTOR ──────────────────────────────────────────────────────
function extractWalmart(url) {
  const jsonLd = getJsonLD();

  const title = jsonLd?.name
    || get('[itemprop="name"]')
    || get('h1[class*="prod-ProductTitle"], h1[class*="f3"], h1')
    || document.title.split(' - ')[0]
    || '';

  const brand = jsonLd?.brand?.name
    || get('[itemprop="brand"] span, [class*="brand-name"], [class*="BrandName"]')
    || '';

  // ── Main image
  // FIX: Sequential OR-chain like Amazon + apply getImgSrc (unified, high-res attrs first)
  const mainImgEl =
    document.querySelector('[data-testid="hero-image"] img') ||
    document.querySelector('[data-testid="media-thumbnail-0"] img') ||
    document.querySelector('.hover-zoom-hero-image') ||
    document.querySelector('[data-testid="product-image"] img') ||
    document.querySelector('.prod-hero-image img') ||
    document.querySelector('div[class*="ProductDetailMainImg"] img') ||
    document.querySelector('picture.ProductPhoto img');

  let mainImageSrc = mainImgEl ? getImgSrc(mainImgEl) : '';

  // FIX: Fallbacks in correct priority — og:image is last resort, not first
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    const ldImg = jsonLd?.image;
    mainImageSrc = resolveUrl(
      Array.isArray(ldImg) ? (ldImg[0]?.url || ldImg[0]) : (ldImg?.url || ldImg || '')
    );
  }
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    mainImageSrc = resolveUrl(document.querySelector('meta[property="og:image"]')?.content || '');
  }

  const mainImageAlt = mainImgEl?.alt || title || '';
  const totalImages  = document.querySelectorAll('[data-testid*="thumbnail"] img, [class*="thumbnail"] img').length;

  const bullets = getAll(
    '.about-desc li, ' +
    '[data-testid="product-key-feature"] li, ' +
    '[class*="about-desc"] li, ' +
    '[class*="KeyFeature"] li, ' +
    '.prod-keyFeature li'
  ).join('\n') || getAll('[class*="feature"] li, [class*="Feature"] li').join('\n');

  const description = jsonLd?.description
    || get('[itemprop="description"], [data-testid="product-description"], [class*="ProductDescription"], .about-desc p')
    || document.querySelector('meta[name="description"]')?.content
    || '';

  const specRows = [...document.querySelectorAll(
    '[data-testid="specification-section"] tr, ' +
    '[class*="specifications"] tr, ' +
    '[class*="Specification"] tr, ' +
    '.prod-table tr, ' +
    'table[class*="spec"] tr'
  )];
  const specs = specRows
    .map(row => [...row.querySelectorAll('td, th')].map(c => c.innerText.trim()).filter(Boolean).join(': '))
    .filter(s => s && s.length > 2)
    .slice(0, 20)
    .join('\n');

  const mpn = extractMPN(jsonLd);

  return {
    title, brand, mpn,
    mainImageSrc, mainImageAlt,
    imageSummary: `Total images: ${totalImages}`,
    bullets:     bullets.substring(0, 600),
    description: description.substring(0, 500),
    specs:       specs.substring(0, 350),
    url,
    source: 'walmart'
  };
}

// ── GENERIC VENDOR EXTRACTOR ───────────────────────────────────────────────
function extractGeneric(url) {
  const jsonLd = getJsonLD();

  // --- Title ---
  const title = jsonLd?.name
    || document.querySelector('meta[property="og:title"]')?.content
    || get('h1')
    || get('[class*="product-title"], [class*="ProductTitle"], [class*="product_title"]')
    || get('[itemprop="name"]')
    || document.title.split(/[-|]/)[0].trim()
    || '';

  // --- Brand ---
  const brand = (jsonLd?.brand ? (typeof jsonLd.brand === 'string' ? jsonLd.brand : jsonLd.brand.name) : '')
    || get('[itemprop="brand"], [class*="brand-name"], [class*="BrandName"], .brand')
    || '';

  // --- Main Image ---
  // FIX: Priority is now DOM element FIRST, then JSON-LD, then og:image as LAST resort.
  // og:image is often a generic brand banner, not the specific product image.
  const mainImgEl = document.querySelector(
    // WooCommerce
    '.woocommerce-product-gallery__image img, ' +
    '.woocommerce-product-gallery .wp-post-image, ' +
    // Shopify
    '.product-featured-media img, .product__media img, .product-single__photo img, ' +
    '.product-image-container img, [data-product-featured-image], ' +
    // BigCommerce
    '#product-main-image img, .productView-image img, ' +
    // Magento
    '.fotorama__img, .gallery-placeholder img, .product-image-photo, ' +
    // Generic high-confidence selectors
    '#product-image img, .product-img img, .product-photo img, ' +
    '.main-product-image img, [class*="main-image"] img, ' +
    '[class*="hero-image"] img, img[itemprop="image"], ' +
    '[class*="gallery"] img:first-of-type'
  );

  // FIX: DOM element image checked first via unified getImgSrc
  let mainImageSrc = mainImgEl ? getImgSrc(mainImgEl) : '';

  // FIX: JSON-LD image as secondary fallback
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    const ldImage = jsonLd?.image;
    if (ldImage) {
      const ldUrl = Array.isArray(ldImage)
        ? (ldImage[0]?.url || ldImage[0])
        : (ldImage?.url || ldImage);
      const resolved = resolveUrl(String(ldUrl || ''));
      if (resolved && !isPlaceholder(resolved)) mainImageSrc = resolved;
    }
  }

  // FIX: og:image is now LAST resort (not first) — it's often a brand banner
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    const ogImg = document.querySelector('meta[property="og:image"]')?.content;
    if (ogImg) {
      const resolved = resolveUrl(ogImg);
      if (!isPlaceholder(resolved)) mainImageSrc = resolved;
    }
  }

  // FIX: Removed the dangerous img[src*="product"] fallback that could grab nav/header images.
  // Instead, try twitter:image as a final clean fallback
  if (!mainImageSrc || isPlaceholder(mainImageSrc)) {
    mainImageSrc = resolveUrl(document.querySelector('meta[name="twitter:image"]')?.content || '');
  }

  const mainImageAlt = mainImgEl?.alt || title || '';
  const totalImages  = document.querySelectorAll(
    '[class*="gallery"] img, [class*="Gallery"] img, ' +
    '[class*="thumbnail"] img, [class*="product"] img'
  ).length;

  // --- Bullets ---
  const bullets = getAll(
    '.product-features li, .features li, [class*="feature"] li, ' +
    '[class*="bullet"] li, [class*="key-point"] li, ' +
    '[itemprop="description"] li, ul[class*="list"] li'
  ).join('\n')
    || (jsonLd?.description ? '' : getAll('ul li').slice(0, 12).join('\n'));

  // --- Description ---
  const ogDesc = document.querySelector('meta[property="og:description"], meta[name="description"]')?.content || '';
  const description = jsonLd?.description
    || get('[itemprop="description"]')
    || get('.product-description, [class*="product-description"], [class*="ProductDescription"]')
    || get('.description, #description, #product-description')
    || get('.product-details, [class*="product-detail"]')
    || ogDesc
    || '';

  // --- Specs ---
  const specRows = [...document.querySelectorAll(
    'table tr, ' +
    '[class*="spec"] tr, [class*="Spec"] tr, ' +
    '.attributes tr, .product-attributes tr, ' +
    'dl dt, .spec-row'
  )];
  const specs = specRows
    .slice(0, 25)
    .map(row => row.innerText?.trim())
    .filter(s => s && s.length > 2 && s.length < 200)
    .join('\n');

  // --- Fallback Text --- (only when bullets + description are both empty)
  const mainContentEl = document.querySelector('main, #main, .main-content, article, [class*="product-content"], [role="main"]');
  const mainText = mainContentEl
    ? mainContentEl.innerText.replace(/\s+/g, ' ').trim().substring(0, 1200)
    : '';

  const mpn = extractMPN(jsonLd);

  return {
    title, brand, mpn,
    mainImageSrc, mainImageAlt,
    imageSummary: `Total images: ${totalImages}`,
    bullets:     bullets.substring(0, 600),
    description: description.substring(0, 500),
    specs:       specs.substring(0, 350),
    mainText: (bullets || description) ? '' : mainText,
    url,
    source: 'vendor'
  };
}

// ── MESSAGE LISTENER ───────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'extractData') {
    try {
      sendResponse({ success: true, data: extractPageData() });
    } catch (e) {
      sendResponse({ success: false, error: e.message });
    }
  }
  return true;
});

} // end idempotency guard
