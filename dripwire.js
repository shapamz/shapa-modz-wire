const DEFAULT_API = 'https://api.dripwire.cc';
const FEATURE_GROUPS = {
  aimbot: ['aimbot', 'aim_height'],
  aim_freeze: ['freeze_fire', 'freeze_scope'],
  ghost: ['ghost']
};

function upstreamError(stage, status, body) {
  const detail = typeof body?.detail === 'string' ? body.detail : body?.detail?.code;
  const message = status === 401 || status === 403
    ? 'Key has expired or access was denied'
    : `Feature service ${stage}: HTTP ${status}${detail ? ` (${String(detail).slice(0, 80)})` : ''}`;
  return Object.assign(new Error(message), { status: status === 401 || status === 403 ? 401 : 502 });
}

export class DripBridge {
  constructor(base = process.env.DRIP_API_BASE || DEFAULT_API) {
    this.base = base.replace(/\/$/, '');
  }

  async request(path, method = 'GET', data = null, token = null) {
    const headers = { accept: 'application/json' };
    if (data !== null) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(this.base + path, {
        method, headers, body: data === null ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(12000)
      });
    } catch (error) {
      throw Object.assign(new Error(`Feature service ${path}: connection failed (${error.cause?.code || error.name})`), { status: 502 });
    }
    let body = null;
    try { body = await response.json(); } catch { /* HTTP 204 or an upstream error page */ }
    if (!response.ok) throw upstreamError(path, response.status, body);
    return body;
  }

  async connect(session, key) {
    if (!/^\d{6,32}$/.test(String(key || ''))) {
      throw Object.assign(new Error('Enter a numeric access key'), { status: 400 });
    }
    const data = await this.request('/login', 'POST', { key: String(key) });
    if (!data?.access_token || !data?.refresh_token) {
      throw Object.assign(new Error('Feature service /login: no access token returned'), { status: 502 });
    }
    session.drip = { access: data.access_token, refresh: data.refresh_token };
    return this.state(session);
  }

  async authorized(session, path, method = 'GET', data = null) {
    if (!session.drip) throw Object.assign(new Error('Enter your access key first'), { status: 401 });
    try {
      return await this.request(path, method, data, session.drip.access);
    } catch (error) {
      if (error.status !== 401) throw error;
      let renewed;
      try { renewed = await this.request('/refresh', 'POST', { refresh_token: session.drip.refresh }); }
      catch { session.drip = null; throw error; }
      if (!renewed?.access_token || !renewed?.refresh_token) {
        session.drip = null;
        throw error;
      }
      session.drip = { access: renewed.access_token, refresh: renewed.refresh_token };
      return this.request(path, method, data, session.drip.access);
    }
  }

  async state(session) {
    if (!session.drip) return { connected: false };
    const me = await this.authorized(session, '/me');
    const variants = await this.authorized(session, '/variants');
    const features = await this.authorized(session, '/features');
    const config = await this.authorized(session, '/config');
    const servers = await this.authorized(session, '/servers');
    return { connected: true, me: { activated_at: me.activated_at, expires_at: me.expires_at, device_bound: me.device_bound }, variants, features, config, servers };
  }

  async variant(session, value) {
    if (!['ff_android', 'ff_ios'].includes(value)) {
      throw Object.assign(new Error('Unknown Free Fire version'), { status: 400 });
    }
    await this.authorized(session, '/variants', 'PUT', { variant: value });
    return this.state(session);
  }

  async server(session, region) {
    const servers = await this.authorized(session, '/servers');
    if (!servers.servers?.some(item => item.id === region)) {
      throw Object.assign(new Error('Unknown region'), { status: 400 });
    }
    await this.authorized(session, '/servers', 'PUT', { region });
    return this.state(session);
  }

  async features(session, patch) {
    const variants = await this.authorized(session, '/variants');
    const selected = variants.variants?.find(item => item.id === variants.selected);
    if (!selected || selected.maintenance) {
      throw Object.assign(new Error('Choose an available game version first'), { status: 400 });
    }
    const cleaned = {};
    for (const [field, raw] of Object.entries(patch || {})) {
      const group = Object.keys(FEATURE_GROUPS).find(name => FEATURE_GROUPS[name].includes(field));
      if (!group || !selected.allowed.includes(group)) {
        throw Object.assign(new Error(`Feature ${field} is unavailable for ${selected.platform}`), { status: 400 });
      }
      const value = Number(raw);
      if (!Number.isInteger(value) || (field === 'aim_height' ? value < 40 || value > 90 : value !== 0 && value !== 1)) {
        throw Object.assign(new Error(`Invalid value for ${field}`), { status: 400 });
      }
      cleaned[field] = value;
    }
    if (!Object.keys(cleaned).length) {
      throw Object.assign(new Error('No settings provided'), { status: 400 });
    }
    await this.authorized(session, '/features', 'PUT', cleaned);
    return this.state(session);
  }
}
