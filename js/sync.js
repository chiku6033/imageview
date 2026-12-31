const CHANNEL_NAME = "daily-plan-sync";

function generateTabId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function createTabSync(onMessage) {
  const tabId = generateTabId();
  let channel = null;

  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.addEventListener("message", (event) => {
        const data = event.data;
        if (!data || data.tabId === tabId) return;
        onMessage(data);
      });
    }
  } catch {
    channel = null;
  }

  return {
    broadcast(type, payload = {}) {
      if (!channel) return;
      try {
        channel.postMessage({ type, tabId, timestamp: Date.now(), ...payload });
      } catch {
        // Ignore closed channel errors.
      }
    },
    destroy() {
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors.
        }
        channel = null;
      }
    },
  };
}
