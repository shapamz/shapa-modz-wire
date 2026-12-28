const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const state = {
  profiles: [],
  platform: localStorage.getItem('shapa-platform'),
  editing: null,
  activeConfig: null,
  loginKey: null,
  revealKey: false,
  expiresAt: null,
  role: null,
  drip: { connected: false }
};
const loginScreen = $('#login');
const app = $('#app');
const versionDialog = $('#version-dialog');
const configDialog = $('#config-dialog');
const editor = $('#editor');

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Ошибка ' + response.status);
  return data;
}

function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 3500);
}

async function copyText(value) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
  } else {
    const input = document.createElement('textarea');
    input.value = value;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.append(input);
    input.select();
    if (!document.execCommand('copy')) throw new Error('Не удалось скопировать');
    input.remove();
  }
}

function formatTimeLeft() {
  if (!state.expiresAt) return 'БЕЗ СРОКА';
  const remaining = new Date(state.expiresAt).getTime() - Date.now();
  if (remaining <= 0) return 'ИСТЁК';
  const days = Math.floor(remaining / 86400000);
  const hours = Math.floor((remaining % 86400000) / 3600000);
  const minutes = Math.floor((remaining % 3600000) / 60000);
  return days ? days + 'Д ' + hours + 'Ч' : hours + 'Ч ' + minutes + 'М';
}

function renderStatus(me) {
  state.expiresAt = me.expiresAt || null;
  $('#time-left').textContent = formatTimeLeft();
  $('#expires').textContent = state.expiresAt
    ? new Date(state.expiresAt).toLocaleString('ru-RU', { day: '2-digit', month: 'short', year: 'numeric' })
    : 'БЕЗ СРОКА';
  $('#activated').textContent = me.vpnEnabled ? 'VPN АКТИВЕН' : 'ПАНЕЛЬ АКТИВНА';
}

function renderKey() {
  $('#key-display').textContent = state.revealKey && state.loginKey ? state.loginKey : '••••••••••••';
  $('#show-key').setAttribute('aria-label', state.revealKey ? 'Скрыть ключ' : 'Показать ключ');
}

function showPage(name) {
  if (state.role === 'drip') name = 'features';
  $$('.page').forEach(page => page.classList.toggle('hidden', page.dataset.page !== name));
  $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.pageLink === name));
  if (name === 'account') loadSessions();
  if (name === 'features') loadDripState();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setPlatform(platform) {
  if (platform !== 'android' && platform !== 'ios') return;
  state.platform = platform;
  localStorage.setItem('shapa-platform', platform);
  $$('.platform').forEach(button => button.classList.toggle('active', button.dataset.platform === platform));
  renderProfiles();
  if (versionDialog.open) versionDialog.close();
}

function selectedProfile() {
  const platform = state.platform || 'android';
  return state.profiles.find(profile => profile.platform === platform && profile.name.startsWith('Free Fire'))
    || state.profiles.find(profile => (profile.platform || 'android') === platform);
}

function button(label, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.dataset.action = action;
  return element;
}

function renderProfiles() {
  const list = $('#profiles-list');
  list.replaceChildren();
  const profiles = state.profiles.filter(profile => (profile.platform || 'android') === (state.platform || 'android'));
  if (!profiles.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    const title = document.createElement('strong');
    title.textContent = 'Пока нет конфигов';
    const message = document.createElement('span');
    message.textContent = 'Добавьте ссылку VPN сервера для этой платформы.';
    empty.append(title, message);
    list.append(empty);
    return;
  }
  for (const profile of profiles) {
    const card = document.createElement('article');
    card.className = 'profile-card cut';
    card.dataset.id = profile.id;
    const icon = document.createElement('div');
    icon.className = 'profile-icon';
    icon.textContent = '◈';
    const main = document.createElement('div');
    main.className = 'profile-main';
    const title = document.createElement('strong');
    title.textContent = profile.name;
    const details = document.createElement('p');
    details.textContent = profile.uri.split('://')[0].toUpperCase()
      + ' · ' + (profile.platform === 'ios' ? 'iPhone' : 'Android')
      + ' · ' + (profile.packageId === 'com.dts.freefiremax' ? 'Free Fire MAX' : 'Free Fire');
    main.append(title, details);
    const actions = document.createElement('div');
    actions.className = 'profile-actions';
    actions.append(button('ПОДКЛЮЧИТЬ', 'install'), button('КОПИЯ', 'copy'), button('QR', 'qr'), button('ИЗМЕНИТЬ', 'edit'), button('⋯', 'more'));
    card.append(icon, main, actions);
    list.append(card);
  }
}

