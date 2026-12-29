(() => {
  const root = document.documentElement;
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const theme = document.getElementById('theme');
  const dark = () => root.dataset.theme ? root.dataset.theme === 'dark' : scheme.matches;
  function update() {
    theme.title = dark() ? '切换到浅色' : '切换到深色';
    theme.setAttribute('aria-label', theme.title);
  }
  theme.hidden = false;
  theme.addEventListener('click', () => {
    root.dataset.theme = dark() ? 'light' : 'dark';
    try { localStorage.setItem('azi-theme', root.dataset.theme); } catch {}
    update();
  });
  scheme.addEventListener('change', update);
  update();

  // 先给首屏的截图演示留出绘制时间。接近开发进度时再加载 3D 模型，
  // 脚本或 WebGL 不可用时保留应用图标。
  const face = document.querySelector('.prod-face[data-model]');
  if (face && 'IntersectionObserver' in window) {
    const nearby = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      nearby.disconnect();
      const script = document.createElement('script');
      script.src = face.dataset.model;
      document.head.append(script);
    }, { rootMargin: '240px 0px' });
    nearby.observe(face);
  }

  // 无脚本时四组速查均可读。窄屏改用横排标签，保留相应的方向键操作。
  const group = document.querySelector('.topics');
  const tabs = [...group.querySelectorAll('button')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));
  const narrow = matchMedia('(max-width:900px)');
  const orient = () => group.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  group.setAttribute('role','tablist');
  group.setAttribute('aria-label','桌面功能');
  group.hidden = false;
  orient();
  narrow.addEventListener('change', orient);
  function activate(index) {
    tabs.forEach((tab,i) => {
      tab.setAttribute('aria-selected',i === index);
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
  }
  tabs.forEach((tab,i) => {
    tab.id = panels[i].id+'-tab';
    tab.setAttribute('role','tab');
    panels[i].setAttribute('role','tabpanel');
    panels[i].setAttribute('aria-labelledby',tab.id);
    panels[i].tabIndex = 0;
    tab.addEventListener('click', () => activate(i));
    tab.addEventListener('keydown',e => {
      const [prev,next] = narrow.matches ? ['ArrowLeft','ArrowRight'] : ['ArrowUp','ArrowDown'];
      let index;
      if (e.key === prev) index = (i + tabs.length - 1) % tabs.length;
      else if (e.key === next) index = (i + 1) % tabs.length;
      else if (e.key === 'Home') index = 0;
      else if (e.key === 'End') index = tabs.length - 1;
      else return;
      e.preventDefault();
      activate(index);
      tabs[index].focus();
    });
  });
  activate(0);
})();
