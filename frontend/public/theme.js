// Applies the saved theme before the app loads, so the page does not flash the wrong colors.
// It is a file rather than an inline script so the Content-Security-Policy can allow only 'self'.
(function () {
  try {
    var theme = localStorage.getItem('theme');
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system') theme = 'light';
    var isDark =
      theme === 'dark' ||
      (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', isDark);
  } catch (e) {
    document.documentElement.classList.remove('dark');
  }
})();