async function loadProfiles() {
  try {
    state.profiles = (await api('/api/profiles')).profiles;
    renderProfiles();
  } catch (error) {
    toast(error.message);
  }
}

async function loadSessions() {
  try {
    const sessions = (await api('/api/sessions')).sessions;
    $('#session-count').textContent = String(sessions.length);
    $('#device-count').textContent = String(sessions.length);
    const list = $('#session-list');
    list.replaceChildren();
    for (const session of sessions) {
      const card = document.createElement('article');
      card.className = 'session-card cut';
      const icon = document.createElement('div');
      icon.className = 'session-icon';
      icon.textContent = '▣';
      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = session.userAgent.includes('iPhone') ? 'Safari · iPhone'
        : session.userAgent.includes('Android') ? 'Браузер · Android' : 'Браузер';
      const detail = document.createElement('p');
      detail.textContent = 'Вход: ' + new Date(session.createdAt).toLocaleString('ru-RU');
      text.append(title, detail);
      card.append(icon, text);
      if (session.current) {
        const mark = document.createElement('mark');
        mark.textContent = 'ЭТО УСТРОЙСТВО';
        card.append(mark);
      }
      list.append(card);
    }
  } catch (error) {
    toast(error.message);
  }
}

const dripLabels = {
  aimbot: 'AIMBOT', aim_freeze: 'AIM FREEZE', ghost: 'GHOST',
  awm: 'AWM', moco: 'MOCO', blood_line: 'BLOOD LINE', skins: 'ЗАМЕНА СКИНОВ'
};
const dripFields = {
  aimbot: [['aimbot', 'Включить Aimbot']],
  aim_freeze: [['freeze_fire', 'Заморозка при стрельбе'], ['freeze_scope', 'Заморозка при прицеливании']],
  ghost: [['ghost', 'Ghost']]
};

function renderDrip() {
  const data = state.drip;
  $('#drip-disconnect').classList.toggle('hidden', state.role === 'drip');
  $('#drip-login-logout').classList.toggle('hidden', state.role !== 'drip');
  $('#drip-connect-form').classList.toggle('hidden', data.connected);
  $('#drip-connected').classList.toggle('hidden', !data.connected);
  $('#drip-feature-list').classList.toggle('hidden', !data.connected);
  $('#local-feature-demo').classList.toggle('hidden', data.connected);
  if (!data.connected) return;
  const expiry = new Date(data.me.expires_at);
  $('#drip-expiry').textContent = Number.isNaN(expiry.getTime())
    ? 'Ключ DripWire подключён'
    : 'Ключ DripWire действует до ' + expiry.toLocaleString('ru-RU');
  const select = $('#drip-variant');
  select.replaceChildren(new Option('Выберите платформу', ''));
  for (const variant of data.variants.variants || []) {
    select.add(new Option('Free Fire / ' + variant.platform + (variant.maintenance ? ' · недоступно' : ''), variant.id));
  }
  select.value = data.variants.selected || '';
  const link = data.config?.deep_link || '';
  $('#drip-open-happ').href = link.startsWith('happ://') ? link : '#';
  $('#drip-open-happ').classList.toggle('hidden', !link.startsWith('happ://'));
  $('#drip-copy-sub').disabled = !data.config?.sub_url;
  const list = $('#drip-feature-list');
  list.replaceChildren();
  const selected = data.variants.variants?.find(item => item.id === data.variants.selected);
  if (!selected) {
    const note = document.createElement('div');
    note.className = 'feature-note cut';
    note.textContent = 'Выберите Android или iPhone, чтобы увидеть доступные функции ключа.';
    list.append(note);
    return;
  }
  for (const [group, label] of Object.entries(dripLabels)) {
    const allowed = selected.allowed?.includes(group) && !selected.maintenance;
    const card = document.createElement('article');
    card.className = 'feature-card cut';
    const head = document.createElement('div');
    head.className = 'feature-head';
    const title = document.createElement('h2');
    title.textContent = label;
    const badge = document.createElement('span');
    badge.className = 'locked';
    badge.textContent = allowed ? 'DRIPWIRE' : 'НЕДОСТУПНО ПО КЛЮЧУ';
    head.append(title, badge);
    card.append(head);
    if (allowed) {
      for (const [field, fieldLabel] of dripFields[group] || []) {
        const row = document.createElement('div');
        row.className = 'drip-feature-row';
        const name = document.createElement('span');
        name.textContent = fieldLabel;
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.dataset.dripField = field;
        toggle.dataset.dripValue = data.features[field] ? '0' : '1';
        toggle.setAttribute('role', 'switch');
        toggle.setAttribute('aria-checked', String(Boolean(data.features[field])));
        toggle.className = 'drip-toggle' + (data.features[field] ? ' on' : '');
        toggle.textContent = data.features[field] ? 'ВКЛ' : 'ВЫКЛ';
        row.append(name, toggle);
        card.append(row);
      }
      if (group === 'aimbot') {
        const label = document.createElement('label');
        label.htmlFor = 'drip-aim-height';
        label.textContent = 'Высота прицела: ' + (data.features.aim_height ?? 90) + '%';
        const range = document.createElement('input');
        range.type = 'range';
        range.id = 'drip-aim-height';
        range.min = '40'; range.max = '90'; range.step = '1';
        range.value = String(data.features.aim_height ?? 90);
        card.append(label, range);
      }
    } else {
      const note = document.createElement('p');
      note.textContent = 'DripWire не разрешает эту группу для выбранной версии.';
      card.append(note);
    }
    list.append(card);
  }
}

