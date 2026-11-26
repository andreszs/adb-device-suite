const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Store = require("../electron/store.cjs");

test("obsolete device aliases are ignored when older settings are loaded", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify({
      deviceAliases: { serial: "Old alias" },
      savedConnections: [],
    }));
    assert.equal("deviceAliases" in new Store(directory).get(), false);
    assert.equal("deviceAliases" in JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8")), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("theme preference persists and invalid values fall back to light", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    assert.equal(store.get().themePreference, "light");

    store.setThemePreference("auto");
    assert.equal(new Store(directory).get().themePreference, "auto");
    assert.throws(() => store.setThemePreference("sepia"), /light, dark or auto/);

    const stored = JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8"));
    stored.themePreference = "sepia";
    fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify(stored));
    assert.equal(new Store(directory).get().themePreference, "light");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("language preference defaults to system and persists supported choices", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    assert.equal(store.get().languagePreference, "system");
    store.setLanguagePreference("zh-TW");
    assert.equal(new Store(directory).get().languagePreference, "zh-TW");
    assert.throws(() => store.setLanguagePreference("xx"), /Unsupported language/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("charging animation defaults to enabled and persists its preference", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    assert.equal(store.get().chargingAnimation, true);
    store.setChargingAnimation(false);
    assert.equal(new Store(directory).get().chargingAnimation, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("writes are atomic and keep the previous version as a backup", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    store.rememberConnection("192.168.1.2:5555", { label: "Phone" });
    store.setThemePreference("dark");
    const files = fs.readdirSync(directory).sort();
    assert.deepEqual(files, ["settings.json", "settings.json.bak"]);
    const backup = JSON.parse(fs.readFileSync(path.join(directory, "settings.json.bak"), "utf8"));
    assert.equal(backup.themePreference, "light");
    assert.equal(backup.savedConnections[0].label, "Phone");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a damaged settings file is preserved and recovered from the backup", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    store.rememberConnection("192.168.1.2:5555", { label: "Phone" });
    store.setThemePreference("dark");
    fs.writeFileSync(path.join(directory, "settings.json"), "{\"savedConnections\": [");

    const recovered = new Store(directory).get();
    assert.equal(recovered.savedConnections[0].label, "Phone");
    assert.ok(fs.readdirSync(directory).some((file) => file.startsWith("settings.damaged-")));
    const restored = JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8"));
    assert.equal(restored.savedConnections[0].label, "Phone");
    const backup = JSON.parse(fs.readFileSync(path.join(directory, "settings.json.bak"), "utf8"));
    assert.equal(backup.savedConnections[0].label, "Phone");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("duplicate saved connections are merged when settings load", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const redmi = { id: "serial:9e7cca4d0407", endpoint: "192.168.0.17:5555", label: "Redmi 9", hardwareSerial: "9e7cca4d0407" };
    fs.writeFileSync(path.join(directory, "settings.json"), JSON.stringify({
      savedConnections: [
        { ...redmi, mdnsServiceName: null, lastConnectedAt: "2026-11-19T13:02:18.997Z", lastSeenAt: "2026-11-19T14:18:19.168Z" },
        { id: "serial:other", endpoint: "192.168.0.21:5555", hardwareSerial: "other" },
        { ...redmi, mdnsServiceName: "adb-9e7cca4d0407", lastConnectedAt: "2026-11-26T14:37:51.871Z", lastSeenAt: "2026-11-26T21:34:29.929Z" },
      ],
    }));

    const connections = new Store(directory).get().savedConnections;

    assert.deepEqual(connections.map((item) => item.id), ["serial:9e7cca4d0407", "serial:other"]);
    assert.equal(connections[0].lastConnectedAt, "2026-11-26T14:37:51.871Z");
    assert.equal(connections[0].mdnsServiceName, "adb-9e7cca4d0407");
    const saved = JSON.parse(fs.readFileSync(path.join(directory, "settings.json"), "utf8"));
    assert.equal(saved.savedConnections.length, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("remembering a connection never leaves two entries with the same id", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    store.rememberConnection("192.168.0.17:5555", {});
    store.rememberConnection("192.168.0.17:41000", { hardwareSerial: "9e7cca4d0407" });
    store.rememberConnection("192.168.0.17:5555", { hardwareSerial: "9e7cca4d0407" });

    const ids = store.get().savedConnections.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("pairing with a host clears its manual disconnection", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "adb-device-suite-store-"));
  try {
    const store = new Store(directory);
    store.rememberConnection("192.168.0.9:35417", { hardwareSerial: "RF8M61577AZ" });
    store.markDisconnected("192.168.0.9:35417");
    assert.equal(store.get().savedConnections[0].manuallyDisconnected, true);

    assert.equal(store.resumeHost("192.168.0.45"), false);
    assert.equal(store.resumeHost("192.168.0.9"), true);
    assert.equal(new Store(directory).get().savedConnections[0].manuallyDisconnected, false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
