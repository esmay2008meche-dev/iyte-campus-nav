const $ = (id) => document.getElementById(id);

/** Türkçe karakter ve büyük/küçük harf duyarsız normalleştirme. */
export function fold(s) {
  return s.toLocaleLowerCase('tr')
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g')
    .replace(/ç/g, 'c').replace(/ö/g, 'o').replace(/ü/g, 'u')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim();
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Skor: küçük = daha iyi; null = eşleşme yok. */
function score(q, item) {
  const l = item.key;
  if (l.startsWith(q)) return 0;
  if (item.words.some((w) => w.startsWith(q))) return 1;
  if (l.includes(q)) return 2;
  if (q.length < 3) return null;
  let best = Infinity;
  for (const w of item.words) {
    best = Math.min(best, levenshtein(q, w), levenshtein(q, w.slice(0, q.length)) + 0.5);
  }
  best = Math.min(best, levenshtein(q, l.slice(0, q.length)) + 0.5);
  return best <= 2 ? 3 + best : null;
}

export function createUI() {
  let pois = [];
  let items = [];
  let gpsAvailable = false;
  let initial = { mode: 'gps', poi: null }; // mode: 'gps' | 'poi' | 'none'
  let final = null;
  let active = 'final';
  let cb = { change() {}, cancel() {}, follow() {}, reset() {} };
  let toastTimer = 0;

  // ---- Yükleme / izin / bildirim ----
  function setLoading(pct, loaded, total) {
    const bar = $('loading-bar'), txt = $('loading-text');
    if (pct === null) {
      bar.classList.add('indet');
      txt.textContent = `Kampüs haritası yükleniyor… ${(loaded / 1048576).toFixed(0)} MB`;
    } else {
      bar.classList.remove('indet');
      bar.style.width = pct + '%';
      txt.textContent = `Kampüs haritası yükleniyor… %${pct}`;
      $('loading-sub').textContent = `${(loaded / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB`;
    }
  }
  function loadingText(t) { $('loading-text').textContent = t; $('loading-bar').classList.add('indet'); }
  function loadingError(t) {
    $('loading-text').textContent = t;
    $('loading-bar').classList.remove('indet');
    $('loading-bar').style.width = '0';
    $('loading-sub').textContent = '';
  }
  function hideLoading() { $('loading').classList.add('hidden'); }

  function showPermission() {
    return new Promise((resolve) => {
      const el = $('perm');
      el.classList.remove('hidden');
      const done = (v) => { el.classList.add('hidden'); resolve(v); };
      $('perm-allow').onclick = () => done('allow');
      $('perm-skip').onclick = () => done('skip');
    });
  }

  function toast(msg, ms = 3500) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
  }
  function warn(msg) {
    const w = $('warn');
    if (!msg) { w.classList.add('hidden'); return; }
    w.textContent = msg;
    w.classList.remove('hidden');
  }

  // ---- Klavye: panel klavyenin üstünde kalsın ----
  const vv = window.visualViewport;
  function syncKeyboard() {
    if (!vv) return;
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', kb > 80 ? kb + 'px' : '0px');
  }
  if (vv) { vv.addEventListener('resize', syncKeyboard); vv.addEventListener('scroll', syncKeyboard); }
  $('search').addEventListener('blur', () => setTimeout(syncKeyboard, 150));

  // ---- Arama ----
  const search = $('search'), results = $('results');

  function matches(q) {
    const f = fold(q);
    if (!f) return items.slice(0, 6).map((i) => i.poi);
    return items
      .map((it) => ({ it, s: score(f, it) }))
      .filter((x) => x.s !== null)
      .sort((a, b) => a.s - b.s || a.it.poi.label.localeCompare(b.it.poi.label, 'tr'))
      .slice(0, 6)
      .map((x) => x.it.poi);
  }

  function renderResults() {
    const list = matches(search.value);
    results.innerHTML = '';
    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Sonuç bulunamadı';
      results.appendChild(li);
    }
    // Liste alanın ÜSTÜNE açılır: en iyi sonuç aşağıda (arama kutusuna yakın)
    for (const poi of list.slice().reverse()) {
      const li = document.createElement('li');
      li.textContent = poi.label;
      li.setAttribute('role', 'option');
      li.addEventListener('pointerdown', (e) => e.preventDefault());
      li.addEventListener('click', () => choose(poi));
      results.appendChild(li);
    }
    results.classList.remove('hidden');
  }
  function closeResults() { results.classList.add('hidden'); }

  const initialEmpty = () => initial.mode === 'none' || (initial.mode === 'gps' && !gpsAvailable);

  function autoActivate() {
    if (!final) active = 'final';
    else if (initialEmpty()) active = 'initial';
    renderBoxes();
  }

  search.addEventListener('focus', () => { renderResults(); });
  search.addEventListener('input', () => {
    if (search.value.length === 1) autoActivate();
    renderResults();
  });
  search.addEventListener('blur', () => setTimeout(closeResults, 120));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = matches(search.value)[0];
      if (first) choose(first);
    }
  });

  function choose(poi) {
    if (active === 'final') final = poi; else initial = { mode: 'poi', poi };
    search.value = '';
    search.blur();
    closeResults();
    // Sıradaki boş kutu aktif olsun (önce Final, sonra Initial)
    if (!final) active = 'final';
    else if (initialEmpty()) active = 'initial';
    renderBoxes();
    emit();
  }

  // ---- Kutular ----
  function initialText() {
    if (initial.mode === 'poi') return { t: initial.poi.label, ph: false, dot: 'green' };
    if (initial.mode === 'gps') {
      return gpsAvailable
        ? { t: 'Şu anki konumum', ph: false, dot: 'green' }
        : { t: 'Konumunuz alınamadı, başlangıç binasını seçin', ph: true, dot: 'gray' };
    }
    return { t: 'Başlangıç seçin', ph: true, dot: 'gray' };
  }

  function renderBoxes() {
    const it = initialText();
    $('txt-initial').textContent = it.t;
    $('txt-initial').classList.toggle('placeholder', it.ph);
    $('dot-initial').className = 'dot ' + it.dot;
    $('txt-final').textContent = final ? final.label : 'Hedef seçin';
    $('txt-final').classList.toggle('placeholder', !final);
    $('box-initial').classList.toggle('active', active === 'initial');
    $('box-final').classList.toggle('active', active === 'final');
    $('clr-initial').classList.toggle('hidden', initial.mode === 'none');
    $('clr-final').classList.toggle('hidden', !final);
    $('btn-usegps').classList.toggle('hidden', initial.mode === 'gps');
  }

  function activate(which) {
    active = which;
    renderBoxes();
    search.focus();
  }
  $('box-initial').addEventListener('click', (e) => { if (e.target.closest('.x')) return; activate('initial'); });
  $('box-final').addEventListener('click', (e) => { if (e.target.closest('.x')) return; activate('final'); });
  $('clr-initial').addEventListener('click', () => { initial = { mode: 'none', poi: null }; active = 'initial'; renderBoxes(); emit(); });
  $('clr-final').addEventListener('click', () => { final = null; active = 'final'; renderBoxes(); emit(); });
  $('btn-usegps').addEventListener('click', () => {
    initial = { mode: 'gps', poi: null };
    if (!gpsAvailable) toast('Konumunuz alınamadı, başlangıç binasını seçin');
    if (final) active = 'final';
    renderBoxes();
    emit();
  });
  $('btn-swap').addEventListener('click', () => {
    if (initial.mode !== 'poi' || !final) { toast('Yer değiştirmek için iki bina seçin'); return; }
    const t = initial.poi;
    initial = { mode: 'poi', poi: final };
    final = t;
    renderBoxes();
    emit();
  });

  function emit() { cb.change({ initial: { ...initial }, final }); }

  // ---- Bilgi şeridi / butonlar ----
  $('info-cancel').addEventListener('click', () => cb.cancel());
  $('btn-follow').addEventListener('click', () => cb.follow());
  $('btn-reset').addEventListener('click', () => cb.reset());

  renderBoxes();

  return {
    on(handlers) { cb = { ...cb, ...handlers }; },
    setLoading, loadingText, loadingError, hideLoading, showPermission, toast, warn,
    setPois(list) {
      pois = list;
      items = list.map((p) => ({ poi: p, key: fold(p.label), words: fold(p.label).split(' ').filter(Boolean) }));
    },
    setGpsAvailable(v) {
      if (gpsAvailable === v) return;
      gpsAvailable = v;
      if (!v && final && initial.mode === 'gps') active = 'initial';
      renderBoxes();
    },
    clearRoute() { final = null; active = 'final'; renderBoxes(); },
    setFinal(poi) { final = poi; renderBoxes(); emit(); },
    getState: () => ({ initial: { ...initial }, final }),
    setInfo(name, meta, arrived = false) {
      $('info').classList.remove('hidden');
      $('info').classList.toggle('arrived', arrived);
      $('info-name').textContent = name;
      $('info-meta').textContent = meta;
    },
    hideInfo() { $('info').classList.add('hidden'); },
    setFollow(on) { $('btn-follow').setAttribute('aria-pressed', on ? 'true' : 'false'); },
  };
}

