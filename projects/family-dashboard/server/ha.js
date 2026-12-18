// Minimal Home Assistant REST client. The long-lived token stays on this server.
export function createHA({ url, token }) {
  const enabled = !!(url && token);

  async function req(path, opts = {}) {
    if (!enabled) throw new Error('Home Assistant is not configured (HA_URL and HA_TOKEN)');
    const res = await fetch(url + path, {
      ...opts,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(opts.timeout || 8000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Home Assistant ${opts.method || 'GET'} ${path}: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    return res;
  }

  return {
    enabled,
    async states() {
      const list = await (await req('/api/states')).json();
      return new Map(list.map((s) => [s.entity_id, s]));
    },
    async call(domain, service, data, { response = false } = {}) {
      const res = await req(`/api/services/${domain}/${service}${response ? '?return_response' : ''}`, {
        method: 'POST',
        body: JSON.stringify(data || {}),
      });
      const json = await res.json().catch(() => null);
      return response ? (json && json.service_response) || {} : json;
    },
    async todoItems(entity) {
      const r = await this.call('todo', 'get_items', { entity_id: entity, status: ['needs_action', 'completed'] }, { response: true });
      return (r[entity] && r[entity].items) || [];
    },
    // Streams an image (camera snapshot, album art) through this server.
    async image(path) {
      const res = await req(path, { timeout: 10000 });
      return { type: res.headers.get('content-type') || 'image/jpeg', body: Buffer.from(await res.arrayBuffer()) };
    },
  };
}
