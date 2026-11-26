const fs = require("node:fs");
const path = require("node:path");
const { normalizeLanguagePreference } = require("./language.cjs");

const DEFAULT_DATA = Object.freeze({
  adbPath: null,
  autoReconnect: true,
  chargingAnimation: true,
  savedConnections: [],
  themePreference: "light",
  languagePreference: "system",
});

function normalizeThemePreference(value) {
  return value === "dark" || value === "auto" ? value : "light";
}

function connectionId(endpoint, metadata = {}) {
  if (metadata.hardwareSerial) return `serial:${metadata.hardwareSerial}`;
  if (metadata.mdnsServiceName) return `mdns:${metadata.mdnsServiceName}`;
  return `endpoint:${endpoint}`;
}

function normalizeConnection(item) {
  if (!item || typeof item.endpoint !== "string") return null;
  return {
    id: typeof item.id === "string" ? item.id : connectionId(item.endpoint, item),
    endpoint: item.endpoint,
    label: typeof item.label === "string" ? item.label : null,
    hardwareSerial: typeof item.hardwareSerial === "string" ? item.hardwareSerial : null,
    mdnsServiceName: typeof item.mdnsServiceName === "string" ? item.mdnsServiceName : null,
    mode: item.mode === "tls" ? "tls" : "legacy",
    autoReconnect: item.autoReconnect !== false,
    manuallyDisconnected: item.manuallyDisconnected === true,
    lastConnectedAt: item.lastConnectedAt || new Date(0).toISOString(),
    lastSeenAt: item.lastSeenAt || item.lastConnectedAt || new Date(0).toISOString(),
  };
}

