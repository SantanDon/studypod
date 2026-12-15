(() => {
  try {
    const stored = localStorage.getItem('theme');
    const resolved = stored === 'dark'
      ? 'dark'
      : stored === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(resolved);
  } catch {
    document.documentElement.classList.add('light');
  }
})();
