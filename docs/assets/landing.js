(() => {
  const root = document.documentElement;
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const button = document.getElementById('theme');
  const dark = () => root.dataset.theme ? root.dataset.theme === 'dark' : scheme.matches;
  function update() {
    button.setAttribute('aria-label', dark() ? '切换到浅色' : '切换到深色');
    document.querySelector('.window source').media = dark() ? 'all' : 'not all';
  }
  button.addEventListener('click', () => {
    root.dataset.theme = dark() ? 'light' : 'dark';
    try { localStorage.setItem('azi-theme', root.dataset.theme); } catch {}
    update();
  });
  scheme.addEventListener('change', update);
  update();
})();
