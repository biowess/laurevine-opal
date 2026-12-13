// Runs before first paint (classic script) so the window never flashes the wrong theme.
(function () {
  var mode = 'system';
  try { mode = JSON.parse(localStorage.getItem('opal.theme')) || 'system'; } catch (e) {}
  var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  try {
    var settings = JSON.parse(localStorage.getItem('opal.settings') || '{}');
    if (settings.reduceMotion) document.documentElement.setAttribute('data-reduce-motion', 'true');
    if (settings.highContrast) document.documentElement.setAttribute('data-high-contrast', 'true');
  } catch (e) {}
  if (window.opal && window.opal.dev) document.documentElement.setAttribute('data-dev', '');
})();