async function loadDripState() {
  try {
    state.drip = await api('/api/drip/state');
    $('#drip-error').textContent = '';
  } catch (error) {
    $('#drip-error').textContent = error.message;
  }
  renderDrip();
}

async function updateDrip(path, method, input) {
  $('#drip-error').textContent = '';
  try {
    state.drip = await api(path, { method, body: JSON.stringify(input) });
    renderDrip();
    toast('Настройки DripWire сохранены');
  } catch (error) {
    $('#drip-error').textContent = error.message;
  }
}

async function showAuth(authorized, me = {}) {
  loginScreen.classList.toggle('hidden', authorized);
  app.classList.toggle('hidden', !authorized);
  state.role = authorized ? me.role : null;
  app.classList.toggle('drip-only', state.role === 'drip');
  if (!authorized) {
    state.drip = { connected: false };
    return;
  }
  if (state.role === 'drip') {
    showPage('features');
    return;
  }
  renderStatus(me);
  renderKey();
  showPage('home');
  await Promise.all([loadProfiles(), loadSessions()]);
  if (!state.platform && !versionDialog.open) versionDialog.showModal();
  else if (state.platform) setPlatform(state.platform);
}

function openConfig(profile) {
  if (!profile) {
    toast('Сначала создайте конфиг для выбранной платформы');
    return;
  }
  state.activeConfig = profile;
  $('#config-title').textContent = profile.name;
  $('#config-qr').src = '/api/profiles/' + profile.id + '/qr';
  $('#download-config').href = profile.subscriptionUrl;
  $('#download-config').download = 'shapa-wire-' + profile.platform + '.txt';
  configDialog.showModal();
}

function openEditor(profile = null) {
  state.editing = profile ? profile.id : null;
  $('#dialog-title').textContent = profile ? 'Изменить конфиг' : 'Новый конфиг';
  $('#name').value = profile ? profile.name : '';
  $('#uri').value = profile ? profile.uri : '';
  $('#platform').value = profile ? profile.platform : (state.platform || 'android');
  $('#packageId').value = profile ? profile.packageId : 'com.dts.freefireth';
  $('#form-error').textContent = '';
  updatePlatformHint();
  editor.showModal();
}

function updatePlatformHint() {
  const ios = $('#platform').value === 'ios';
  $('#game-field').classList.toggle('hidden', ios);
  $('#platform-hint').textContent = ios
    ? 'На iPhone подписка Happ направляет через VPN всё устройство.'
    : 'На Android через VPN направляется выбранная игра.';
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  $('#login-error').textContent = '';
  const key = $('#key').value;
  try {
    const result = await api('/api/login', { method: 'POST', body: JSON.stringify({ key }) });
    state.loginKey = result.role === 'admin' ? key : null;
    $('#key').value = '';
    await showAuth(true, await api('/api/me'));
  } catch (error) {
    $('#login-error').textContent = error.message;
  }
});

async function logout() {
  try {
    await api('/api/logout', { method: 'POST' });
    state.loginKey = null;
    state.revealKey = false;
    await showAuth(false);
  } catch (error) {
    toast(error.message);
  }
}
$('#logout').addEventListener('click', logout);
$('#drip-login-logout').addEventListener('click', logout);

$('#refresh-status').addEventListener('click', async () => {
  try {
    const [me, health] = await Promise.all([api('/api/me'), api('/api/health')]);
    renderStatus(me);
    await loadSessions();
    toast(health.ok ? 'Сервер работает' : 'Сервер не отвечает');
  } catch (error) {
    toast(error.message);
  }
});

$('#show-key').addEventListener('click', () => {
  if (!state.loginKey) return toast('Для просмотра ключа войдите повторно');
  state.revealKey = !state.revealKey;
  renderKey();
});
$('#copy-key').addEventListener('click', async () => {
  if (!state.loginKey) return toast('Для копирования ключа войдите повторно');
  try { await copyText(state.loginKey); toast('Ключ скопирован'); }
  catch (error) { toast(error.message); }
});

