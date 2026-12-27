const $ = selector => document.querySelector(selector);
const state = { profiles: [], editing: null };
const login = $('#login');
const dashboard = $('#dashboard');
const editor = $('#editor');
const qrDialog = $('#qr-dialog');

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Ошибка ${response.status}`);
  return data;
}
function toast(message) {
  const element = $('#toast'); element.textContent = message; element.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove('show'), 3000);
}
function showAuth(isAuthorized) {
  login.classList.toggle('hidden', isAuthorized);
  dashboard.classList.toggle('hidden', !isAuthorized);
  if (isAuthorized) loadProfiles();
}
async function loadProfiles() {
  try {
    state.profiles = (await api('/api/profiles')).profiles;
    renderProfiles();
  } catch (error) { toast(error.message); }
}
function button(label, action, title) {
  const element = document.createElement('button');
  element.type = 'button'; element.textContent = label; element.dataset.action = action;
  if (title) element.title = title;
  return element;
}
function renderProfiles() {
  const list = $('#profiles-list'); list.replaceChildren();
  const count = state.profiles.length;
  $('#profile-count').textContent = count;
  $('#list-count').textContent = `${count} ${count === 1 ? 'конфиг' : 'конфигов'}`;
  if (!count) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.innerHTML = '<div>◇</div><h4>Пока нет конфигов</h4><p>Добавьте действующую ссылку VPN сервера и получите подписку Happ.</p>';
    list.append(empty); return;
  }
  for (const profile of state.profiles) {
    const card = document.createElement('article'); card.className = 'profile-card'; card.dataset.id = profile.id;
    const icon = document.createElement('div'); icon.className = 'profile-icon'; icon.textContent = '◈';
    const main = document.createElement('div'); main.className = 'profile-main';
    const name = document.createElement('strong'); name.textContent = profile.name;
    const details = document.createElement('p');
    const protocol = document.createElement('code'); protocol.textContent = profile.uri.split('://')[0].toUpperCase();
    details.append(protocol, `  ·  ${(profile.platform || 'android') === 'ios' ? 'iPhone' : 'Android'}  ·  ${profile.packageId === 'com.dts.freefiremax' ? 'Free Fire MAX' : 'Free Fire'}  ·  ${profile.subscriptionUrl}`);
    main.append(name, details);
    const actions = document.createElement('div'); actions.className = 'profile-actions';
    actions.append(button('Копировать', 'copy'), button('QR', 'qr'), button('Изменить', 'edit'));
    const download = document.createElement('a'); download.href = profile.subscriptionUrl; download.download = `shapa-wire-${profile.id}.txt`; download.textContent = 'Скачать'; actions.append(download);
    actions.append(button('⋯', 'more', 'Дополнительные действия'));
    card.append(icon, main, actions); list.append(card);
  }
}
function openEditor(profile = null) {
  state.editing = profile?.id || null;
  $('#dialog-title').textContent = profile ? 'Изменить конфиг' : 'Новый конфиг';
  $('#name').value = profile?.name || '';
  $('#uri').value = profile?.uri || '';
  $('#platform').value = profile?.platform || 'android';
  $('#packageId').value = profile?.packageId || 'com.dts.freefireth';
  updatePlatform();
  $('#form-error').textContent = '';
  editor.showModal();
}
function updatePlatform() {
  const ios = $('#platform').value === 'ios';
  $('#game-field').classList.toggle('hidden', ios);
  $('#platform-hint').textContent = ios ? 'На iPhone подписка Happ направляет через VPN всё устройство; выбор отдельного приложения недоступен.' : 'На Android через VPN будет направлена только выбранная игра.';
}

$('#login-form').addEventListener('submit', async event => {
  event.preventDefault(); $('#login-error').textContent = '';
  try {
    await api('/api/login', { method: 'POST', body: JSON.stringify({ key: $('#key').value }) });
    $('#key').value = ''; showAuth(true);
  } catch (error) { $('#login-error').textContent = error.message; }
});
$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }); showAuth(false);
});
$('#new-profile').addEventListener('click', () => openEditor());
$('#platform').addEventListener('change', updatePlatform);
$('#close-dialog').addEventListener('click', () => editor.close());
$('#close-qr').addEventListener('click', () => qrDialog.close());
$('#profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = { name: $('#name').value, uri: $('#uri').value, platform: $('#platform').value, packageId: $('#packageId').value };
  $('#form-error').textContent = '';
  try {
    await api(state.editing ? `/api/profiles/${state.editing}` : '/api/profiles', {
      method: state.editing ? 'PUT' : 'POST', body: JSON.stringify(input)
    });
    editor.close(); await loadProfiles(); toast('Конфиг сохранён');
  } catch (error) { $('#form-error').textContent = error.message; }
});
$('#profiles-list').addEventListener('click', async event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  const id = event.target.closest('[data-id]')?.dataset.id;
  if (!action || !id) return;
  const profile = state.profiles.find(p => p.id === id);
  try {
    if (action === 'copy') { await navigator.clipboard.writeText(profile.subscriptionUrl); toast('Ссылка скопирована'); }
    if (action === 'qr') { $('#qr-image').src = `/api/profiles/${id}/qr`; qrDialog.showModal(); }
    if (action === 'edit') openEditor(profile);
    if (action === 'more') {
      const choice = prompt('Введите действие: rotate — перевыпустить ссылку; delete — удалить конфиг');
      if (choice === 'rotate' && confirm('Старая ссылка подписки перестанет работать. Продолжить?')) {
        await api(`/api/profiles/${id}/rotate`, { method: 'POST' }); await loadProfiles(); toast('Ссылка перевыпущена');
      }
      if (choice === 'delete' && confirm(`Удалить конфиг «${profile.name}»?`)) {
        await api(`/api/profiles/${id}`, { method: 'DELETE' }); await loadProfiles(); toast('Конфиг удалён');
      }
    }
  } catch (error) { toast(error.message); }
});
$('#year').textContent = new Date().getFullYear();
api('/api/me').then(({ authorized }) => showAuth(authorized)).catch(() => showAuth(false));
