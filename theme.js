// theme.js — Light/Dark theme toggle for ListingQC
// Must be a separate file: Chrome MV3 CSP forbids inline <script> blocks.
(function () {
  const html = document.documentElement;
  const btn  = document.getElementById('btn-theme-toggle');
  if (!btn) return;

  // Restore saved preference, defaulting to light
  let theme = 'light';
  try { theme = localStorage.getItem('lqc_theme') || 'light'; } catch (e) {}
  html.setAttribute('data-theme', theme);

  btn.addEventListener('click', function () {
    theme = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', theme);
    try { localStorage.setItem('lqc_theme', theme); } catch (e) {}
  });
})();
