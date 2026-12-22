// Example server module for a screen called "demo" (used by the tests).
export default function ({ ha, options }) {
  return {
    transform(data) {
      for (const e of data.events) e.title = e.title.replace(/client .*/, 'client');
      data.extra = { greeting: options.greeting };
      return data;
    },
    reads: { echo: async (query) => ({ query }) },
    actions: { stop: async () => { await ha.call('media_player', 'media_stop', { entity_id: 'media_player.kitchen' }); } },
  };
}
