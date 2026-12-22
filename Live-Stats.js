// @name Live Stats
// @description Account activity, DM contacts, games, Discord uptime and PC performance dashboard.
// @version 1.0.0
// @author Toxin.Zero
// @permissions gateway gateway-send discord-read http

"use strict";

(() => {
  const DATA_KEY = "live-stats-data-v4";
  const LEGACY_KEYS = ["live-stats-data-v3", "live-stats-data-v2", "live-stats-data-v1"];
  const REFRESH_MS = 3000;
  const SAVE_INTERVAL_MS = 60000;
  const API_LATENCY_INTERVAL_MS = 30000;
  const MAX_CREDIT_MS = 45000;
  const RETENTION_DAYS = 90;
  const MAX_GAMES = 150;
  const MAX_PEOPLE = 500;
  const MAX_GUILDS = 300;
  const MAX_SEEN_MESSAGES = 10000;
  const DEFAULT_ENDPOINT = "http://127.0.0.1:8766/stats";
  const LEGACY_DEFAULT_ENDPOINT = "http://127.0.0.1:8765/stats";
  const RANGE_OPTIONS = [
    { value: "14", label: "Past 2 weeks" },
    { value: "30", label: "Past 1 month" },
    { value: "90", label: "Past 3 months" },
  ];

  let unloading = false;
  let launcherPanel = null;
  let fallbackPage = null;
  let removeHeaderButton = null;
  let currentUserId = "";
  let record = null;
  let lastTickAt = Date.now();
  let lastSavedAt = 0;
  let accountStatus = "unknown";
  let activeGame = null;
  let activeStreaming = null;
  let pcMetrics = null;
  let pcError = "Waiting for the local Windows helper";
  let pcFetchBusy = false;
  let pcFetchMs = null;
  let apiLatencyBusy = false;
  let lastApiLatencyAt = 0;
  let apiLatencyMs = null;
  let apiLatencySamples = [];
  let sessionRuntimeSeconds = 0;
  let sessionForegroundSeconds = 0;
  let sessionActiveSeconds = 0;
  let detailPages = {};
  let detailRanges = { account: 14, game: 14, uptime: 14 };
  let dmChannels = {};
  let dmChannelLookups = {};
  let guildLookups = {};
  let processedMessages = [];
  let processedMessageSet = new Set();

  const settings = phoenix.settings.define({
    overview: {
      type: "notice",
      title: "Live Stats Overview",
      description: "Separate PC Performance, Account Activity, Game Activity and Uptime windows. Tracks DM contacts and your own server messages for up to 90 days. Windows PC metrics require the optional local PowerShell helper.",
    },
    openDashboard: {
      type: "button",
      title: "Open Live Stats",
      onPress: () => openLauncher(),
    },
    telemetryEnabled: {
      type: "switch",
      title: "Enable PC performance telemetry",
      description: "Read process, CPU, RAM, GPU, foreground-app and input-idle metrics from the local Windows helper.",
      default: true,
    },
    telemetryEndpoint: {
      type: "text",
      title: "Local telemetry endpoint",
      description: "Loopback only. Default: http://127.0.0.1:8766/stats (matches the companion script command).",
      default: DEFAULT_ENDPOINT,
    },
    trackDMs: {
      type: "switch",
      title: "Track direct messages and contacts",
      description: "Count DM messages and keep local contact totals and display names. Message content is never saved.",
      default: true,
    },
    trackGames: {
      type: "switch",
      title: "Track game activity",
      description: "Track your currently published game activity and observed playtime.",
      default: true,
    },
    trackServers: {
      type: "switch",
      title: "Track messages you send in servers",
      description: "Count only messages authored by your signed-in account in guild channels. Messages from other people are never included in server totals.",
      default: true,
    },
    trackStreaming: {
      type: "switch",
      title: "Track streaming activity time",
      description: "Track streaming activities (Discord activity type 1) separately from game activity.",
      default: true,
    },
    trackForeground: {
      type: "switch",
      title: "Track Discord foreground and active time",
      description: "Requires the PC helper. Foreground time counts when Discord is focused; active time also requires recent keyboard or mouse input.",
      default: true,
    },
    idleThreshold: {
      type: "number",
      title: "Active input idle threshold (seconds)",
      description: "Maximum Windows input idle time for counting active Discord use.",
      min: 30,
      max: 1800,
      step: 30,
      default: 300,
    },
    resetData: {
      type: "button",
      title: "Reset all tracked data for this account",
      onPress: () => resetData(),
    },
  });

  if (settings.telemetryEndpoint === LEGACY_DEFAULT_ENDPOINT) {
    try { settings.telemetryEndpoint = DEFAULT_ENDPOINT; } catch (_) {}
  }

  function log(level, message) {
    try {
      const fn = phoenix.log && phoenix.log[level];
      if (typeof fn === "function") fn.call(phoenix.log, `[Live Stats] ${message}`);
    } catch (_) {}
  }

  function toast(message) {
    if (unloading) return;
    try {
      if (phoenix.ui && typeof phoenix.ui.toast === "function") phoenix.ui.toast(message);
    } catch (_) {}
  }

  function number(value, fallback = 0) {
    const result = Number(value);
    return Number.isFinite(result) ? result : fallback;
  }

  function fmt(value) {
    return Math.max(0, Math.floor(number(value))).toLocaleString();
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function dateKey(value) {
    const date = new Date(value);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function nextMidnight(value) {
    const date = new Date(value);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  }

  function rangeKeys(days) {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const keys = [];
    for (let i = 0; i < days; i++) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() - i);
      keys.push(dateKey(date.getTime()));
    }
    return keys;
  }

  function rangeLabel(days) {
    if (days === 14) return "Past 2 weeks";
    if (days === 30) return "Past 1 month";
    return "Past 3 months";
  }

  function duration(value) {
    const total = Math.max(0, Math.floor(number(value)));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (days) return `${days}d ${hours}h ${minutes}m`;
    if (hours) return `${hours}h ${minutes}m ${seconds}s`;
    if (minutes) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
  }

  function dateTime(value) {
    const n = number(value);
    if (!n) return "Unknown";
    const date = new Date(n);
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function bytes(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "Unavailable";
    const n = Math.max(0, Number(value));
    if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
    if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${Math.round(n)} B`;
  }

  function hasMetric(value) {
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  }

  function percent(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "Unavailable";
    return `${Math.max(0, Math.min(100, Number(value))).toFixed(1)}%`;
  }

  function bar(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "[──────────] N/A";
    const n = Math.max(0, Math.min(100, Number(value)));
    const filled = Math.round(n / 10);
    return `[${"█".repeat(filled)}${"░".repeat(10 - filled)}] ${percent(n)}`;
  }

  function shortText(value, max = 120) {
    const text = String(value || "").replace(/[\r\n\t]+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  function snowflakeCreatedAt(id) {
    if (!id || !/^\d{17,20}$/.test(String(id))) return 0;
    const n = Number(id);
    return Number.isFinite(n) ? Math.floor(n / 4194304 + 1420070400000) : 0;
  }

  function currentId() {
    try {
      const here = typeof phoenix.here === "function" ? phoenix.here() : null;
      return here && typeof here.userId === "string" ? here.userId : "";
    } catch (_) {
      return "";
    }
  }

  function emptyDay() {
    return {
      runtimeSeconds: 0,
      foregroundSeconds: 0,
      activeSeconds: 0,
      pcActiveSeconds: 0,
      dmMessagesSent: 0,
      dmMessagesReceived: 0,
      guildMessagesSent: 0,
      streamingActivitySeconds: 0,
      servers: {},
      gameSeconds: 0,
      games: {},
      gameSessions: {},
      dmPeople: {},
    };
  }

  function emptyRecord(userId) {
    return {
      version: 4,
      userId: userId || "unknown",
      trackingStartedAt: Date.now(),
      profile: {
        id: userId || "",
        username: "",
        globalName: "",
        createdAt: snowflakeCreatedAt(userId),
        premiumType: 0,
      },
      days: {},
      games: {},
      people: {},
      guilds: {},
    };
  }

  function loadData() {
    for (const key of [DATA_KEY, ...LEGACY_KEYS]) {
      try {
        const saved = phoenix.storage.get(key);
        if (saved && typeof saved === "object" && saved.accounts && typeof saved.accounts === "object") {
          return { version: 4, accounts: saved.accounts };
        }
      } catch (_) {}
    }
    return { version: 4, accounts: {} };
  }

  const data = loadData();

  function migrateRecord(old, userId) {
    const result = emptyRecord(userId);
    if (!old || typeof old !== "object") return result;

    result.trackingStartedAt = number(old.trackingStartedAt, result.trackingStartedAt);
    if (old.profile && typeof old.profile === "object") {
      result.profile = Object.assign(result.profile, old.profile);
    }
    if (old.games && typeof old.games === "object") result.games = old.games;
    if (old.people && typeof old.people === "object") result.people = old.people;
    if (old.guilds && typeof old.guilds === "object") result.guilds = old.guilds;

    for (const key of Object.keys(old.days || {})) {
      const previous = old.days[key] || {};
      const day = emptyDay();
      day.runtimeSeconds = number(previous.runtimeSeconds);
      day.foregroundSeconds = number(previous.focusedSeconds || previous.foregroundSeconds);
      day.activeSeconds = number(previous.activeSeconds);
      day.pcActiveSeconds = number(previous.pcActiveSeconds);
      day.dmMessagesSent = number(previous.dmMessagesSent);
      day.dmMessagesReceived = number(previous.dmMessagesReceived);
      day.guildMessagesSent = number(previous.guildMessagesSent);
      day.servers = previous.servers && typeof previous.servers === "object" ? previous.servers : {};
      day.streamingActivitySeconds = number(previous.streamingActivitySeconds);
      day.games = previous.games && typeof previous.games === "object" ? previous.games : {};
      day.gameSessions = previous.gameSessions && typeof previous.gameSessions === "object" ? previous.gameSessions : {};
      day.gameSeconds = Object.keys(day.games).reduce((sum, id) => sum + number(day.games[id]), 0);
      day.dmPeople = previous.dmPeople && typeof previous.dmPeople === "object" ? previous.dmPeople : {};
      result.days[key] = day;
    }

    return result;
  }

  function getRecord(userId) {
    const id = userId || "unknown";
    if (!data.accounts[id] || typeof data.accounts[id] !== "object") {
      data.accounts[id] = emptyRecord(id);
    } else if (number(data.accounts[id].version) !== 4) {
      data.accounts[id] = migrateRecord(data.accounts[id], id);
    }

    const item = data.accounts[id];
    if (!item.profile || typeof item.profile !== "object") item.profile = emptyRecord(id).profile;
    if (!item.days || typeof item.days !== "object") item.days = {};
    if (!item.games || typeof item.games !== "object") item.games = {};
    if (!item.people || typeof item.people !== "object") item.people = {};
    if (!item.guilds || typeof item.guilds !== "object") item.guilds = {};
    item.version = 4;
    item.userId = id;
    return item;
  }

  function ensureDay(key) {
    if (!record.days[key] || typeof record.days[key] !== "object") record.days[key] = emptyDay();
    const day = record.days[key];
    const defaults = emptyDay();
    for (const property of Object.keys(defaults)) {
      if (day[property] === undefined || day[property] === null) day[property] = defaults[property];
    }
    return day;
  }

  function pruneData() {
    const cutoff = rangeKeys(RETENTION_DAYS).slice(-1)[0];
    for (const accountId of Object.keys(data.accounts)) {
      const item = data.accounts[accountId];
      for (const key of Object.keys(item.days || {})) {
        if (key < cutoff) delete item.days[key];
      }
      const gameKeys = Object.keys(item.games || {});
      if (gameKeys.length > MAX_GAMES) {
        gameKeys.sort((a, b) => number(item.games[b].lastPlayed) - number(item.games[a].lastPlayed));
        for (const key of gameKeys.slice(MAX_GAMES)) delete item.games[key];
      }
      const personKeys = Object.keys(item.people || {});
      if (personKeys.length > MAX_PEOPLE) {
        personKeys.sort((a, b) => number(item.people[b].lastMessageAt) - number(item.people[a].lastMessageAt));
        for (const key of personKeys.slice(MAX_PEOPLE)) delete item.people[key];
      }
      const guildKeys = Object.keys(item.guilds || {});
      if (guildKeys.length > MAX_GUILDS) {
        guildKeys.sort((a, b) => number(item.guilds[b].lastMessageAt) - number(item.guilds[a].lastMessageAt));
        for (const key of guildKeys.slice(MAX_GUILDS)) delete item.guilds[key];
      }
    }
  }

  function saveData(force) {
    if (!record || unloading && !force) return;
    const now = Date.now();
    if (!force && now - lastSavedAt < SAVE_INTERVAL_MS) return;
    try {
      pruneData();
      phoenix.storage.set(DATA_KEY, data);
      lastSavedAt = now;
    } catch (err) {
      log("warn", `Could not persist statistics: ${err}`);
    }
  }

  function accountName() {
    const profile = record.profile || {};
    const username = profile.username || "Unknown username";
    return profile.globalName && profile.globalName !== username
      ? `${profile.globalName} (@${username})`
      : `@${username}`;
  }

  function addPerson(user) {
    if (!user || !user.id) return null;
    const id = String(user.id);
    if (id === currentUserId) return null;
    const name = String(user.global_name || user.globalName || user.username || id);
    if (!record.people[id]) {
      record.people[id] = {
        id,
        name,
        username: String(user.username || ""),
        firstSeenAt: Date.now(),
        lastMessageAt: Date.now(),
      };
    } else {
      record.people[id].name = name;
      if (user.username) record.people[id].username = String(user.username);
      record.people[id].lastMessageAt = Date.now();
    }
    return record.people[id];
  }

  function addDMCount(day, user, direction, incrementTotal = true) {
    if (!user || !user.id) return;
    const person = addPerson(user);
    if (!person) return;
    const id = String(user.id);
    if (!day.dmPeople[id]) day.dmPeople[id] = { sent: 0, received: 0 };
    if (direction === "sent") {
      day.dmPeople[id].sent += 1;
      if (incrementTotal) day.dmMessagesSent += 1;
    } else {
      day.dmPeople[id].received += 1;
      if (incrementTotal) day.dmMessagesReceived += 1;
    }
  }

  function markProcessedMessage(id) {
    if (!id) return false;
    const key = String(id);
    if (processedMessageSet.has(key)) return false;
    processedMessageSet.add(key);
    processedMessages.push(key);
    if (processedMessages.length > MAX_SEEN_MESSAGES) {
      const removed = processedMessages.shift();
      processedMessageSet.delete(removed);
    }
    return true;
  }

  async function getDMChannel(channelId, accountId = currentUserId) {
    if (!channelId) return null;
    if (dmChannels[channelId]) return dmChannels[channelId];
    if (dmChannelLookups[channelId]) return dmChannelLookups[channelId];
    if (!phoenix.discord || typeof phoenix.discord.get !== "function") return null;

    const promise = (async () => {
      try {
        const response = await phoenix.discord.get(`/channels/${encodeURIComponent(channelId)}`);
        if (!response || !response.ok || typeof response.json !== "function") return null;
        const channel = response.json();
        const type = number(channel && channel.type, -1);
        if (type !== 1 && type !== 3) return null;
        const recipients = Array.isArray(channel.recipients) ? channel.recipients : [];
        const info = { type, recipients };
        if (currentUserId === accountId) dmChannels[channelId] = info;
        return info;
      } catch (err) {
        log("debug", `DM channel lookup failed: ${err}`);
        return null;
      } finally {
        delete dmChannelLookups[channelId];
      }
    })();

    dmChannelLookups[channelId] = promise;
    return promise;
  }

  function ensureGuild(guildId, name) {
    if (!guildId) return null;
    const id = String(guildId);
    const safeName = name ? shortText(name, 100) : "";
    if (!record.guilds[id]) {
      record.guilds[id] = {
        id,
        name: safeName || `Server ${id}`,
        firstSeenAt: Date.now(),
        lastMessageAt: Date.now(),
      };
    } else {
      if (safeName) record.guilds[id].name = safeName;
      record.guilds[id].lastMessageAt = Date.now();
    }
    return record.guilds[id];
  }

  async function resolveGuildName(guildId) {
    const id = String(guildId || "");
    const accountId = currentUserId;
    if (!id || !accountId) return;
    const current = record.guilds[id];
    if (current && current.name && current.name !== `Server ${id}`) return;
    if (guildLookups[id]) return guildLookups[id];
    if (!phoenix.discord || typeof phoenix.discord.get !== "function") return;

    const promise = (async () => {
      try {
        const response = await phoenix.discord.get(`/guilds/${encodeURIComponent(id)}`);
        if (!response || !response.ok || typeof response.json !== "function") return;
        const guild = response.json();
        if (currentUserId !== accountId || !guild || String(guild.id || id) !== id || !guild.name) return;
        const metadata = ensureGuild(id, guild.name);
        if (guild.icon) metadata.icon = String(guild.icon);
        saveData(false);
      } catch (err) {
        log("debug", `Server metadata lookup failed for ${id}: ${err}`);
      } finally {
        delete guildLookups[id];
      }
    })();
    guildLookups[id] = promise;
    return promise;
  }

  function trackGuildMessage(message, guildId) {
    if (settings.trackServers === false || !guildId || !message || !message.author) return;
    const authorId = String(message.author.id || "");
    if (!currentUserId || authorId !== currentUserId) return;

    const id = String(guildId);
    const day = ensureDay(dateKey(Date.now()));
    day.guildMessagesSent += 1;
    day.servers[id] = number(day.servers[id]) + 1;
    ensureGuild(id, message.guild_name || message.guildName || "");
    resolveGuildName(id);
    saveData(false);
  }

  async function processDMMessage(message) {
    if (settings.trackDMs === false || !message || !message.channel_id || !message.author) return;
    if (message.guild_id) return;

    const accountId = currentUserId;
    const channelId = String(message.channel_id);
    const authorId = String(message.author.id || "");
    if (!authorId) return;
    let type = number(message.channel_type, -1);
    let channel = dmChannels[channelId] || null;
    if (type !== 1 && type !== 3) {
      channel = await getDMChannel(channelId, accountId);
      type = channel ? channel.type : -1;
    } else if (!channel) {
      channel = await getDMChannel(channelId, accountId);
    }
    if (type !== 1 && type !== 3) return;
    if (!record || !accountId || currentUserId !== accountId || record.userId !== accountId) return;

    const day = ensureDay(dateKey(Date.now()));

    if (authorId === accountId) {
      day.dmMessagesSent += 1;
      const recipients = channel && Array.isArray(channel.recipients) ? channel.recipients : [];
      for (const recipient of recipients) {
        if (!recipient || !recipient.id || String(recipient.id) === currentUserId) continue;
        addDMCount(day, recipient, "sent", false);
      }
    } else {
      addDMCount(day, message.author, "received");
    }

    saveData(false);
  }

  function onMessageCreate(message) {
    if (!message || !message.id || !message.author || !markProcessedMessage(message.id)) return;
    const guildId = message.guild_id ? String(message.guild_id) : "";
    if (guildId) {
      trackGuildMessage(message, guildId);
      return;
    }
    processDMMessage(message).catch((err) => log("debug", `DM tracking failed: ${err}`));
  }

  function createGame(activity) {
    if (!activity || !activity.name) return null;
    const appId = activity.application_id ? String(activity.application_id) : "";
    const key = appId ? `app:${appId}` : `name:${String(activity.name).toLowerCase()}`;
    const now = Date.now();
    if (!record.games[key]) {
      record.games[key] = {
        key,
        name: String(activity.name),
        applicationId: appId,
        firstPlayed: now,
        lastPlayed: now,
        totalSeconds: 0,
        sessions: 0,
      };
    }
    record.games[key].name = String(activity.name);
    record.games[key].lastPlayed = now;
    if (appId) record.games[key].applicationId = appId;
    return { key, name: String(activity.name) };
  }

  function setGame(next) {
    const now = Date.now();
    if ((!activeGame && next) || (activeGame && (!next || next.key !== activeGame.key))) {
      tick(now);
      if (next) {
        const game = record.games[next.key];
        game.sessions = number(game.sessions) + 1;
        const day = ensureDay(dateKey(now));
        day.gameSessions[next.key] = number(day.gameSessions[next.key]) + 1;
        activeGame = { key: next.key, name: next.name, startedAt: now, sessionSeconds: 0 };
      } else {
        activeGame = null;
      }
    } else if (activeGame && next) {
      activeGame.name = next.name;
      const game = record.games[next.key];
      if (game) game.lastPlayed = now;
    }
  }

  function setStreaming(next) {
    const now = Date.now();
    if ((!activeStreaming && next) || (activeStreaming && (!next || next.key !== activeStreaming.key))) {
      tick(now);
      if (next) {
        activeStreaming = { key: next.key, name: next.name, startedAt: now };
      } else {
        activeStreaming = null;
      }
    } else if (activeStreaming && next) {
      activeStreaming.name = next.name;
    }
  }

  function applyOwnActivities(activities, source) {
    if (!currentUserId || !Array.isArray(activities)) return;
    const now = Date.now();

    if (settings.trackGames !== false) {
      const gameActivity = activities.find((item) => item && Number(item.type) === 0 && item.name);
      setGame(gameActivity ? createGame(gameActivity) : null);
    } else {
      setGame(null);
    }

    if (settings.trackStreaming !== false) {
      const stream = activities.find((item) => item && Number(item.type) === 1 && item.name);
      if (stream) {
        const key = stream.application_id ? `app:${stream.application_id}` : `stream:${String(stream.name).toLowerCase()}`;
        setStreaming({ key, name: String(stream.name) });
      } else {
        setStreaming(null);
      }
    } else {
      setStreaming(null);
    }

    if (source) log("debug", `Own activity state updated from ${source}.`);
    saveData(false);
    refreshDetail("game");
  }

  function onPresenceUpdate(presence) {
    if (!presence || !currentUserId) return;
    const id = presence.user && presence.user.id ? String(presence.user.id) : String(presence.user_id || "");
    if (id !== currentUserId) return;

    const now = Date.now();
    if (typeof presence.status === "string" && presence.status) {
      const nextStatus = presence.status;
      if (nextStatus !== accountStatus) tick(now);
      accountStatus = nextStatus;
    }

    applyOwnActivities(Array.isArray(presence.activities) ? presence.activities : [], "incoming presence");
  }

  function onOutgoingPresenceUpdate(payload) {
    if (!payload || !currentUserId || (settings.trackGames === false && settings.trackStreaming === false)) return;
    if (!Array.isArray(payload.activities)) return;
    applyOwnActivities(payload.activities, "outgoing gateway presence");
  }

  function getRangeTotal(days, field) {
    return rangeKeys(days).reduce((sum, key) => sum + number(record.days[key] && record.days[key][field]), 0);
  }

  function getRangeGameTotals(days) {
    const totals = {};
    for (const key of rangeKeys(days)) {
      const day = record.days[key];
      if (!day || !day.games) continue;
      for (const gameKey of Object.keys(day.games)) {
        if (!totals[gameKey]) totals[gameKey] = { seconds: 0, sessions: 0 };
        totals[gameKey].seconds += number(day.games[gameKey]);
        totals[gameKey].sessions += number(day.gameSessions && day.gameSessions[gameKey]);
      }
    }
    return totals;
  }

  function getRangePeople(days) {
    const totals = {};
    for (const key of rangeKeys(days)) {
      const day = record.days[key];
      if (!day || !day.dmPeople) continue;
      for (const id of Object.keys(day.dmPeople)) {
        if (!totals[id]) totals[id] = { sent: 0, received: 0 };
        totals[id].sent += number(day.dmPeople[id].sent);
        totals[id].received += number(day.dmPeople[id].received);
      }
    }
    return Object.keys(totals).map((id) => {
      const metadata = record.people[id] || {};
      const sent = totals[id].sent;
      const received = totals[id].received;
      return {
        id,
        name: metadata.name || metadata.username || `User ${id}`,
        username: metadata.username || "",
        sent,
        received,
        total: sent + received,
        lastMessageAt: number(metadata.lastMessageAt),
      };
    }).sort((a, b) => b.total - a.total || b.lastMessageAt - a.lastMessageAt);
  }

  function getRangeServers(days) {
    const totals = {};
    for (const key of rangeKeys(days)) {
      const day = record.days[key];
      if (!day || !day.servers) continue;
      for (const id of Object.keys(day.servers)) {
        totals[id] = number(totals[id]) + number(day.servers[id]);
      }
    }
    return Object.keys(totals).map((id) => {
      const metadata = record.guilds[id] || {};
      return {
        id,
        name: metadata.name || `Server ${id}`,
        sent: number(totals[id]),
        lastMessageAt: number(metadata.lastMessageAt),
      };
    }).sort((a, b) => b.sent - a.sent || b.lastMessageAt - a.lastMessageAt);
  }

  function accountRangeSections(days) {
    const people = getRangePeople(days);
    const servers = getRangeServers(days);
    const totalSent = getRangeTotal(days, "dmMessagesSent");
    const totalReceived = getRangeTotal(days, "dmMessagesReceived");
    const totalServerSent = getRangeTotal(days, "guildMessagesSent");
    const streaming = getRangeTotal(days, "streamingActivitySeconds");

    const contactsText = people.length
      ? people.slice(0, 20).map((person, index) => `${String(index + 1).padStart(2, "0")}. ${shortText(person.name, 50)}${person.username ? ` (@${shortText(person.username, 32)})` : ""}\n     ${fmt(person.total)} messages  •  ${fmt(person.sent)} sent  •  ${fmt(person.received)} received\n     Last interaction: ${dateTime(person.lastMessageAt)}`).join("\n\n")
      : "No direct-message contacts observed in this period. Contacts are tracked from your sent and received DM messages while Live Stats is enabled.";

    const serversText = servers.length
      ? servers.slice(0, 20).map((server, index) => `${String(index + 1).padStart(2, "0")}. ${shortText(server.name, 64)}\n     ${fmt(server.sent)} messages sent by you\n     Last message sent: ${dateTime(server.lastMessageAt)}`).join("\n\n")
      : "No server messages sent by your account were observed in this period. Server rankings count only messages whose author ID matches your signed-in Discord account.";

    return [
      {
        type: "select",
        title: "REPORT PERIOD",
        value: String(days),
        options: RANGE_OPTIONS,
        onChange: (value) => setDetailRange("account", value),
      },
      {
        type: "text",
        title: `MESSAGE SUMMARY  /  ${rangeLabel(days)}`,
        text: `DM messages sent by you: ${fmt(totalSent)}\nDM messages received from others: ${fmt(totalReceived)}\nTotal observed DM messages: ${fmt(totalSent + totalReceived)}\nUnique DM contacts: ${fmt(people.length)}\nServer messages sent by you: ${fmt(totalServerSent)}\nUnique servers you messaged: ${fmt(servers.length)}\nCurrent Discord streaming activity: ${activeStreaming ? activeStreaming.name : "None"}\nStreaming activity time: ${duration(streaming)}\n\nDM sent/received direction is determined by comparing each message author ID with your signed-in account ID. Server totals include only your own messages; other members' messages are excluded. Message content is never stored.`,
      },
      {
        type: "text",
        title: `PEOPLE YOU TALKED TO MOST  /  ${rangeLabel(days)}  /  TOP 20`,
        text: contactsText,
      },
      {
        type: "text",
        title: `SERVERS YOU MESSAGED MOST  /  ${rangeLabel(days)}  /  TOP 20`,
        text: serversText,
      },
    ];
  }

  function gameRangeSections(days) {
    const totals = getRangeGameTotals(days);
    const gameKeys = new Set(Object.keys(totals));
    if (activeGame) gameKeys.add(activeGame.key);
    const games = Array.from(gameKeys).map((key) => {
      const game = record.games[key] || {};
      return {
        key,
        name: game.name || key,
        seconds: number(totals[key] && totals[key].seconds),
        sessions: number(totals[key] && totals[key].sessions),
        lastPlayed: number(game.lastPlayed),
      };
    }).filter((game) => game.seconds > 0 || activeGame && game.key === activeGame.key).sort((a, b) => b.seconds - a.seconds);

    const totalSeconds = games.reduce((sum, game) => sum + game.seconds, 0);
    const totalSessions = games.reduce((sum, game) => sum + game.sessions, 0);
    const gamesText = games.length
      ? games.slice(0, 50).map((game, index) => `${String(index + 1).padStart(2, "0")}. ${shortText(game.name, 65)}${activeGame && activeGame.key === game.key ? "  •  PLAYING NOW" : ""}\n     ${duration(game.seconds)} played  •  ${fmt(game.sessions)} sessions in selected period\n     Last seen: ${dateTime(game.lastPlayed)}`).join("\n\n")
      : "No game activity observed during this period. Start or switch a game after enabling Live Stats so Discord publishes your current activity.";

    return [
      {
        type: "select",
        title: "REPORT PERIOD",
        value: String(days),
        options: RANGE_OPTIONS,
        onChange: (value) => setDetailRange("game", value),
      },
      {
        type: "text",
        title: `GAME SUMMARY  /  ${rangeLabel(days)}`,
        text: `Total tracked playtime: ${duration(totalSeconds)}\nGame sessions started: ${fmt(totalSessions)}\nUnique games played: ${fmt(games.length)}\nCurrently playing: ${activeGame ? activeGame.name : "None detected"}\nCurrent session: ${activeGame ? duration(activeGame.sessionSeconds) : "—"}`,
      },
      {
        type: "code",
        title: "GAMES RANKED BY PLAYTIME",
        monospace: true,
        text: gamesText,
      },
    ];
  }

  function uptimeRangeSections(days) {
    const runtime = getRangeTotal(days, "runtimeSeconds");
    const foreground = getRangeTotal(days, "foregroundSeconds");
    const active = getRangeTotal(days, "activeSeconds");
    const pcActive = getRangeTotal(days, "pcActiveSeconds");
    const trackingAgeDays = Math.min(days, Math.max(1, Math.ceil((Date.now() - number(record.trackingStartedAt, Date.now())) / 86400000) + 1));
    const average = runtime / trackingAgeDays;

    return [
      {
        type: "select",
        title: "REPORT PERIOD",
        value: String(days),
        options: RANGE_OPTIONS,
        onChange: (value) => setDetailRange("uptime", value),
      },
      {
        type: "text",
        title: `DISCORD USAGE  /  ${rangeLabel(days)}`,
        text: `Discord runtime while Live Stats was enabled: ${duration(runtime)}\nDiscord foreground time: ${duration(foreground)}\nActive Discord time (foreground + recent input): ${duration(active)}\nActive PC time (recent input, any foreground app): ${duration(pcActive)}\nAverage Discord runtime per tracked day: ${duration(average)}\nTracking coverage: ${trackingAgeDays} day(s) within this selected period\n\nRuntime measures time while this plugin is running inside Discord. Foreground and active-use measurements require the Windows helper. Gaps when the plugin is disabled or Discord is closed cannot be reconstructed.`,
      },
      {
        type: "text",
        title: "CURRENT SESSION",
        text: `Runtime this session: ${duration(sessionRuntimeSeconds)}\nDiscord foreground this session: ${duration(sessionForegroundSeconds)}\nActive Discord use this session: ${duration(sessionActiveSeconds)}\nWindows system uptime: ${pcFresh() && hasMetric(pcMetrics.systemUptimeSeconds) ? duration(pcMetrics.systemUptimeSeconds) : "Unavailable"}`,
      },
    ];
  }

  function pcFresh() {
    return settings.telemetryEnabled !== false && Boolean(pcMetrics && Date.now() - number(pcMetrics.timestampMs) <= 15000);
  }

  function latencySection() {
    const latencyAverage = apiLatencySamples.length
      ? apiLatencySamples.reduce((sum, value) => sum + value, 0) / apiLatencySamples.length
      : null;
    const latencyMinimum = apiLatencySamples.length ? Math.min(...apiLatencySamples) : null;
    const latencyMaximum = apiLatencySamples.length ? Math.max(...apiLatencySamples) : null;
    return {
      type: "text",
      title: "LATENCY",
      text: `Discord API round-trip: ${apiLatencyMs == null ? "Sampling…" : `${apiLatencyMs.toFixed(0)} ms`}\nRecent API RTT: ${latencyAverage == null ? "Unavailable" : `${latencyMinimum.toFixed(0)}–${latencyMaximum.toFixed(0)} ms (avg ${latencyAverage.toFixed(0)} ms)`}\nLocal telemetry request: ${pcFetchMs == null ? "Unavailable" : `${pcFetchMs.toFixed(1)} ms`}`,
    };
  }

  function pcPerformanceSections() {
    if (settings.telemetryEnabled === false) {
      return [
        { type: "notice", title: "PC TELEMETRY DISABLED", text: "Enable PC performance telemetry in Live Stats settings and start the local PowerShell helper." },
        latencySection(),
      ];
    }
    if (!pcFresh()) {
      return [
        {
          type: "notice",
          title: "LOCAL PC HELPER NOT CONNECTED",
          text: `${pcError}\n\nRun LiveStats-Local.ps1 in PowerShell. Configured endpoint: ${String(settings.telemetryEndpoint || DEFAULT_ENDPOINT)}. The dashboard contacts loopback only.`,
        },
        latencySection(),
      ];
    }

    const m = pcMetrics;
    return [
      {
        type: "code",
        title: "SYSTEM PERFORMANCE",
        monospace: true,
        text: `CPU USAGE       ${bar(m.systemCpuPercent)}\nRAM USAGE       ${bar(m.systemRamPercent)}\n                ${bytes(m.systemRamUsedBytes)} / ${bytes(m.systemRamTotalBytes)}\nGPU USAGE       ${bar(m.systemGpuPercent)}\nGPU DEDICATED   ${hasMetric(m.systemGpuDedicatedMB) ? `${Number(m.systemGpuDedicatedMB).toFixed(0)} MB allocated` : "Unavailable"}\n\nDISCORD CPU     ${bar(m.discordCpuPercent)}\nDISCORD RAM     ${bytes(m.discordWorkingSetBytes)} working set\nDISCORD PRIVATE ${bytes(m.discordPrivateBytes)}\nDISCORD GPU     ${bar(m.discordGpuPercent)}\nDISCORD VRAM    ${hasMetric(m.discordGpuDedicatedMB) ? `${Number(m.discordGpuDedicatedMB).toFixed(0)} MB dedicated` : "Unavailable"}\nGPU SHARED      ${hasMetric(m.discordGpuSharedMB) ? `${Number(m.discordGpuSharedMB).toFixed(0)} MB shared` : "Unavailable"}`,
      },
      {
        type: "text",
        title: "LATENCY & PROCESS DETAILS",
        text: `Discord API round-trip: ${apiLatencyMs == null ? "Sampling…" : `${apiLatencyMs.toFixed(0)} ms`}\nAPI RTT range (recent samples): ${apiLatencySamples.length ? `${Math.min(...apiLatencySamples).toFixed(0)}–${Math.max(...apiLatencySamples).toFixed(0)} ms (avg ${(apiLatencySamples.reduce((sum, value) => sum + value, 0) / apiLatencySamples.length).toFixed(0)} ms)` : "Unavailable"}\nLocal telemetry request: ${pcFetchMs == null ? "Unavailable" : `${pcFetchMs.toFixed(1)} ms`}\nDiscord processes detected: ${fmt(m.discordProcessCount)}\nForeground application: ${shortText(m.foregroundProcess || "Unknown", 80)}\nDiscord is foreground: ${m.discordForeground ? "Yes" : "No"}\nWindows input idle: ${m.userIdleSeconds == null ? "Unavailable" : `${Number(m.userIdleSeconds).toFixed(0)} seconds`}\nWindows uptime: ${m.systemUptimeSeconds == null ? "Unavailable" : duration(m.systemUptimeSeconds)}\nGPU adapters: ${shortText(m.gpuAdapterNames || "Unavailable", 180)}\nLast sample: ${dateTime(m.timestampMs)}`,
      },
      {
        type: "notice",
        title: "LATENCY EXPLANATION",
        text: "Discord API round-trip is the duration of a lightweight authenticated GET request to Discord, not the WebSocket heartbeat ping. Local telemetry request time measures the loopback helper request. GPU utilization and memory can be unavailable when the Windows performance provider or driver does not expose those counters.",
      },
    ];
  }

  function detailTitle(key) {
    if (key === "pc") return "PC Performance";
    if (key === "account") return "Account Activity";
    if (key === "game") return "Game Activity";
    return "Uptime";
  }

  function detailSections(key) {
    if (key === "pc") return pcPerformanceSections();
    if (key === "account") return accountRangeSections(detailRanges.account);
    if (key === "game") return gameRangeSections(detailRanges.game);
    if (key === "uptime") return uptimeRangeSections(detailRanges.uptime);
    return [];
  }

  function setDetailRange(key, value) {
    const parsed = Number(value);
    detailRanges[key] = [14, 30, 90].includes(parsed) ? parsed : 14;
    refreshDetail(key);
  }

  function floatingOptions(title, sections, width, position) {
    const options = {
      title: `Live Stats by Toxin.Zero  /  ${title}`,
      sections,
      width: width || 600,
      minWidth: 450,
      maxWidth: 820,
      maxHeight: 840,
      drag: "header",
      closable: true,
      minimizable: true,
    };
    if (position) {
      options.x = position.x;
      options.y = position.y;
    }
    return options;
  }

  function detailPosition(key) {
    const positions = {
      pc: { x: 52, y: 112 },
      account: { x: 116, y: 148 },
      game: { x: 180, y: 184 },
      uptime: { x: 244, y: 220 },
    };
    return positions[key] || { x: 52, y: 112 };
  }

  function openDetail(key) {
    if (unloading) return;
    if (!detailRanges[key] && key !== "pc") detailRanges[key] = 14;

    const existing = detailPages[key];
    if (existing && typeof existing.update === "function") {
      try {
        if (existing.update(floatingOptions(detailTitle(key), detailSections(key), key === "pc" ? 620 : 650, detailPosition(key)))) return;
      } catch (_) {}
      detailPages[key] = null;
    }

    const desktop = ["windows", "linux", "macos"].includes(phoenix.platform);
    if (desktop && phoenix.ui && typeof phoenix.ui.showFloatingPanel === "function") {
      try {
        detailPages[key] = phoenix.ui.showFloatingPanel(Object.assign(
          floatingOptions(detailTitle(key), detailSections(key), key === "pc" ? 620 : 650, detailPosition(key)),
          { onClose: () => { detailPages[key] = null; } }
        ));
        return;
      } catch (err) {
        log("warn", `Could not open ${key} detail window: ${err}`);
      }
    }

    if (phoenix.ui && typeof phoenix.ui.openPage === "function") {
      try {
        if (fallbackPage && typeof fallbackPage.close === "function") fallbackPage.close();
        fallbackPage = phoenix.ui.openPage({ title: detailTitle(key), sections: detailSections(key) });
      } catch (err) {
        log("warn", `Could not open detail page: ${err}`);
        toast(`Could not open ${detailTitle(key)}`);
      }
    } else {
      toast("Separate dashboard windows require Desktop Sunbird");
    }
  }

  function refreshDetail(key) {
    const handle = detailPages[key];
    if (!handle || typeof handle.update !== "function") return;
    try {
      handle.update(floatingOptions(detailTitle(key), detailSections(key), key === "pc" ? 620 : 650, detailPosition(key)));
    } catch (err) {
      log("debug", `Could not refresh ${key} window: ${err}`);
    }
  }

  function launcherSections() {
    return [
      {
        type: "text",
        title: "LIVE STATS  /  SYSTEM MONITOR",
        text: `${accountName()}\n${accountStatus.toUpperCase()}  •  ${pcFresh() ? "PC TELEMETRY CONNECTED" : "PC TELEMETRY OFFLINE"}\nChoose a dashboard to open its own floating window.`,
      },
      {
        type: "buttons",
        title: "PC PERFORMANCE & ACCOUNT ACTIVITY",
        buttons: [
          { label: "PC Performance", icon: "res://ic_mana_screen_system_requirements", primary: true, onPress: () => openDetail("pc") },
          { label: "Account Activity", icon: "res://ic_mana_chat_speak", onPress: () => openDetail("account") },
        ],
      },
      {
        type: "buttons",
        title: "GAME ACTIVITY & UPTIME",
        buttons: [
          { label: "Game Activity", icon: "res://ic_mana_mobile_phone_controller", onPress: () => openDetail("game") },
          { label: "Uptime", icon: "res://ic_mana_paper_clock", onPress: () => openDetail("uptime") },
        ],
      },
      {
        type: "buttons",
        align: "spread",
        buttons: [
          { label: "Copy full report", onPress: () => copyReport() },
          { label: "Reset this account", danger: true, onPress: () => resetData() },
        ],
      },
      {
        type: "notice",
        title: "TRACKING",
        text: "Local history is retained for up to 90 days. Select 2 weeks, 1 month or 3 months inside Account Activity, Game Activity and Uptime. No separate history dashboard is used.",
      },
    ];
  }

  function launcherOptions() {
    return floatingOptions("Overview", launcherSections(), 490, { x: 24, y: 80 });
  }

  function openLauncher() {
    if (unloading) return;
    const desktop = ["windows", "linux", "macos"].includes(phoenix.platform);
    if (launcherPanel && typeof launcherPanel.update === "function") {
      try {
        if (launcherPanel.update(launcherOptions())) return;
      } catch (_) {}
      launcherPanel = null;
    }

    if (desktop && phoenix.ui && typeof phoenix.ui.showFloatingPanel === "function") {
      try {
        launcherPanel = phoenix.ui.showFloatingPanel(Object.assign(launcherOptions(), {
          header: [{ type: "badge", text: pcFresh() ? "PC LINKED" : "PC OFFLINE", color: pcFresh() ? 0x23A55A : 0xD83C3E }],
          onClose: () => { launcherPanel = null; },
        }));
        return;
      } catch (err) {
        log("warn", `Could not open Live Stats launcher: ${err}`);
      }
    }

    if (phoenix.ui && typeof phoenix.ui.openPage === "function") {
      try {
        fallbackPage = phoenix.ui.openPage({ title: "Live Stats", sections: launcherSections() });
      } catch (err) {
        log("warn", `Could not open launcher page: ${err}`);
        toast("Live Stats could not open on this Sunbird build");
      }
    }
  }

  function refreshAllWindows() {
    if (unloading) return;
    if (launcherPanel && typeof launcherPanel.update === "function") {
      try {
        launcherPanel.update(launcherOptions());
        if (typeof launcherPanel.setHeader === "function") {
          launcherPanel.setHeader([{ type: "badge", text: pcFresh() ? "PC LINKED" : "PC OFFLINE", color: pcFresh() ? 0x23A55A : 0xD83C3E }]);
        }
      } catch (err) {
        log("debug", `Launcher refresh failed: ${err}`);
      }
    }
    for (const key of ["pc", "account", "game", "uptime"]) refreshDetail(key);
  }

  function validEndpoint(value) {
    const match = String(value || "").trim().match(/^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/stats\/?$/i);
    if (!match) return false;
    const port = Number(match[1]);
    return Number.isInteger(port) && port >= 1024 && port <= 65535;
  }

  async function fetchPcMetrics() {
    if (unloading || pcFetchBusy || settings.telemetryEnabled === false) return;
    const configuredEndpoint = String(settings.telemetryEndpoint || DEFAULT_ENDPOINT).trim();
    const endpoint = configuredEndpoint === LEGACY_DEFAULT_ENDPOINT ? DEFAULT_ENDPOINT : configuredEndpoint;
    if (!validEndpoint(endpoint)) {
      pcError = "Invalid endpoint. Only http://127.0.0.1:<port>/stats is accepted.";
      return;
    }
    if (typeof phoenix.fetch !== "function") {
      pcError = "phoenix.fetch() is unavailable in this Sunbird build.";
      return;
    }

    pcFetchBusy = true;
    const started = Date.now();
    try {
      const response = await phoenix.fetch(endpoint, { headers: { Accept: "application/json" } });
      pcFetchMs = Date.now() - started;
      if (!response || !response.ok || typeof response.json !== "function") {
        throw new Error(`Helper returned HTTP ${response ? response.status : "unknown"}`);
      }
      const incoming = response.json();
      if (!incoming || incoming.service !== "LiveStatsLocal" || Number(incoming.version) !== 1) {
        throw new Error("Unexpected helper response. Use the LiveStats-Local.ps1 companion.");
      }
      const receivedAt = Date.now();
      pcMetrics = Object.assign({}, incoming, {
        timestampMs: incoming.timestamp ? (Date.parse(incoming.timestamp) || receivedAt) : receivedAt,
      });
      pcError = "Connected to the local Windows helper.";
    } catch (err) {
      pcError = String(err && err.message ? err.message : err);
      if (pcMetrics && Date.now() - number(pcMetrics.timestampMs) > 15000) pcMetrics = null;
    } finally {
      pcFetchBusy = false;
    }
  }

  async function sampleApiLatency(force) {
    if (unloading || apiLatencyBusy || !currentUserId || !phoenix.discord || typeof phoenix.discord.get !== "function") return;
    if (!force && Date.now() - lastApiLatencyAt < API_LATENCY_INTERVAL_MS) return;
    apiLatencyBusy = true;
    lastApiLatencyAt = Date.now();
    const started = Date.now();
    try {
      const response = await phoenix.discord.get("/users/@me");
      if (!response || !response.ok) throw new Error(`Discord API returned HTTP ${response ? response.status : "unknown"}`);
      apiLatencyMs = Date.now() - started;
      apiLatencySamples.push(apiLatencyMs);
      if (apiLatencySamples.length > 10) apiLatencySamples.shift();
    } catch (err) {
      log("debug", `Discord API latency sample failed: ${err}`);
    } finally {
      apiLatencyBusy = false;
    }
  }

  async function fetchProfile() {
    if (!currentUserId || !phoenix.discord || typeof phoenix.discord.get !== "function") return;
    try {
      const response = await phoenix.discord.get("/users/@me");
      if (!response || !response.ok || !response.json) return;
      const user = response.json();
      if (!user || String(user.id) !== currentUserId) return;
      record.profile = Object.assign(record.profile || {}, {
        id: String(user.id),
        username: String(user.username || ""),
        globalName: String(user.global_name || user.globalName || ""),
        createdAt: snowflakeCreatedAt(user.id),
        premiumType: number(user.premium_type),
      });
      saveData(false);
    } catch (err) {
      log("debug", `Profile unavailable: ${err}`);
    }
  }

  function onReady(payload) {
    if (!payload || !payload.user || !payload.user.id) return;
    const userId = String(payload.user.id);
    if (userId !== currentUserId) switchAccount(userId);
    if (payload.user.username || payload.user.global_name) {
      record.profile.username = String(payload.user.username || record.profile.username || "");
      record.profile.globalName = String(payload.user.global_name || record.profile.globalName || "");
      record.profile.createdAt = snowflakeCreatedAt(userId) || record.profile.createdAt;
      saveData(false);
    }
  }

  function switchAccount(userId) {
    const next = String(userId || "");
    if (!next || next === currentUserId) return;
    tick(Date.now());
    saveData(true);
    currentUserId = next;
    record = getRecord(next);
    activeGame = null;
    activeStreaming = null;
    pcMetrics = null;
    sessionRuntimeSeconds = 0;
    sessionForegroundSeconds = 0;
    sessionActiveSeconds = 0;
    lastTickAt = Date.now();
    accountStatus = "unknown";
    dmChannels = {};
    dmChannelLookups = {};
    guildLookups = {};
    processedMessages = [];
    processedMessageSet = new Set();
    ensureDay(dateKey(Date.now()));
    saveData(true);
    fetchProfile();
    refreshAllWindows();
  }

  function tick(nowValue) {
    if (!record) return;
    const now = number(nowValue, Date.now());
    let elapsed = now - lastTickAt;
    lastTickAt = now;
    if (!Number.isFinite(elapsed) || elapsed <= 0) return;
    elapsed = Math.min(elapsed, MAX_CREDIT_MS);

    let cursor = now - elapsed;
    while (cursor < now) {
      const key = dateKey(cursor);
      const end = Math.min(now, nextMidnight(cursor));
      const seconds = Math.max(0, (end - cursor) / 1000);
      const day = ensureDay(key);
      day.runtimeSeconds += seconds;
      sessionRuntimeSeconds += seconds;

      const metricsFresh = pcFresh();
      const idleLimit = Math.max(30, number(settings.idleThreshold, 300));
      const inputActive = metricsFresh && pcMetrics.userIdleSeconds !== null && number(pcMetrics.userIdleSeconds, Infinity) < idleLimit;

      if (inputActive) day.pcActiveSeconds += seconds;

      if (settings.trackForeground !== false && metricsFresh && pcMetrics.discordForeground) {
        day.foregroundSeconds += seconds;
        sessionForegroundSeconds += seconds;
        if (inputActive) {
          day.activeSeconds += seconds;
          sessionActiveSeconds += seconds;
        }
      }

      if (activeGame && settings.trackGames !== false) {
        activeGame.sessionSeconds += seconds;
        const game = record.games[activeGame.key];
        if (game) {
          game.totalSeconds = number(game.totalSeconds) + seconds;
          game.lastPlayed = end;
        }
        day.gameSeconds += seconds;
        day.games[activeGame.key] = number(day.games[activeGame.key]) + seconds;
      }

      if (activeStreaming && settings.trackStreaming !== false) {
        day.streamingActivitySeconds += seconds;
      }

      cursor = end;
    }

    saveData(false);
  }

  async function resetData() {
    try {
      const choice = await phoenix.ui.choose({
        title: "Reset Live Stats data?",
        message: "This clears saved usage, DM contacts, your server message counts, game history and uptime for the current Discord account.",
        options: ["Cancel", { label: "Reset this account", danger: true }],
      });
      if (choice !== 1) return;
      record = emptyRecord(currentUserId || "unknown");
      data.accounts[currentUserId || "unknown"] = record;
      activeGame = null;
      activeStreaming = null;
      sessionRuntimeSeconds = 0;
      sessionForegroundSeconds = 0;
      sessionActiveSeconds = 0;
      lastTickAt = Date.now();
      ensureDay(dateKey(Date.now()));
      saveData(true);
      refreshAllWindows();
      toast("Live Stats data reset for this account");
    } catch (err) {
      log("warn", `Reset failed: ${err}`);
      toast("Could not reset Live Stats data");
    }
  }

  function copyReport() {
    try {
      tick(Date.now());
      const report = {
        exportedAt: new Date().toISOString(),
        account: record.profile,
        trackingStartedAt: record.trackingStartedAt,
        ranges: {
          days14: {
            dmSent: getRangeTotal(14, "dmMessagesSent"),
            dmReceived: getRangeTotal(14, "dmMessagesReceived"),
            serverMessagesSent: getRangeTotal(14, "guildMessagesSent"),
            streamingSeconds: getRangeTotal(14, "streamingActivitySeconds"),
            runtimeSeconds: getRangeTotal(14, "runtimeSeconds"),
          },
          days30: {
            dmSent: getRangeTotal(30, "dmMessagesSent"),
            dmReceived: getRangeTotal(30, "dmMessagesReceived"),
            serverMessagesSent: getRangeTotal(30, "guildMessagesSent"),
            streamingSeconds: getRangeTotal(30, "streamingActivitySeconds"),
            runtimeSeconds: getRangeTotal(30, "runtimeSeconds"),
          },
          days90: {
            dmSent: getRangeTotal(90, "dmMessagesSent"),
            dmReceived: getRangeTotal(90, "dmMessagesReceived"),
            serverMessagesSent: getRangeTotal(90, "guildMessagesSent"),
            streamingSeconds: getRangeTotal(90, "streamingActivitySeconds"),
            runtimeSeconds: getRangeTotal(90, "runtimeSeconds"),
          },
        },
        games: record.games,
        people: record.people,
        guilds: record.guilds,
        pcTelemetry: pcFresh() ? pcMetrics : { status: "offline" },
        latency: { discordApiRoundTripMs: apiLatencyMs, samples: apiLatencySamples },
        privacy: "Only local message counts and user/server IDs and display names are stored. Message content is never stored.",
      };
      phoenix.ui.copy(JSON.stringify(report, null, 2));
      toast("Live Stats report copied");
    } catch (err) {
      log("warn", `Could not copy report: ${err}`);
      toast("Could not copy Live Stats report");
    }
  }

  function subscribe(name, callback) {
    try {
      const event = phoenix.gateway && phoenix.gateway[name];
      if (event && typeof phoenix.on === "function") phoenix.on(event, callback);
      else log("debug", `Gateway event ${name} is unavailable in this build`);
    } catch (err) {
      log("debug", `Could not subscribe to ${name}: ${err}`);
    }
  }

  function registerGatewayEvents() {
    if (!phoenix.gateway || typeof phoenix.on !== "function") {
      log("warn", "Gateway API unavailable; Discord activity tracking is limited");
      return;
    }
    subscribe("ready", onReady);
    subscribe("messageCreate", onMessageCreate);
    subscribe("presenceUpdate", onPresenceUpdate);

    if (phoenix.gateway && typeof phoenix.gateway.onSend === "function") {
      try {
        phoenix.gateway.onSend(3, onOutgoingPresenceUpdate);
        log("info", "Listening for your own outgoing presence updates to detect active games.");
      } catch (err) {
        log("warn", `Could not subscribe to outgoing presence updates: ${err}`);
      }
    } else {
      log("warn", "Outgoing presence monitoring is unavailable; live game detection may be limited on this build.");
    }
  }

  function startRefreshLoop() {
    (async () => {
      while (!unloading) {
        const started = Date.now();
        await fetchPcMetrics();
        tick(Date.now());
        if (Date.now() - lastApiLatencyAt >= API_LATENCY_INTERVAL_MS) sampleApiLatency(false);
        refreshAllWindows();
        const wait = Math.max(100, REFRESH_MS - (Date.now() - started));
        try {
          await phoenix.sleep(wait);
        } catch (err) {
          log("warn", `Refresh loop stopped: ${err}`);
          return;
        }
      }
    })().catch((err) => log("warn", `Refresh loop failed: ${err}`));
  }

  currentUserId = currentId();
  record = getRecord(currentUserId || "unknown");
  ensureDay(dateKey(Date.now()));

  try {
    if (phoenix.ui && typeof phoenix.ui.addHeaderButton === "function") {
      removeHeaderButton = phoenix.ui.addHeaderButton({
        icon: "res://ic_mana_paper_clock",
        label: "Live Stats",
        priority: 0,
        onPress: () => openLauncher(),
      });
    }
  } catch (err) {
    log("warn", `Could not register Live Stats header button: ${err}`);
  }

  registerGatewayEvents();

  if (typeof phoenix.onAccountSwitch === "function") {
    try {
      phoenix.onAccountSwitch((userId) => switchAccount(String(userId || "")));
    } catch (err) {
      log("debug", `Account switch listener unavailable: ${err}`);
    }
  }

  fetchProfile();
  sampleApiLatency(true);
  startRefreshLoop();
  saveData(true);

  phoenix.onUnload(() => {
    tick(Date.now());
    saveData(true);
    unloading = true;

    if (typeof removeHeaderButton === "function") {
      try { removeHeaderButton(); } catch (_) {}
      removeHeaderButton = null;
    }

    if (launcherPanel && typeof launcherPanel.close === "function") {
      try { launcherPanel.close(); } catch (_) {}
      launcherPanel = null;
    }

    for (const key of Object.keys(detailPages)) {
      const handle = detailPages[key];
      if (handle && typeof handle.close === "function") {
        try { handle.close(); } catch (_) {}
      }
      detailPages[key] = null;
    }

    if (fallbackPage && typeof fallbackPage.close === "function") {
      try { fallbackPage.close(); } catch (_) {}
      fallbackPage = null;
    }
  });
})();