function timestamp(value) {
  const parsed = Date.parse(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function endpointHost(endpoint) {
  return String(endpoint || "").match(/^\[?([^\]]+?)]?:\d+$/)?.[1] || null;
}

// Entries for the same device can end up with the same id, for example when one entry is
// found by endpoint and renamed to an id another entry already has. Keep one entry per id:
// the most recently connected one, completed with whatever the others still know.
function mergeDuplicateConnections(connections) {
  const byId = new Map();
  const result = [];
  for (const connection of connections) {
    const kept = byId.get(connection.id);
    if (!kept) {
      byId.set(connection.id, connection);
      result.push(connection);
      continue;
    }
    const newer = timestamp(connection.lastConnectedAt) > timestamp(kept.lastConnectedAt) ? connection : kept;
    const older = newer === kept ? connection : kept;
    Object.assign(kept, {
      ...newer,
      label: newer.label || older.label,
      hardwareSerial: newer.hardwareSerial || older.hardwareSerial,
      mdnsServiceName: newer.mdnsServiceName || older.mdnsServiceName,
      lastSeenAt: timestamp(older.lastSeenAt) > timestamp(newer.lastSeenAt) ? older.lastSeenAt : newer.lastSeenAt,
    });
  }
  return result;
}

class Store {
  constructor(directory) {
    this.filePath = path.join(directory, "settings.json");
    this.data = this.#read();
  }

  // Reads settings.json, falling back to the last good copy (settings.json.bak) when the
  // main file is damaged. A damaged file is kept aside instead of being overwritten.
  #read() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (error?.code !== "ENOENT") this.#preserveDamaged();
      return this.#readBackup();
    }
    try {
      return this.#normalize(JSON.parse(raw));
    } catch {
      this.#preserveDamaged();
      return this.#readBackup();
    }
  }

  #readBackup() {
    let data;
    try {
      data = this.#normalize(JSON.parse(fs.readFileSync(`${this.filePath}.bak`, "utf8")));
    } catch {
      return { ...DEFAULT_DATA, savedConnections: [] };
    }
    // Restore the backup as the main file. The damaged file was already preserved, and is
    // removed first so that #write does not copy it over the good backup.
    try {
      fs.rmSync(this.filePath, { force: true });
      this.data = data;
      this.#write();
    } catch {
      // The recovered settings still apply for this session.
    }
    return data;
  }

  #preserveDamaged() {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      fs.copyFileSync(this.filePath, path.join(path.dirname(this.filePath), `settings.damaged-${stamp}.json`));
    } catch {
      // Nothing to preserve.
    }
  }

  #normalize(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid settings.");
    const current = { ...parsed };
    delete current.deviceAliases;
    const data = {
      ...DEFAULT_DATA,
      ...current,
      autoReconnect: parsed.autoReconnect !== false,
      chargingAnimation: parsed.chargingAnimation !== false,
      savedConnections: Array.isArray(parsed.savedConnections)
        ? mergeDuplicateConnections(parsed.savedConnections.map(normalizeConnection).filter(Boolean))
        : [],
      themePreference: normalizeThemePreference(parsed.themePreference),
      languagePreference: normalizeLanguagePreference(parsed.languagePreference),
    };
    const hadDuplicates = Array.isArray(parsed.savedConnections)
      && data.savedConnections.length < parsed.savedConnections.filter(Boolean).length;
    if (Object.hasOwn(parsed, "deviceAliases") || hadDuplicates) {
      this.data = data;
      this.#write();
    }
    return data;
  }

  // Atomic write: the new content goes to a temporary file that then replaces settings.json,
  // so a crash or power loss mid-write never leaves a truncated file. The previous version
  // is kept as settings.json.bak for recovery.
  #write() {
    const directory = path.dirname(this.filePath);
    const temporaryPath = `${this.filePath}.tmp`;
    fs.mkdirSync(directory, { recursive: true });
    const descriptor = fs.openSync(temporaryPath, "w");
    try {
      fs.writeFileSync(descriptor, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    try {
      fs.copyFileSync(this.filePath, `${this.filePath}.bak`);
    } catch {
      // First write: there is no previous version yet.
    }
    try {
      fs.renameSync(temporaryPath, this.filePath);
    } catch {
      // Another process (for example antivirus) may briefly lock the file on Windows.
      fs.copyFileSync(temporaryPath, this.filePath);
      fs.rmSync(temporaryPath, { force: true });
    }
  }

  get() {
    return structuredClone(this.data);
  }

  setAdbPath(adbPath) {
    this.data.adbPath = adbPath || null;
    this.#write();
  }

  setAutoReconnect(enabled) {
    this.data.autoReconnect = Boolean(enabled);
    this.#write();
    return this.get();
  }

  setChargingAnimation(enabled) {
    this.data.chargingAnimation = Boolean(enabled);
    this.#write();
    return this.get();
  }

  setThemePreference(themePreference) {
    if (!["light", "dark", "auto"].includes(themePreference)) {
      throw new Error("Theme preference must be light, dark or auto.");
    }
    this.data.themePreference = themePreference;
    this.#write();
    return this.get();
  }

  setLanguagePreference(languagePreference) {
    const normalized = normalizeLanguagePreference(languagePreference);
    if (languagePreference !== "system" && normalized === "system") {
      throw new Error("Unsupported language preference.");
    }
    this.data.languagePreference = normalized;
    this.#write();
    return this.get();
  }

  setConnectionAutoReconnect(id, enabled) {
    const connection = this.data.savedConnections.find((item) => item.id === id);
    if (!connection) return this.get();
    connection.autoReconnect = Boolean(enabled);
    if (enabled) connection.manuallyDisconnected = false;
    this.#write();
    return this.get();
  }

  #find(endpoint, metadata, nextId) {
    const connections = this.data.savedConnections;
    return connections.find((item) => item.id === nextId)
      || connections.find((item) => item.endpoint === endpoint)
      || (metadata.hardwareSerial && connections.find((item) => item.hardwareSerial === metadata.hardwareSerial))
      || null;
  }

  rememberConnection(endpoint, metadata = {}) {
    const nextId = connectionId(endpoint, metadata);
    let existing = this.#find(endpoint, metadata, nextId);
    const now = new Date().toISOString();
    if (existing) {
      existing.id = nextId;
      existing.endpoint = endpoint;
      existing.lastConnectedAt = now;
      existing.lastSeenAt = now;
      existing.manuallyDisconnected = false;
      if (metadata.label) existing.label = metadata.label;
      if (metadata.hardwareSerial) existing.hardwareSerial = metadata.hardwareSerial;
      if (metadata.mdnsServiceName) existing.mdnsServiceName = metadata.mdnsServiceName;
      if (metadata.mode) existing.mode = metadata.mode;
    } else {
      existing = normalizeConnection({
        id: nextId,
        endpoint,
        label: metadata.label || null,
        hardwareSerial: metadata.hardwareSerial || null,
        mdnsServiceName: metadata.mdnsServiceName || null,
        mode: metadata.mode || "legacy",
        autoReconnect: true,
        manuallyDisconnected: false,
        lastConnectedAt: now,
        lastSeenAt: now,
      });
      this.data.savedConnections.unshift(existing);
    }
    this.data.savedConnections = mergeDuplicateConnections(this.data.savedConnections).slice(0, 30);
    this.#write();
    return this.get();
  }

  observeConnection(endpoint, metadata = {}) {
    const nextId = connectionId(endpoint, metadata);
    const existing = this.#find(endpoint, metadata, nextId);
    if (!existing) return false;
    const before = JSON.stringify(existing);
    const lastSeen = Date.parse(existing.lastSeenAt || 0);
    existing.id = nextId;
    existing.endpoint = endpoint;
    if (!Number.isFinite(lastSeen) || Date.now() - lastSeen >= 30_000) {
      existing.lastSeenAt = new Date().toISOString();
    }
    if (metadata.label) existing.label = metadata.label;
    if (metadata.hardwareSerial) existing.hardwareSerial = metadata.hardwareSerial;
    if (metadata.mdnsServiceName) existing.mdnsServiceName = metadata.mdnsServiceName;
    if (metadata.mode) existing.mode = metadata.mode;
    if (before === JSON.stringify(existing)) return false;
    this.data.savedConnections = mergeDuplicateConnections(this.data.savedConnections);
    this.#write();
    return true;
  }

  markDisconnected(endpoint) {
    const existing = this.data.savedConnections.find((item) => item.endpoint === endpoint);
    if (!existing) return this.get();
    existing.manuallyDisconnected = true;
    this.#write();
    return this.get();
  }

  // A successful pairing with a host means the user wants it connected again, even if it was
  // disconnected manually before.
  resumeHost(host) {
    if (!host) return false;
    let changed = false;
    for (const connection of this.data.savedConnections) {
      if (endpointHost(connection.endpoint) === host && connection.manuallyDisconnected) {
        connection.manuallyDisconnected = false;
        changed = true;
      }
    }
    if (changed) this.#write();
    return changed;
  }

  forgetConnection(identifier) {
    this.data.savedConnections = this.data.savedConnections.filter(
      (item) => item.id !== identifier && item.endpoint !== identifier,
    );
    this.#write();
    return this.get();
  }
}

module.exports = Store;
module.exports.connectionId = connectionId;
module.exports.mergeDuplicateConnections = mergeDuplicateConnections;
module.exports.normalizeConnection = normalizeConnection;
module.exports.normalizeThemePreference = normalizeThemePreference;
module.exports.normalizeLanguagePreference = normalizeLanguagePreference;
