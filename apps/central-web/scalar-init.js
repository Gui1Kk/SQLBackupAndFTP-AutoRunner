const root = document.querySelector('#scalar-reference');
let theme;
try { theme = localStorage.getItem('autorunner-theme'); } catch {}
const darkMode = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.dataset.theme = darkMode ? 'dark' : 'light';
if (globalThis.Scalar?.createApiReference) {
  root.replaceChildren();
  globalThis.Scalar.createApiReference(root, {
    url: '/docs/json',
    darkMode,
    hideClientButton: false,
    withDefaultFonts: false,
    telemetry: false,
    persistAuth: false,
  });
} else {
  root.textContent = 'A referência interativa está indisponível. Consulte o contrato OpenAPI no link acima.';
}