$$('[data-page-link]').forEach(button => button.addEventListener('click', () => showPage(button.dataset.pageLink)));
$$('[data-platform]').forEach(button => button.addEventListener('click', () => setPlatform(button.dataset.platform)));
$$('[data-version]').forEach(button => button.addEventListener('click', () => setPlatform(button.dataset.version)));
$('#version-open').addEventListener('click', () => versionDialog.showModal());
$('#close-version').addEventListener('click', () => versionDialog.close());
$('#install-config').addEventListener('click', () => openConfig(selectedProfile()));
$('#close-config').addEventListener('click', () => configDialog.close());
$('#copy-config').addEventListener('click', async () => {
  if (!state.activeConfig) return;
  try { await copyText(state.activeConfig.subscriptionUrl); toast('Ссылка скопирована'); }
  catch (error) { toast(error.message); }
});
$('#new-profile').addEventListener('click', () => openEditor());
$('#close-dialog').addEventListener('click', () => editor.close());
$('#platform').addEventListener('change', updatePlatformHint);

$('#drip-connect-form').addEventListener('submit', async event => {
  event.preventDefault();
  const key = $('#drip-key').value.trim();
  await updateDrip('/api/drip/connect', 'POST', { key });
  if (state.drip.connected) $('#drip-key').value = '';
});
$('#drip-variant').addEventListener('change', async event => {
  if (event.target.value) await updateDrip('/api/drip/variant', 'PUT', { variant: event.target.value });
});
$('#drip-feature-list').addEventListener('click', async event => {
  const toggle = event.target.closest('[data-drip-field]');
  if (toggle) await updateDrip('/api/drip/features', 'PUT', { [toggle.dataset.dripField]: Number(toggle.dataset.dripValue) });
});
$('#drip-feature-list').addEventListener('change', async event => {
  if (event.target.id === 'drip-aim-height') {
    await updateDrip('/api/drip/features', 'PUT', { aim_height: Number(event.target.value) });
  }
});
$('#drip-copy-sub').addEventListener('click', async () => {
  try {
    await copyText(state.drip.config.sub_url);
    toast('Ссылка DripWire скопирована');
  } catch (error) { toast(error.message); }
});
$('#drip-disconnect').addEventListener('click', async () => {
  try {
    state.drip = await api('/api/drip/disconnect', { method: 'POST' });
    renderDrip();
    toast('Ключ отключён от этой панели');
  } catch (error) { $('#drip-error').textContent = error.message; }
});

$('#profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = {
    name: $('#name').value,
    uri: $('#uri').value,
    platform: $('#platform').value,
    packageId: $('#packageId').value
  };
  $('#form-error').textContent = '';
  try {
    await api(state.editing ? '/api/profiles/' + state.editing : '/api/profiles', {
      method: state.editing ? 'PUT' : 'POST',
      body: JSON.stringify(input)
    });
    editor.close();
    await loadProfiles();
    toast('Конфиг сохранён');
  } catch (error) {
    $('#form-error').textContent = error.message;
  }
});

$('#profiles-list').addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  const card = event.target.closest('[data-id]');
  if (!target || !card) return;
  const profile = state.profiles.find(item => item.id === card.dataset.id);
  if (!profile) return;
  try {
    if (target.dataset.action === 'install' || target.dataset.action === 'qr') openConfig(profile);
    if (target.dataset.action === 'copy') {
      await copyText(profile.subscriptionUrl);
      toast('Ссылка скопирована');
    }
    if (target.dataset.action === 'edit') openEditor(profile);
    if (target.dataset.action === 'more') {
      const choice = prompt('Действие: rotate — перевыпустить ссылку; delete — удалить конфиг');
      if (choice === 'rotate' && confirm('Старая ссылка перестанет работать. Продолжить?')) {
        await api('/api/profiles/' + profile.id + '/rotate', { method: 'POST' });
        await loadProfiles();
        toast('Ссылка перевыпущена');
      }
      if (choice === 'delete' && confirm('Удалить конфиг «' + profile.name + '»?')) {
        await api('/api/profiles/' + profile.id, { method: 'DELETE' });
        await loadProfiles();
        toast('Конфиг удалён');
      }
    }
  } catch (error) {
    toast(error.message);
  }
});

setInterval(() => { if (state.expiresAt) $('#time-left').textContent = formatTimeLeft(); }, 60000);
api('/api/me').then(me => showAuth(me.authorized, me)).catch(() => showAuth(false));
