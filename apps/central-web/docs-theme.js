{
  let theme;
  let session;
  try {
    theme = localStorage.getItem('autorunner-theme');
    session = localStorage.getItem('autorunner-session');
  } catch {}
  const root = document.documentElement;
  // Light is the default and the last choice made in this browser wins, except on pages that lock
  // their theme (the API reference is always dark).
  if (!root.dataset.themeLock) root.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  // A browser that was signed in shows the panel right away while the session is confirmed.
  if (session === '1') root.dataset.session = 'restoring';
}
