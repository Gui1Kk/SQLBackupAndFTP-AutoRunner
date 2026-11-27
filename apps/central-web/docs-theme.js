let theme;
let session;
try {
  theme = localStorage.getItem('autorunner-theme');
  session = localStorage.getItem('autorunner-session');
} catch {}
// Light is the default; the last choice made in this browser wins.
document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
// A browser that was signed in shows the panel right away while the session is confirmed.
if (session === '1') document.documentElement.dataset.session = 'restoring';
