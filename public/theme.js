// Runs before first paint so the page never flashes the wrong theme.
document.documentElement.dataset.theme = (() => {
  try { const t = localStorage.getItem('theme'); if (t === 'day' || t === 'night') return t; } catch {}
  return matchMedia('(prefers-color-scheme: light)').matches ? 'day' : 'night';
})();
