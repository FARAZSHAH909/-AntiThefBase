(() => {
  const DEFAULT_RTDB = "https://stealthapp-50da2-default-rtdb.firebaseio.com";
  const MIN_VALID_EPOCH_MS = 1577836800000; // Jan 1, 2020 (guards pre-NTP 2008 device timestamps)

  const STORAGE_KEYS = {
    url: "at_rtdb_url",
    token: "at_rtdb_token",
    pollSec: "at_poll_sec",
    device: "at_selected_device",
    view: "at_active_view",
    layer: "at_map_layer",
    range: "at_time_range",
    follow: "at_follow_live",
    trail: "at_show_trail",
    ownerEmail: "at_owner_email",
    trustedPhone: "at_trusted_phone",
    appsScriptUrl: "at_apps_script_url",
    sessionRole: "at_session_role",
    sessionDeviceId: "at_session_device_id",
  };

  let sessionRole = localStorage.getItem(STORAGE_KEYS.sessionRole) || ""; // "device" | "admin"
  let lockedDeviceId = localStorage.getItem(STORAGE_KEYS.sessionDeviceId) || "";
  // Held in sessionStorage only so we can cryptographically verify ATLOC relay signatures in-browser
  let sessionPairingKey = sessionStorage.getItem("at_session_pkey") || "";
  const relaySigCache = new Map(); // cacheKey -> "verified" | "invalid"

  async function sha256Hex(raw) {
    const normalized = String(raw || "").trim().toUpperCase().replace(/[-\s]/g, "");
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  async function verifyRelayPacketSig(deviceId, rawPacket) {
    if (!sessionPairingKey || !rawPacket || !rawPacket.relay_sig) return "unverified";
    const ts = Number(rawPacket.timestamp || 0);
    const lat = Number(rawPacket.lat ?? rawPacket.latitude);
    const lng = Number(rawPacket.lng ?? rawPacket.longitude);
    const sig = String(rawPacket.relay_sig || "").trim().toUpperCase();
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !ts || !sig) return "invalid";
    const cacheKey = `${deviceId}|${ts}|${sig}`;
    if (relaySigCache.has(cacheKey)) return relaySigCache.get(cacheKey);
    const normKey = String(sessionPairingKey).trim().toUpperCase().replace(/[-\s]/g, "");
    const coords = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    const material = `${String(deviceId).trim()}|${normKey}|${ts}|${coords}`;
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
    const computed = Array.from(new Uint8Array(buf)).slice(0, 4).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    const verdict = computed === sig ? "verified" : "invalid";
    relaySigCache.set(cacheKey, verdict);
    return verdict;
  }

  function deviceCfgKey(id, field) {
    return `at_devcfg_${id}_${field}`;
  }

  function loadDeviceAlertFields() {
    if (!activeDeviceId) {
      $("alertEmailInput").value = "";
      $("alertPhoneInput").value = "";
      $("alertScriptUrlInput").value = "";
      return;
    }
    const devCfg = devicesData[activeDeviceId]?.config || {};
    $("alertEmailInput").value = devCfg.owner_email || localStorage.getItem(deviceCfgKey(activeDeviceId, "email")) || "";
    $("alertPhoneInput").value = devCfg.trusted_phone || localStorage.getItem(deviceCfgKey(activeDeviceId, "phone")) || "";
    $("alertScriptUrlInput").value = devCfg.apps_script_url || localStorage.getItem(deviceCfgKey(activeDeviceId, "script")) || "";
  }

  let config = {
    rtdbUrl: localStorage.getItem(STORAGE_KEYS.url) || DEFAULT_RTDB,
    authToken: localStorage.getItem(STORAGE_KEYS.token) || "",
    pollSec: Math.max(3, Number(localStorage.getItem(STORAGE_KEYS.pollSec)) || 8),
    ownerEmail: localStorage.getItem(STORAGE_KEYS.ownerEmail) || "",
    trustedPhone: localStorage.getItem(STORAGE_KEYS.trustedPhone) || "",
    appsScriptUrl: localStorage.getItem(STORAGE_KEYS.appsScriptUrl) || "",
  };

  let devicesData = {};
  let activeDeviceId = localStorage.getItem(STORAGE_KEYS.device) || "";
  let activeView = localStorage.getItem(STORAGE_KEYS.view) || "tracker";
  let activeLayer = localStorage.getItem(STORAGE_KEYS.layer) || "hybrid";
  let activeRange = localStorage.getItem(STORAGE_KEYS.range) || "all";
  let followLive = localStorage.getItem(STORAGE_KEYS.follow) !== "false";
  let showTrail = localStorage.getItem(STORAGE_KEYS.trail) !== "false";

  let filteredHistoryAsc = [];
  let visibleTableLimit = 50;
  let focusedTimestamp = null;
  let lastRenderSignature = "";
  let pollTimer = null;
  let sseSource = null;
  let playbackTimer = null;
  let hasAutoCentered = false;
  let isManualPlayback = false;

  // Map tile definitions
  const TILE_LAYERS = {
    streets: L.tileLayer("https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Maps",
    }),
    dark: L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 20,
      attribution: "&copy; OpenStreetMap &copy; CARTO",
    }),
    satellite: L.tileLayer("https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Satellite",
    }),
    hybrid: L.tileLayer("https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Hybrid",
    }),
  };

  const initialLayer = TILE_LAYERS[activeLayer] || TILE_LAYERS.hybrid;
  const map = L.map("map", {
    center: [24.8607, 67.0011],
    zoom: 12,
    zoomControl: true,
    layers: [initialLayer],
  });

  let currentBaseLayer = initialLayer;
  const overlaysGroup = L.layerGroup().addTo(map);
  let playbackMarker = null;

  // Dedicated independent SMS Relay Map (strictly separated from main Live GPS map)
  const RELAY_TILE_URLS = {
    hybrid: ["https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", "Google Hybrid"],
    streets: ["https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", "Google Maps"],
    dark: ["https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", "&copy; OpenStreetMap &copy; CARTO"],
  };
  let relayMap = null;
  let relayBaseLayer = null;
  let relayOverlaysGroup = null;
  let relayPointsAsc = [];
  let relayFollowLive = true;
  let relayHasCentered = false;
  let relayPlaybackTimer = null;
  let relayPlaybackMarker = null;
  let relayActiveLayer = "hybrid";

  function ensureRelayMap() {
    const el = $("relayMap");
    if (!el) return null;
    if (relayMap) return relayMap;
    const [url, attr] = RELAY_TILE_URLS[relayActiveLayer] || RELAY_TILE_URLS.hybrid;
    relayBaseLayer = L.tileLayer(url, { maxZoom: 21, attribution: attr });
    relayMap = L.map(el, {
      center: [24.8607, 67.0011],
      zoom: 12,
      zoomControl: true,
      layers: [relayBaseLayer],
    });
    relayOverlaysGroup = L.layerGroup().addTo(relayMap);
    return relayMap;
  }

  function renderRelayMap(pointsDesc) {
    relayPointsAsc = [...pointsDesc].sort((a, b) => a.timestamp - b.timestamp);
    const totalCount = relayPointsAsc.length;
    let totalMeters = 0;
    for (let i = 1; i < relayPointsAsc.length; i++) {
      const d = haversineMeters(
        relayPointsAsc[i - 1].lat, relayPointsAsc[i - 1].lng,
        relayPointsAsc[i].lat, relayPointsAsc[i].lng
      );
      if (d < 50000) totalMeters += d;
    }

    const statsLine = $("relayStatsLine");
    const distBadge = $("relayDistBadge");
    if (distBadge) distBadge.textContent = `${(totalMeters / 1000).toFixed(2)} km`;
    if (statsLine) {
      if (totalCount === 0) {
        statsLine.textContent = "Waiting for offline SMS relay fixes…";
      } else {
        const first = relayPointsAsc[0];
        const last = relayPointsAsc[totalCount - 1];
        statsLine.textContent = `Start: ${formatFullDateTime(first.timestamp)} → Latest: ${formatTimeAgo(last.timestamp)} • ${last.battery >= 0 ? `${last.battery}%` : "--"} ${last.network}`;
      }
    }

    const rSlider = $("relayPlaybackSlider");
    if (rSlider && !relayPlaybackTimer) {
      const maxIdx = Math.max(0, totalCount - 1);
      rSlider.max = String(maxIdx);
      rSlider.value = String(maxIdx);
      if ($("relayPlaybackIndex")) $("relayPlaybackIndex").textContent = totalCount ? `${totalCount} / ${totalCount}` : "0 / 0";
      if ($("relayPlaybackTime")) {
        $("relayPlaybackTime").textContent = totalCount
          ? `${formatFullDateTime(relayPointsAsc[totalCount - 1].timestamp)} • ${relayPointsAsc[totalCount - 1].relayedFrom || "relay"}`
          : "Relay Route Ready";
      }
    }

    const rMap = ensureRelayMap();
    if (!rMap || !relayOverlaysGroup) return;
    relayOverlaysGroup.clearLayers();
    if (relayPointsAsc.length === 0) return;

    // Cyan dashed route line showing exact start -> latest movement
    if (relayPointsAsc.length > 1) {
      L.polyline(relayPointsAsc.map((p) => [p.lat, p.lng]), {
        color: "#38bdf8",
        weight: 4,
        opacity: 0.9,
        dashArray: "7 6",
      }).addTo(relayOverlaysGroup);
    }

    relayPointsAsc.forEach((p, idx) => {
      const isStart = idx === 0;
      const isLatest = idx === relayPointsAsc.length - 1;
      const vBadge = p.relayVerified ? "VERIFIED KEY" : "VIA SMS RELAY";
      const popupHtml = `<div style="color:#0f172a;font-size:12px;line-height:1.45;">
        <b>${isLatest ? "Latest Relay Fix" : isStart ? "Start Point" : `Relay Fix #${idx + 1}`}</b>
        <br><span style="color:#0284c7;font-weight:700;">${vBadge}</span>
        <br>From: <b>${escapeHtml(p.relayedFrom || "unknown")}</b>
        <br>Time: ${escapeHtml(formatFullDateTime(p.timestamp))}
        <br>Battery: ${p.battery >= 0 ? `${p.battery}%` : "--"} • ${escapeHtml(p.network)}
        <br><a href="https://www.google.com/maps?q=${p.lat},${p.lng}" target="_blank" rel="noopener noreferrer">Open Google Maps</a>
      </div>`;

      if (isLatest) {
        const icon = L.divIcon({
          className: "stealth-live-marker",
          html: `<div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
            <span style="position:absolute;width:28px;height:28px;border-radius:9999px;background:rgba(56,189,248,0.38);animation:stealthPulsePing 1.6s cubic-bezier(0,0,0.2,1) infinite;"></span>
            <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:#0ea5e9;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></span>
          </div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14],
        });
        L.marker([p.lat, p.lng], { icon }).bindPopup(popupHtml).addTo(relayOverlaysGroup);
      } else if (isStart) {
        const startIcon = L.divIcon({
          className: "relay-start-marker",
          html: `<div style="width:22px;height:22px;border-radius:9999px;background:#10b981;border:2px solid #fff;color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.4);">S</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });
        L.marker([p.lat, p.lng], { icon: startIcon }).bindPopup(popupHtml).addTo(relayOverlaysGroup);
      } else {
        L.circleMarker([p.lat, p.lng], {
          radius: 5,
          color: "#38bdf8",
          fillColor: "#0c4a6e",
          fillOpacity: 0.92,
          weight: 2,
        }).bindPopup(popupHtml).addTo(relayOverlaysGroup);
      }
    });

    const latestPt = relayPointsAsc[relayPointsAsc.length - 1];
    if (activeView === "smstracker" && (relayFollowLive || !relayHasCentered)) {
      relayHasCentered = true;
      if (relayPointsAsc.length > 1) {
        rMap.fitBounds(L.latLngBounds(relayPointsAsc.map((p) => [p.lat, p.lng])), { padding: [36, 36], maxZoom: 16 });
      } else {
        rMap.setView([latestPt.lat, latestPt.lng], 16, { animate: true });
      }
    }
  }

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function cleanUrl(u) {
    return (u || DEFAULT_RTDB).trim().replace(/\/+$/, "");
  }

  function authQuery() {
    return config.authToken ? `?auth=${encodeURIComponent(config.authToken)}` : "";
  }

  function formatFullDateTime(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num <= 0) return "Unknown";
    return new Date(num).toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function formatTimeAgo(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num < MIN_VALID_EPOCH_MS) return "Clock unsynced";
    const diff = Date.now() - num;
    if (diff < 0) return "Just now";
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    return `${days}d ago`;
  }

  function formatDuration(ms) {
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `${mins} min`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function normalizePoint(raw, fallbackKey) {
    if (!raw || typeof raw !== "object") return null;
    const lat = Number(raw.lat ?? raw.latitude);
    const lng = Number(raw.lng ?? raw.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    let ts = Number(raw.timestamp || raw.fix_time || fallbackKey);
    if (!Number.isFinite(ts) || ts <= 0) ts = Date.now();
    const isClockValid = ts >= MIN_VALID_EPOCH_MS;

    return {
      lat,
      lng,
      accuracy: Number(raw.accuracy_m ?? raw.accuracy ?? 0),
      provider: String(raw.provider || "fused"),
      battery: Number(raw.battery_pct ?? raw.battery ?? -1),
      network: String(raw.network || "UNKNOWN"),
      trigger: String(raw.trigger || "continuous"),
      model: raw.model ? String(raw.model) : null,
      armed: typeof raw.armed === "boolean" ? raw.armed : null,
      fakeShutdown: typeof raw.fake_shutdown === "boolean" ? raw.fake_shutdown : null,
      timestamp: ts,
      isClockValid,
      source: String(raw.source || raw.provider || "direct"),
      relayedFrom: raw.relayed_from ? String(raw.relayed_from) : "",
      relayedByDevice: raw.relayed_by_device ? String(raw.relayed_by_device) : "",
      relaySig: raw.relay_sig ? String(raw.relay_sig).toUpperCase() : "",
    };
  }

  function setConnectionState(online, label, detail) {
    const pill = $("liveRtdbPill");
    const pillText = $("livePillText");
    const sideBadge = $("sidebarConnBadge");
    const kpiConn = $("kpiConnState");
    const notice = $("noticeBanner");

    if (online) {
      pill.classList.remove("offline");
      pillText.textContent = label || "LIVE RTDB";
      sideBadge.className = "status-pill live";
      sideBadge.textContent = "LIVE";
      kpiConn.textContent = label || "Live Connected";
      kpiConn.className = "metric-value emerald-text";
      if (notice) notice.hidden = true;
    } else {
      pill.classList.add("offline");
      pillText.textContent = label || "OFFLINE";
      sideBadge.className = "status-pill warn";
      sideBadge.textContent = "RETRY";
      kpiConn.textContent = label || "Reconnecting...";
      kpiConn.className = "metric-value";
      if (notice) notice.hidden = true;
    }
  }

  function stopPlayback() {
    if (playbackTimer) {
      clearInterval(playbackTimer);
      playbackTimer = null;
    }
    isManualPlayback = false;
    const playBtn = $("playBtn");
    if (playBtn) {
      playBtn.innerHTML = `<i data-lucide="play" id="playIcon"></i>`;
      lucide.createIcons();
    }
    if (playbackMarker) {
      map.removeLayer(playbackMarker);
      playbackMarker = null;
    }
  }

  function detectStopPoints(pointsAsc) {
    const stops = [];
    const valid = pointsAsc.filter((p) => p.isClockValid);
    if (valid.length < 2) return stops;

    let anchor = valid[0];
    let startTs = anchor.timestamp;
    let endTs = anchor.timestamp;
    let count = 1;

    for (let i = 1; i < valid.length; i++) {
      const p = valid[i];
      if (haversineMeters(anchor.lat, anchor.lng, p.lat, p.lng) <= 60) {
        endTs = p.timestamp;
        count++;
      } else {
        if (count >= 2 && endTs - startTs >= 4 * 60000) {
          stops.push({ ...anchor, startTs, endTs, durationMs: endTs - startTs });
        }
        anchor = p;
        startTs = p.timestamp;
        endTs = p.timestamp;
        count = 1;
      }
    }
    if (count >= 2 && endTs - startTs >= 4 * 60000) {
      stops.push({ ...anchor, startTs, endTs, durationMs: endTs - startTs });
    }
    return stops;
  }

  function filterByRange(pointsAsc, latestPt) {
    if (activeRange === "current") {
      return latestPt ? [latestPt] : [];
    }
    if (activeRange === "all") return pointsAsc;
    const now = Date.now();
    const ranges = {
      "1h": 3600e3,
      "6h": 6 * 3600e3,
      "24h": 24 * 3600e3,
      "7d": 7 * 24 * 3600e3,
    };
    const cutoff = now - (ranges[activeRange] || 0);
    return pointsAsc.filter((p) => p.isClockValid && p.timestamp >= cutoff);
  }

  function buildPopupHtml(title, point, extraLine) {
    const gmaps = `https://www.google.com/maps?q=${point.lat},${point.lng}`;
    return `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-width:205px;color:#0f172a;">
        <div style="font-weight:700;font-size:13px;color:#059669;margin-bottom:4px;">${escapeHtml(title)}</div>
        <div style="font-size:11px;color:#334155;">${escapeHtml(formatFullDateTime(point.timestamp))}</div>
        <div style="font-size:11px;font-family:monospace;margin-top:4px;">${point.lat.toFixed(6)}, ${point.lng.toFixed(6)}</div>
        <div style="font-size:11px;color:#475569;margin-top:2px;">Acc: ±${Math.round(point.accuracy)}m • ${escapeHtml(point.provider)} • ${escapeHtml(point.network)}</div>
        ${extraLine ? `<div style="font-size:11px;color:#475569;margin-top:2px;">${escapeHtml(extraLine)}</div>` : ""}
        <a href="${gmaps}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:6px;color:#059669;font-weight:600;font-size:11px;text-decoration:underline;">Open in Google Maps &rarr;</a>
      </div>
    `;
  }

  function getDeviceLastActivityMs(dev) {
    const statusTs = Number(dev?.status?.last_seen || 0);
    const locTs = Number(dev?.location?.timestamp || 0);
    return Math.max(
      Number.isFinite(statusTs) ? statusTs : 0,
      Number.isFinite(locTs) ? locTs : 0
    );
  }

  function syncDeviceSelectOptions() {
    const wrap = $("deviceSelectWrap");
    if (wrap) {
      wrap.hidden = sessionRole !== "admin";
    }
    const select = $("deviceSelect");

    // Strictly isolate non-admin sessions to their single paired phone
    if (sessionRole === "device") {
      activeDeviceId = lockedDeviceId;
      if (devicesData[activeDeviceId]) {
        const model = devicesData[activeDeviceId]?.location?.model || devicesData[activeDeviceId]?.status?.model || "My Phone";
        select.innerHTML = `<option value="${escapeHtml(activeDeviceId)}">${escapeHtml(model)}</option>`;
        select.value = activeDeviceId;
      }
      return;
    }

    const ids = Object.keys(devicesData).sort(
      (a, b) => getDeviceLastActivityMs(devicesData[b]) - getDeviceLastActivityMs(devicesData[a])
    );

    if (ids.length === 0) {
      select.innerHTML = `<option value="">No tracked devices yet</option>`;
      activeDeviceId = "";
      return;
    }

    const newestId = ids[0];
    const currentTs = activeDeviceId ? getDeviceLastActivityMs(devicesData[activeDeviceId]) : 0;
    const newestTs = getDeviceLastActivityMs(devicesData[newestId]);
    // Auto-select the newest live device if nothing is selected, missing, or saved device is old/stale (>15 min behind)
    if (!activeDeviceId || !devicesData[activeDeviceId] || (newestId !== activeDeviceId && newestTs - currentTs > 15 * 60000)) {
      activeDeviceId = newestId;
      localStorage.setItem(STORAGE_KEYS.device, activeDeviceId);
    }

    const sig = ids.map((id) => `${id}:${devicesData[id]?.location?.model || ""}:${Math.floor(getDeviceLastActivityMs(devicesData[id]) / 60000)}`).join("|");
    if (select.dataset.sig !== sig) {
      select.dataset.sig = sig;
      select.innerHTML = ids
        .map((id) => {
          const model = devicesData[id]?.location?.model || devicesData[id]?.status?.model || "Android";
          const ts = getDeviceLastActivityMs(devicesData[id]);
          const ageLabel = ts > 0 && Date.now() - ts < 5 * 60000 ? "LIVE" : ts > 0 ? formatTimeAgo(ts) : "old";
          return `<option value="${escapeHtml(id)}">${escapeHtml(model)} — ${escapeHtml(ageLabel)} (${escapeHtml(id)})</option>`;
        })
        .join("");
    }
    select.value = activeDeviceId;
  }

  function renderActiveDevice(forceRender = false) {
    syncDeviceSelectOptions();
    const dev = devicesData[activeDeviceId];
    if (!dev) {
      $("sidebarDeviceModel").textContent = "No device online";
      $("ctrlDeviceBadge").textContent = "No Device";
      return;
    }

    const currentPt = normalizePoint(dev.location);
    const historyMap = new Map();

    if (dev.history && typeof dev.history === "object") {
      for (const [k, v] of Object.entries(dev.history)) {
        const pt = normalizePoint(v, k);
        if (pt) historyMap.set(pt.timestamp, pt);
      }
    }

    // Strictly keep SMS-Relay offline GPS packets SEPARATED from the main Live GPS map & history!
    // Verify relay_sig cryptographically whenever unlocked with Secret Pairing Key.
    const relayPoints = [];
    if (dev.relay_locations && typeof dev.relay_locations === "object") {
      for (const [k, v] of Object.entries(dev.relay_locations)) {
        const pt = normalizePoint(v, k);
        if (!pt) continue;
        pt.source = "sms_relay";
        pt.trigger = "sms_relay";
        const cacheKey = `${activeDeviceId}|${pt.timestamp}|${pt.relaySig}`;
        const status = sessionPairingKey ? (relaySigCache.get(cacheKey) || "pending") : "unverified";
        if (status === "pending") {
          verifyRelayPacketSig(activeDeviceId, v).then(() => renderActiveDevice(true));
        }
        if (status === "invalid") {
          continue; // silently drop forged/spoofed relay location
        }
        pt.relayVerified = status === "verified";
        relayPoints.push(pt);
      }
    }
    relayPoints.sort((a, b) => b.timestamp - a.timestamp);

    if (currentPt) {
      historyMap.set(currentPt.timestamp, currentPt);
    }

    // Sort chronologically (keep pre-NTP 2008 anomalies at the beginning, valid fixes newest last)
    const allAsc = Array.from(historyMap.values()).sort((a, b) => a.timestamp - b.timestamp);
    const validAsc = allAsc.filter((p) => p.isClockValid);
    const latestValid = validAsc[validAsc.length - 1] || currentPt || allAsc[allAsc.length - 1] || null;
    // Prefer whichever valid fix is genuinely newest (direct OR verified SMS Relay)
    const latest =
      currentPt && currentPt.isClockValid && (!latestValid || currentPt.timestamp >= latestValid.timestamp)
        ? currentPt
        : latestValid || currentPt;

    filteredHistoryAsc = filterByRange(allAsc, latest);

    // Alerts
    const alerts =
      dev.alerts && typeof dev.alerts === "object"
        ? Object.entries(dev.alerts)
            .map(([k, a]) => ({ id: k, ...a, timestamp: Number(a?.timestamp || k || 0) }))
            .sort((a, b) => b.timestamp - a.timestamp)
        : [];

    // Commands
    const commands =
      dev.commands && typeof dev.commands === "object"
        ? Object.entries(dev.commands)
            .map(([k, c]) => ({ id: k, ...c, requested_at: Number(c?.requested_at || 0) }))
            .sort((a, b) => b.requested_at - a.requested_at)
        : [];

    // Last-Gasp Forensic Snapshots (dedicated node)
    const lastGasps =
      dev.last_gasp && typeof dev.last_gasp === "object"
        ? Object.entries(dev.last_gasp)
            .map(([k, g]) => ({ id: k, ...g, timestamp: Number(g?.timestamp || k || 0) }))
            .sort((a, b) => b.timestamp - a.timestamp)
        : [];

    // Avoid redundant DOM churn when polling returns identical snapshot
    const renderSig = JSON.stringify({
      activeDeviceId,
      activeRange,
      followLive,
      showTrail,
      focusedTimestamp,
      visibleTableLimit,
      latestTs: latest?.timestamp,
      histLen: filteredHistoryAsc.length,
      alertLen: alerts.length,
      lgLen: lastGasps.length,
      cmdSig: commands.slice(0, 10).map((c) => `${c.id}:${c.status}`).join(","),
    });

    if (!forceRender && renderSig === lastRenderSignature) {
      $("lastSyncFooter").textContent = `Synced ${new Date().toLocaleTimeString()}`;
      return;
    }
    lastRenderSignature = renderSig;

    // Update sidebar & header badges
    const devModel = latest?.model || currentPt?.model || dev.status?.model || activeDeviceId;
    const batVal = latest && latest.battery >= 0 ? `${latest.battery}%` : `${dev.status?.battery_pct ?? "--"}%`;
    const armedVal = currentPt?.armed === true ? "YES" : currentPt?.armed === false ? "NO" : "--";

    $("sidebarDeviceModel").textContent = `${devModel}`;
    $("sidebarBattery").textContent = `Bat: ${batVal}`;
    $("sidebarArmed").textContent = `Armed: ${armedVal}`;
    $("ctrlDeviceBadge").textContent = `${devModel} (${activeDeviceId.slice(0, 10)})`;
    $("lastSyncFooter").textContent = `Synced ${new Date().toLocaleTimeString()}`;

    const navBadge = $("navAlertsBadge");
    if (alerts.length > 0) {
      navBadge.textContent = String(alerts.length);
      navBadge.hidden = false;
    } else {
      navBadge.hidden = true;
    }

    const lgBadge = $("navLastGaspBadge");
    if (lgBadge) {
      if (lastGasps.length > 0) {
        lgBadge.textContent = String(lastGasps.length);
        lgBadge.hidden = false;
      } else {
        lgBadge.hidden = true;
      }
    }

    // Distance calculation on valid points
    let totalMeters = 0;
    const distSource = filteredHistoryAsc.filter((p) => p.isClockValid);
    for (let i = 1; i < distSource.length; i++) {
      totalMeters += haversineMeters(
        distSource[i - 1].lat,
        distSource[i - 1].lng,
        distSource[i].lat,
        distSource[i].lng
      );
    }

    // Top 4 KPI Cards
    const missingHealth = [];
    if (dev.status && dev.status.notif_ok === false) missingHealth.push("Notif OFF");
    if (dev.status && dev.status.sms_ok === false) missingHealth.push("SMS OFF");
    if (dev.status && dev.status.loc_ok === false) missingHealth.push("Loc Perm OFF");
    if (dev.status && dev.status.gps_on === false) missingHealth.push("GPS OFF");
    $("kpiBatteryNet").textContent = missingHealth.length > 0
      ? `Battery ${batVal} • ⚠ ${missingHealth.join(", ")}`
      : `Battery ${batVal} • ${latest?.network || "--"}`;
    if (latest) {
      $("kpiCoords").textContent = `${latest.lat.toFixed(5)}, ${latest.lng.toFixed(5)}`;
      $("kpiAccuracy").textContent = `Accuracy: ±${Math.round(latest.accuracy)} m (${latest.provider})`;
      $("kpiLastUpdate").textContent = formatTimeAgo(latest.timestamp);
      $("kpiTriggerType").textContent = `Trigger: ${latest.trigger} • ${formatFullDateTime(latest.timestamp)}`;
    } else {
      $("kpiCoords").textContent = "Waiting for GPS";
      $("kpiAccuracy").textContent = "Accuracy: --";
      $("kpiLastUpdate").textContent = "No signal";
      $("kpiTriggerType").textContent = "Trigger: --";
    }
    $("kpiTrailStats").textContent = `${filteredHistoryAsc.length} pts • ${(totalMeters / 1000).toFixed(2)} km`;
    $("kpiAlertCount").textContent = `${alerts.length} security alert(s)`;

    // Render Map Overlays (Matches Stealth LiveMap.jsx)
    overlaysGroup.clearLayers();

    if (showTrail && activeRange !== "current" && filteredHistoryAsc.length > 0) {
      const polylineCoords = distSource.length > 0
        ? distSource.map((p) => [p.lat, p.lng])
        : filteredHistoryAsc.map((p) => [p.lat, p.lng]);

      if (polylineCoords.length > 1) {
        L.polyline(polylineCoords, {
          color: "#10b981",
          weight: 3.5,
          opacity: 0.85,
          dashArray: "6 6",
        }).addTo(overlaysGroup);
      }

      // Breadcrumb waypoints (downsample if > 150 so map stays 60fps)
      const step = Math.max(1, Math.floor(filteredHistoryAsc.length / 120));
      filteredHistoryAsc.forEach((pt, idx) => {
        const isLatest = latest && pt.timestamp === latest.timestamp;
        if (isLatest) return;
        const isFocused = focusedTimestamp && focusedTimestamp === pt.timestamp;
        if (!isFocused && idx % step !== 0) return;

        const pin = L.circleMarker([pt.lat, pt.lng], {
          radius: isFocused ? 8 : 4.5,
          color: isFocused ? "#f59e0b" : "#10b981",
          fillColor: isFocused ? "#fbbf24" : "#065f46",
          fillOpacity: 0.9,
          weight: 2,
        }).addTo(overlaysGroup);

        pin.bindPopup(buildPopupHtml(`Waypoint #${idx + 1}`, pt, `Battery: ${pt.battery}% | Trigger: ${pt.trigger}`));
        if (isFocused) pin.openPopup();
      });

      // Stop points (amber stationary markers)
      detectStopPoints(filteredHistoryAsc).forEach((s) => {
        const stopPin = L.circleMarker([s.lat, s.lng], {
          radius: 7,
          color: "#f59e0b",
          fillColor: "#fbbf24",
          fillOpacity: 0.8,
          weight: 2,
        }).addTo(overlaysGroup);

        stopPin.bindPopup(
          buildPopupHtml(
            `Stopped (${formatDuration(s.durationMs)})`,
            s,
            `From ${formatFullDateTime(s.startTs)} to ${formatFullDateTime(s.endTs)}`
          )
        );
      });
    }

    // Live pulsing radar marker + accuracy halo
    if (latest) {
      if (latest.accuracy > 0) {
        L.circle([latest.lat, latest.lng], {
          radius: Math.min(latest.accuracy, 500),
          color: "#10b981",
          fillColor: "#10b981",
          fillOpacity: 0.14,
          weight: 1.5,
        }).addTo(overlaysGroup);
      }

      const liveIcon = L.divIcon({
        className: "stealth-live-marker",
        html: `
          <div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
            <span style="position:absolute;width:28px;height:28px;border-radius:9999px;background:rgba(16,185,129,0.35);animation:stealthPulsePing 1.6s cubic-bezier(0,0,0.2,1) infinite;"></span>
            <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:#10b981;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.45);"></span>
          </div>
        `,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const liveMarker = L.marker([latest.lat, latest.lng], { icon: liveIcon }).addTo(overlaysGroup);
      liveMarker.bindPopup(
        buildPopupHtml(
          `Live Location (${devModel})`,
          latest,
          `Battery: ${batVal} • Trigger: ${latest.trigger}`
        )
      );

      if ((followLive && !isManualPlayback && !focusedTimestamp) || !hasAutoCentered) {
        hasAutoCentered = true;
        map.setView([latest.lat, latest.lng], Math.max(map.getZoom(), 16), { animate: true });
      }
    }

    // Update playback slider only when not actively playing
    if (!playbackTimer) {
      const maxIdx = Math.max(0, filteredHistoryAsc.length - 1);
      $("playbackSlider").max = String(maxIdx);
      if (!isManualPlayback) {
        $("playbackSlider").value = String(maxIdx);
        $("playbackIndex").textContent = filteredHistoryAsc.length
          ? `${filteredHistoryAsc.length} / ${filteredHistoryAsc.length}`
          : "0 / 0";
        $("playbackTime").textContent = latest
          ? `${formatFullDateTime(latest.timestamp)} • ${latest.trigger}`
          : "No points";
      }
    }

    // Render Movement History Table (Newest First, windowed to avoid UI lag)
    const newestFirst = [...filteredHistoryAsc].reverse();
    const visibleRows = newestFirst.slice(0, visibleTableLimit);
    $("historyTableCount").textContent = `Showing ${visibleRows.length} of ${newestFirst.length} points`;
    $("loadMoreHistoryBtn").hidden = visibleRows.length >= newestFirst.length;

    const tbody = $("historyTableBody");
    if (visibleRows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No location fixes in selected time range.</td></tr>`;
    } else {
      tbody.innerHTML = visibleRows
        .map((pt, idx) => {
          const isCurrent = latest && pt.timestamp === latest.timestamp;
          const isFocused = focusedTimestamp === pt.timestamp;
          const gmapsHref = `https://www.google.com/maps?q=${pt.lat},${pt.lng}`;
          return `
            <tr class="${isFocused ? "row-focused" : isCurrent ? "row-current" : ""}">
              <td>
                <div class="cell-main">
                  ${isCurrent ? `<span class="live-tag">LIVE</span>` : ""}
                  ${pt.source === "sms_relay" ? `<span class="warn-tag" style="background:rgba(56,189,248,0.2);color:#38bdf8;">${pt.relayVerified ? "RELAY VERIFIED" : "SMS RELAY"}</span>` : ""}
                  ${!pt.isClockValid ? `<span class="warn-tag">PRE-NTP</span>` : ""}
                  ${escapeHtml(formatFullDateTime(pt.timestamp))}
                </div>
                <div class="cell-sub">${escapeHtml(formatTimeAgo(pt.timestamp))}${pt.relayedFrom ? ` • from ${escapeHtml(pt.relayedFrom)}` : ""}</div>
              </td>
              <td class="mono" style="color:#6ee7b7;">${pt.lat.toFixed(6)}, ${pt.lng.toFixed(6)}</td>
              <td>
                <div class="cell-main" style="text-transform:uppercase;font-size:11px;">${escapeHtml(pt.trigger)}</div>
                <div class="cell-sub">${escapeHtml(pt.provider)}</div>
              </td>
              <td>
                <div class="cell-main">${pt.battery >= 0 ? `${pt.battery}%` : "--"}</div>
                <div class="cell-sub">${escapeHtml(pt.network)}</div>
              </td>
              <td class="mono">±${Math.round(pt.accuracy)} m</td>
              <td class="action-cell">
                <button class="table-btn focus-row-btn" data-ts="${pt.timestamp}" data-lat="${pt.lat}" data-lng="${pt.lng}">Focus on Map</button>
                <a class="table-btn gmaps" href="${gmapsHref}" target="_blank" rel="noopener noreferrer">Google Maps</a>
              </td>
            </tr>
          `;
        })
        .join("");

      tbody.querySelectorAll(".focus-row-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          followLive = false;
          localStorage.setItem(STORAGE_KEYS.follow, "false");
          $("toggleFollowBtn").classList.remove("active");
          focusedTimestamp = Number(btn.dataset.ts);
          const lat = Number(btn.dataset.lat);
          const lng = Number(btn.dataset.lng);
          renderActiveDevice(true);
          map.setView([lat, lng], 18, { animate: true });
          const pane = document.querySelector(".content-pane");
          if (pane) pane.scrollTo({ top: 0, behavior: "smooth" });
        });
      });
    }

    // Render Intruder & Security Alerts
    $("alertsSummaryBadge").textContent = `${alerts.length} Total Alerts`;
    const alertsContainer = $("alertsList");
    if (alerts.length === 0) {
      alertsContainer.innerHTML = `<div class="empty-box">No security alerts recorded for this device yet.</div>`;
    } else {
      alertsContainer.innerHTML = alerts
        .map((a) => {
          const hasCoords = Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lng)) && Number(a.lat) !== 0;
          const gmaps = hasCoords ? `https://www.google.com/maps?q=${Number(a.lat)},${Number(a.lng)}` : "";
          return `
            <div class="alert-card">
              <div class="alert-card-top">
                <span class="alert-type">${escapeHtml(a.type || "SECURITY ALERT")}</span>
                <span class="alert-bat">Bat ${a.battery_pct ?? "--"}%</span>
              </div>
              <div class="alert-details">${escapeHtml(a.details || "Suspicious security trigger detected")}</div>
              <div class="alert-meta">${escapeHtml(formatFullDateTime(a.timestamp))} (${escapeHtml(formatTimeAgo(a.timestamp))})</div>
              ${hasCoords ? `
                <div class="alert-actions">
                  <button class="table-btn alert-map-btn" data-lat="${Number(a.lat)}" data-lng="${Number(a.lng)}" data-details="${escapeHtml(a.details || a.type)}">Show on Map</button>
                  <a class="table-btn gmaps" href="${gmaps}" target="_blank" rel="noopener noreferrer">Google Maps</a>
                </div>
              ` : ""}
            </div>
          `;
        })
        .join("");

      alertsContainer.querySelectorAll(".alert-map-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const lat = Number(btn.dataset.lat);
          const lng = Number(btn.dataset.lng);
          switchView("tracker");
          followLive = false;
          localStorage.setItem(STORAGE_KEYS.follow, "false");
          $("toggleFollowBtn").classList.remove("active");
          setTimeout(() => {
            map.invalidateSize();
            map.setView([lat, lng], 18, { animate: true });
            L.popup()
              .setLatLng([lat, lng])
              .setContent(`<div style="color:#0f172a;font-size:12px;"><b>Alert Location</b><br>${escapeHtml(btn.dataset.details)}</div>`)
              .openOn(map);
          }, 120);
        });
      });
    }

    // Render Last-Gasp Forensic Vault
    const lgSummary = $("lastGaspSummaryBadge");
    const lgContainer = $("lastGaspList");
    if (lgSummary && lgContainer) {
      lgSummary.textContent = `${lastGasps.length} Snapshot${lastGasps.length === 1 ? "" : "s"}`;
      if (lastGasps.length === 0) {
        lgContainer.innerHTML = `<div class="empty-box">No Last-Gasp emergency snapshots recorded for this device yet.</div>`;
      } else {
        lgContainer.innerHTML = lastGasps
          .map((g) => {
            const hasCoords = Number.isFinite(Number(g.lat)) && Number.isFinite(Number(g.lng)) && (Number(g.lat) !== 0 || Number(g.lng) !== 0);
            const gmaps = hasCoords ? `https://www.google.com/maps?q=${Number(g.lat)},${Number(g.lng)}` : "";
            const wifiList = Array.isArray(g.nearby_wifi) ? g.nearby_wifi.join(", ") : String(g.nearby_wifi || "None");
            const timeStr = g.time_readable || formatFullDateTime(g.timestamp);
            const chargingStr = g.charging ? "Charging" : "Discharging";
            const modelStr = `${g.manufacturer || ""} ${g.model || ""}`.trim() || "Unknown";
            return `
              <div class="alert-card">
                <div class="alert-card-top">
                  <span class="alert-type">${escapeHtml(String(g.trigger || "LAST_GASP").toUpperCase())}</span>
                  <span class="alert-bat">Bat ${g.battery_pct ?? "--"}% • ${escapeHtml(chargingStr)}</span>
                </div>
                <div class="alert-meta" style="margin-bottom:8px;">${escapeHtml(timeStr)} (${escapeHtml(formatTimeAgo(g.timestamp))})</div>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;font-size:12px;color:#cbd5e1;line-height:1.45;">
                  <div><strong style="color:#94a3b8;">Model:</strong> ${escapeHtml(modelStr)}</div>
                  <div><strong style="color:#94a3b8;">Device:</strong> ${escapeHtml(g.device || g.product || "--")}</div>
                  <div><strong style="color:#94a3b8;">Hardware:</strong> ${escapeHtml(g.hardware || "--")}</div>
                  <div><strong style="color:#94a3b8;">Android:</strong> ${escapeHtml(g.android_version || "--")} (API ${escapeHtml(g.sdk_int ?? "--")})</div>
                  <div><strong style="color:#94a3b8;">Patch:</strong> ${escapeHtml(g.security_patch || "--")}</div>
                  <div><strong style="color:#94a3b8;">Network:</strong> ${escapeHtml(g.network || "--")}</div>
                  <div><strong style="color:#94a3b8;">Android ID:</strong> <span class="mono">${escapeHtml(g.android_id || "--")}</span></div>
                  <div><strong style="color:#94a3b8;">IMEI:</strong> <span class="mono">${escapeHtml(g.imei || "--")}</span></div>
                  <div><strong style="color:#94a3b8;">Carrier:</strong> ${escapeHtml(g.network_operator || "--")}</div>
                  <div><strong style="color:#94a3b8;">SIM:</strong> ${escapeHtml(g.sim_operator || "--")} ${g.sim_country_iso ? `(${escapeHtml(g.sim_country_iso)})` : ""}</div>
                  <div style="grid-column:1 / -1;"><strong style="color:#94a3b8;">Nearby Wi-Fi:</strong> ${escapeHtml(wifiList || "None")}</div>
                  <div style="grid-column:1 / -1;"><strong style="color:#94a3b8;">GPS:</strong> ${hasCoords ? `${Number(g.lat).toFixed(6)}, ${Number(g.lng).toFixed(6)} (±${Math.round(Number(g.accuracy_m || 0))}m)` : "Unavailable"}</div>
                </div>
                ${hasCoords ? `
                  <div class="alert-actions" style="margin-top:10px;">
                    <button class="table-btn lg-map-btn" data-lat="${Number(g.lat)}" data-lng="${Number(g.lng)}" data-details="${escapeHtml(String(g.trigger || "Last-Gasp") + " • " + modelStr)}">Show on Map</button>
                    <a class="table-btn gmaps" href="${gmaps}" target="_blank" rel="noopener noreferrer">Google Maps</a>
                  </div>
                ` : ""}
              </div>
            `;
          })
          .join("");

        lgContainer.querySelectorAll(".lg-map-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const lat = Number(btn.dataset.lat);
            const lng = Number(btn.dataset.lng);
            switchView("tracker");
            followLive = false;
            localStorage.setItem(STORAGE_KEYS.follow, "false");
            $("toggleFollowBtn").classList.remove("active");
            setTimeout(() => {
              map.invalidateSize();
              map.setView([lat, lng], 18, { animate: true });
              L.popup()
                .setLatLng([lat, lng])
                .setContent(`<div style="color:#0f172a;font-size:12px;"><b>Last-Gasp Location</b><br>${escapeHtml(btn.dataset.details)}</div>`)
                .openOn(map);
            }, 120);
          });
        });
      }
    }

    const rNode = dev.emergency_redirect;
    const rBadge = $("redirectBadge");
    const rBtn = $("toggleRedirectBtn");
    const rLabel = $("toggleRedirectLabel");
    const rStatus = $("redirectStatus");
    const rOn = Boolean(rNode && rNode.enabled && (rNode.target_phone || rNode.relay_phone));
    if (rBadge) {
      rBadge.textContent = rOn ? `ACTIVE • ${rNode.interval_sec || 60}s` : "IDLE";
      rBadge.className = `badge-pill ${rOn ? "rose" : "emerald"}`;
    }
    const navSmsBadge = $("navSmsTrackerBadge");
    if (navSmsBadge) {
      navSmsBadge.hidden = !rOn;
    }
    if (rBtn && rLabel) {
      rBtn.className = rOn ? "btn-danger" : "btn-emerald";
      rBtn.dataset.active = rOn ? "true" : "false";
      rLabel.textContent = rOn ? "Stop SMS Tracking" : "Start SMS Tracking";
    }
    if (rNode && rNode.target_phone && !$("redirectPhoneInput").value.trim()) {
      $("redirectPhoneInput").value = rNode.target_phone;
    }
    if ($("redirectRelayPhoneInput") && rNode && rNode.relay_phone && !$("redirectRelayPhoneInput").value.trim()) {
      $("redirectRelayPhoneInput").value = rNode.relay_phone;
    }
    if (rNode && rNode.interval_sec && $("redirectIntervalSelect")) {
      $("redirectIntervalSelect").value = String(rNode.interval_sec);
    }
    if (rStatus && rOn) {
      const destParts = [];
      if (rNode.target_phone) destParts.push(rNode.target_phone);
      if (rNode.relay_phone) destParts.push(`Relay: ${rNode.relay_phone}`);
      rStatus.textContent = `Sending live GPS SMS to ${destParts.join(" + ")} every ${rNode.interval_sec || 60}s`;
    } else if (rStatus && rStatus.textContent.startsWith("Sending live")) {
      rStatus.textContent = "SMS tracking stopped.";
    }

    // Render SMS Relay Activity card (strictly owner-authenticated view)
    const relayCountBadge = $("relayCountBadge");
    const relayList = $("relayActivityList");
    if (relayCountBadge) {
      relayCountBadge.textContent = `${relayPoints.length} Fix${relayPoints.length === 1 ? "" : "es"}`;
    }
    if (relayList) {
      if (relayPoints.length === 0) {
        relayList.innerHTML = `<div class="empty-box">No SMS relay locations received yet.</div>`;
      } else {
        relayList.innerHTML = relayPoints
          .slice(0, 30)
          .map((rp) => {
            const gmaps = `https://www.google.com/maps?q=${rp.lat},${rp.lng}`;
            const badge = rp.relayVerified
              ? `<span class="live-tag" style="background:rgba(16,185,129,0.2);color:#34d399;">VERIFIED KEY</span>`
              : `<span class="warn-tag" style="background:rgba(56,189,248,0.2);color:#38bdf8;">VIA SMS RELAY</span>`;
            return `
              <div class="alert-item">
                <div class="alert-top">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    ${badge}
                    <strong style="color:#f1f5f9;">${escapeHtml(formatFullDateTime(rp.timestamp))}</strong>
                  </div>
                  <span class="mono" style="font-size:11px;color:#94a3b8;">${rp.battery >= 0 ? `${rp.battery}%` : "--"} • ${escapeHtml(rp.network)}</span>
                </div>
                <div class="alert-meta" style="margin-top:6px;display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#cbd5e1;">
                  <span><strong style="color:#94a3b8;">From:</strong> <span class="mono">${escapeHtml(rp.relayedFrom || "unknown")}</span></span>
                  <span><strong style="color:#94a3b8;">Coords:</strong> <span class="mono" style="color:#6ee7b7;">${rp.lat.toFixed(6)}, ${rp.lng.toFixed(6)}</span></span>
                </div>
                <div class="alert-actions" style="margin-top:8px;">
                  <button class="table-btn relay-map-btn" data-lat="${rp.lat}" data-lng="${rp.lng}" data-ts="${rp.timestamp}" data-from="${escapeHtml(rp.relayedFrom || "unknown")}">Show on Map</button>
                  <a class="table-btn gmaps" href="${gmaps}" target="_blank" rel="noopener noreferrer">Google Maps</a>
                </div>
              </div>
            `;
          })
          .join("");
        relayList.querySelectorAll(".relay-map-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const lat = Number(btn.dataset.lat);
            const lng = Number(btn.dataset.lng);
            const rMap = ensureRelayMap();
            if (!rMap) return;
            relayFollowLive = false;
            if ($("relayFollowBtn")) $("relayFollowBtn").classList.remove("active");
            rMap.invalidateSize();
            rMap.setView([lat, lng], 17, { animate: true });
            L.popup()
              .setLatLng([lat, lng])
              .setContent(`<div style="color:#0f172a;font-size:12px;"><b>Via SMS Relay</b><br>From: ${escapeHtml(btn.dataset.from)}<br>${escapeHtml(formatFullDateTime(btn.dataset.ts))}</div>`)
              .openOn(rMap);
            $("relayMapCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
          });
        });
      }
    }
    renderRelayMap(relayPoints);

    // Render Dispatched Commands Queue
    const cmdContainer = $("commandQueueList");
    if (commands.length === 0) {
      cmdContainer.innerHTML = `<div class="empty-box">No remote commands dispatched to this device yet.</div>`;
    } else {
      cmdContainer.innerHTML = commands
        .slice(0, 25)
        .map((c) => {
          const st = String(c.status || "pending").toLowerCase();
          const isDone = st === "executed" || st === "done" || st === "completed";
          return `
            <div class="queue-item">
              <div>
                <div class="queue-action">${escapeHtml(c.action || "UNKNOWN")}</div>
                <div class="queue-time">${escapeHtml(formatFullDateTime(c.requested_at))}</div>
              </div>
              <span class="queue-status ${isDone ? "done" : ""}">${escapeHtml(st)}</span>
            </div>
          `;
        })
        .join("");
    }
  }

  async function fetchDevices(showSpinner = false) {
    const icon = $("refreshIcon");
    if (showSpinner && icon) icon.classList.add("spin");
    try {
    const path = sessionRole === "device" && lockedDeviceId
      ? `/antitheft_devices/${encodeURIComponent(lockedDeviceId)}.json`
      : "/antitheft_devices.json";
    const url = `${cleanUrl(config.rtdbUrl)}${path}${authQuery()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        setConnectionState(false, `HTTP ${res.status}`, `Firebase RTDB returned HTTP ${res.status}. Verify Auth Token in Config.`);
        return;
      }
      const data = await res.json();
      if (!data || typeof data !== "object") {
        devicesData = {};
        setConnectionState(true, "LIVE RTDB", null);
        renderActiveDevice(true);
        return;
      }
      devicesData = sessionRole === "device" && lockedDeviceId ? { [lockedDeviceId]: data } : data;
      setConnectionState(true, sseSource ? "LIVE STREAM" : "LIVE RTDB", null);
      renderActiveDevice();
      syncAlertInputsFromDevice();
    } catch (err) {
      setConnectionState(false, "OFFLINE", "Unable to reach Firebase RTDB. Retrying automatically...");
    } finally {
      if (icon) icon.classList.remove("spin");
    }
  }

  function startRealtimeStream() {
    if (sseSource) {
      try { sseSource.close(); } catch {}
      sseSource = null;
    }

    if (typeof EventSource === "undefined") return;

    try {
      const streamPath = sessionRole === "device" && lockedDeviceId
        ? `/antitheft_devices/${encodeURIComponent(lockedDeviceId)}.json`
        : "/antitheft_devices.json";
      const streamUrl = `${cleanUrl(config.rtdbUrl)}${streamPath}${authQuery()}`;
      sseSource = new EventSource(streamUrl);

      const handleEvent = (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          if (!payload || typeof payload !== "object") return;
          const { path, data } = payload;

          if (sessionRole === "device" && lockedDeviceId) {
            if (path === "/" && data && typeof data === "object") {
              devicesData = { [lockedDeviceId]: data };
            } else if (path && path.startsWith("/")) {
              if (!devicesData[lockedDeviceId]) devicesData[lockedDeviceId] = {};
              applyRtdbPatch(`/${lockedDeviceId}${path}`, data);
            }
            setConnectionState(true, "LIVE STREAM", null);
            renderActiveDevice();
          } else if (path === "/" && data && typeof data === "object") {
            devicesData = data;
            setConnectionState(true, "LIVE STREAM", null);
            renderActiveDevice();
          } else if (path && path.startsWith("/")) {
            applyRtdbPatch(path, data);
            setConnectionState(true, "LIVE STREAM", null);
            renderActiveDevice();
          }
        } catch {}
      };

      sseSource.addEventListener("put", handleEvent);
      sseSource.addEventListener("patch", handleEvent);
      let sseFailures = 0;
      sseSource.onerror = () => {
        sseFailures++;
        if (sseFailures >= 3) {
          try { sseSource.close(); } catch {}
          sseSource = null;
        }
      };
    } catch {
      sseSource = null;
    }
  }

  function applyRtdbPatch(path, value) {
    const segments = path.split("/").filter(Boolean);
    if (segments.length === 0) return;
    let cursor = devicesData;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      if (!cursor[seg] || typeof cursor[seg] !== "object") {
        if (value === null) return;
        cursor[seg] = {};
      }
      cursor = cursor[seg];
    }
    const leaf = segments[segments.length - 1];
    if (value === null) {
      delete cursor[leaf];
    } else {
      cursor[leaf] = value;
    }
  }

  function startSyncEngine() {
    if (pollTimer) clearInterval(pollTimer);
    fetchDevices(true);
    startRealtimeStream();
    pollTimer = setInterval(() => fetchDevices(false), Math.max(3, config.pollSec) * 1000);
  }

  function fitRouteBounds() {
    if (filteredHistoryAsc.length > 1) {
      const valid = filteredHistoryAsc.filter((p) => p.isClockValid);
      const pts = (valid.length > 1 ? valid : filteredHistoryAsc).map((p) => [p.lat, p.lng]);
      map.fitBounds(L.latLngBounds(pts), { padding: [45, 45] });
    } else if (filteredHistoryAsc.length === 1) {
      map.setView([filteredHistoryAsc[0].lat, filteredHistoryAsc[0].lng], 16, { animate: true });
    }
  }

  function movePlaybackTo(idx) {
    if (!filteredHistoryAsc.length) return;
    isManualPlayback = true;
    const clamped = Math.max(0, Math.min(filteredHistoryAsc.length - 1, idx));
    const p = filteredHistoryAsc[clamped];
    $("playbackSlider").value = String(clamped);
    $("playbackIndex").textContent = `${clamped + 1} / ${filteredHistoryAsc.length}`;
    $("playbackTime").textContent = `${formatFullDateTime(p.timestamp)} • ${p.trigger}`;

    if (playbackMarker) {
      playbackMarker.setLatLng([p.lat, p.lng]);
    } else {
      playbackMarker = L.marker([p.lat, p.lng], {
        icon: L.divIcon({
          className: "stealth-playback-marker",
          html: `<div style="width:14px;height:14px;border-radius:9999px;background:#38bdf8;border:2px solid #ffffff;box-shadow:0 0 12px #38bdf8;"></div>`,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        }),
      }).addTo(map);
    }
    map.panTo([p.lat, p.lng], { animate: true, duration: 0.25 });
  }

  function togglePlayback() {
    const playBtn = $("playBtn");
    if (playbackTimer) {
      clearInterval(playbackTimer);
      playbackTimer = null;
      if (playBtn) {
        playBtn.innerHTML = `<i data-lucide="play" id="playIcon"></i>`;
        lucide.createIcons();
      }
      return;
    }
    if (!filteredHistoryAsc.length) return;
    let idx = Number($("playbackSlider").value);
    if (idx >= filteredHistoryAsc.length - 1) idx = 0;

    const speed = Number($("speedSelect").value) || 450;
    if (playBtn) {
      playBtn.innerHTML = `<i data-lucide="pause" id="playIcon"></i>`;
      lucide.createIcons();
    }

    playbackTimer = setInterval(() => {
      movePlaybackTo(idx);
      idx++;
      if (idx >= filteredHistoryAsc.length) {
        clearInterval(playbackTimer);
        playbackTimer = null;
        if (playBtn) {
          playBtn.innerHTML = `<i data-lucide="play" id="playIcon"></i>`;
          lucide.createIcons();
        }
      }
    }, speed);
  }

  async function sendRemoteCommand(actionStr) {
    if (!activeDeviceId) {
      $("cmdStatus").textContent = "Select a device first.";
      return;
    }
    try {
      const cmdId = `web_${Date.now()}`;
      const url = `${cleanUrl(config.rtdbUrl)}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/commands/${cmdId}.json${authQuery()}`;
      const payload = {
        action: actionStr,
        status: "pending",
        requested_at: Date.now(),
        source: "web_map",
      };
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        $("cmdStatus").textContent = `Dispatched "${actionStr}" → awaiting device pickup.`;
        fetchDevices(false);
      } else {
        $("cmdStatus").textContent = `Failed (HTTP ${res.status}). Check Firebase auth token in Config.`;
      }
    } catch (e) {
      $("cmdStatus").textContent = `Error: ${e.message}`;
    }
  }

  function exportCsv() {
    if (!filteredHistoryAsc.length) return;
    const rows = ["timestamp,iso_time,lat,lng,accuracy_m,battery_pct,network,trigger"];
    filteredHistoryAsc.forEach((p) => {
      rows.push(
        `${p.timestamp},${new Date(p.timestamp).toISOString()},${p.lat},${p.lng},${p.accuracy},${p.battery},${p.network},${p.trigger}`
      );
    });
    const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${activeDeviceId || "device"}_location_history.csv`;
    a.click();
  }

  function syncAlertInputsFromDevice() {
    loadDeviceAlertFields();
  }

  async function saveAndSyncAlertConfig() {
    const email = $("alertEmailInput").value.trim();
    const phone = $("alertPhoneInput").value.trim();
    const scriptUrl = $("alertScriptUrlInput").value.trim();
    const smsPin = $("alertSmsPinInput").value.trim();
    const fb = $("alertConfigFeedback");

    if (scriptUrl && !scriptUrl.startsWith("https://")) {
      fb.textContent = "Apps Script URL must start with https://";
      return;
    }
    if (smsPin && !/^\d{4,8}$/.test(smsPin)) {
      fb.textContent = "SMS PIN must be 4 to 8 digits.";
      return;
    }

    // Persist permanently scoped STRICTLY to this deviceId
    if (activeDeviceId) {
      localStorage.setItem(deviceCfgKey(activeDeviceId, "email"), email);
      localStorage.setItem(deviceCfgKey(activeDeviceId, "phone"), phone);
      localStorage.setItem(deviceCfgKey(activeDeviceId, "script"), scriptUrl);
    }

    if (!activeDeviceId) {
      fb.textContent = "Saved in browser. Select a device to sync.";
      return;
    }

    const payload = { updated_at: Date.now() };
    if (email) payload.owner_email = email;
    if (phone) payload.trusted_phone = phone;
    if (scriptUrl) payload.apps_script_url = scriptUrl;
    if (smsPin) payload.sms_pin = smsPin;

    try {
      const url = `${cleanUrl(config.rtdbUrl)}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/config.json${authQuery()}`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        $("alertSmsPinInput").value = "";
        if (!devicesData[activeDeviceId].config) devicesData[activeDeviceId].config = {};
        Object.assign(devicesData[activeDeviceId].config, payload);
        fb.textContent = "Saved permanently & synced to phone (~20s pickup).";
        setTimeout(() => { fb.textContent = ""; }, 4000);
      } else {
        fb.textContent = `Saved locally; Firebase HTTP ${res.status}. Check auth token.`;
      }
    } catch (e) {
      fb.textContent = `Saved locally; sync error: ${e.message}`;
    }
  }

  function switchView(viewName) {
    activeView = viewName;
    localStorage.setItem(STORAGE_KEYS.view, viewName);

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".view-section").forEach((sec) => {
      sec.classList.toggle("active", sec.id === `view-${viewName}`);
    });

    const titles = {
      tracker: ["Live GPS Location Tracker", "Real-time Firebase coordinates, route trail reconstruction, and anti-theft telemetry"],
      alerts: ["Intruder & Security Alerts", "Tamper events, failed unlock snapshots, and unauthorized access logs"],
      controls: ["Remote Device Command Center", "Send instant lock, siren, capture, and stealth instructions over Firebase RTDB"],
      smstracker: ["Emergency SMS Live Tracker", "Send live Google Maps GPS, battery, time & SIM carrier alerts to any phone number via SMS"],
      config: ["Config & Alerts", "Control alert email, emergency redirect phone, Apps Script URL, SMS PIN & Firebase RTDB"],
      lastgasp: ["Last-Gasp Emergency Vault", "Forensic hardware, battery, carrier, Android ID, Wi-Fi & GPS emergency snapshots"],
    };
    const [t, sub] = titles[viewName] || titles.tracker;
    $("pageTitle").textContent = t;
    $("pageSubtitle").textContent = sub;

    // Close mobile sidebar drawer
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.remove("open");

    if (viewName === "smstracker") {
      setTimeout(() => {
        const rMap = ensureRelayMap();
        if (rMap) {
          rMap.invalidateSize();
          if (relayPointsAsc.length > 1) {
            rMap.fitBounds(L.latLngBounds(relayPointsAsc.map((p) => [p.lat, p.lng])), { padding: [36, 36], maxZoom: 16 });
          } else if (relayPointsAsc.length === 1) {
            rMap.setView([relayPointsAsc[0].lat, relayPointsAsc[0].lng], 16);
          }
        }
      }, 150);
    }

    if (viewName === "tracker") {
      setTimeout(() => map.invalidateSize(), 100);
    }
  }

  // Restore saved UI controls
  $("rtdbUrlInput").value = config.rtdbUrl;
  $("rtdbTokenInput").value = config.authToken;
  $("pollSecInput").value = String(config.pollSec);
  $("alertEmailInput").value = config.ownerEmail;
  $("alertPhoneInput").value = config.trustedPhone;
  $("alertScriptUrlInput").value = config.appsScriptUrl;

  document.querySelectorAll("#layerBar .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.layer === activeLayer);
  });
  document.querySelectorAll("#rangeChips .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.range === activeRange);
  });
  $("toggleTrailBtn").classList.toggle("active", showTrail);
  $("toggleFollowBtn").classList.toggle("active", followLive);

  // Event Listeners
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  $("openSidebarBtn").addEventListener("click", () => {
    $("sidebar").classList.add("open");
    $("sidebarBackdrop").classList.add("open");
  });
  const closeDrawer = () => {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.remove("open");
  };
  $("closeSidebarBtn").addEventListener("click", closeDrawer);
  $("sidebarBackdrop").addEventListener("click", closeDrawer);

  $("deviceSelect").addEventListener("change", (e) => {
    activeDeviceId = e.target.value;
    localStorage.setItem(STORAGE_KEYS.device, activeDeviceId);
    focusedTimestamp = null;
    hasAutoCentered = false;
    visibleTableLimit = 50;
    stopPlayback();
    renderActiveDevice(true);
    syncAlertInputsFromDevice();
  });

  $("refreshBtn").addEventListener("click", () => fetchDevices(true));

  $("fetchLiveNowBtn").addEventListener("click", async () => {
    const btn = $("fetchLiveNowBtn");
    btn.disabled = true;
    focusedTimestamp = null;
    followLive = true;
    localStorage.setItem(STORAGE_KEYS.follow, "true");
    $("toggleFollowBtn").classList.add("active");
    await sendRemoteCommand("LOCATE");
    await fetchDevices(true);
    setTimeout(() => { btn.disabled = false; }, 1400);
  });

  $("toggleTrailBtn").addEventListener("click", () => {
    showTrail = !showTrail;
    localStorage.setItem(STORAGE_KEYS.trail, String(showTrail));
    $("toggleTrailBtn").classList.toggle("active", showTrail);
    renderActiveDevice(true);
    syncAlertInputsFromDevice();
  });

  $("toggleFollowBtn").addEventListener("click", () => {
    followLive = !followLive;
    focusedTimestamp = null;
    isManualPlayback = false;
    localStorage.setItem(STORAGE_KEYS.follow, String(followLive));
    $("toggleFollowBtn").classList.toggle("active", followLive);
    renderActiveDevice(true);
    syncAlertInputsFromDevice();
  });

  $("fitRouteBtn").addEventListener("click", fitRouteBounds);
  $("exportCsvBtn").addEventListener("click", exportCsv);

  $("openGmapsBtn").addEventListener("click", () => {
    const dev = devicesData[activeDeviceId];
    const latest = filteredHistoryAsc[filteredHistoryAsc.length - 1] || normalizePoint(dev?.location);
    if (latest) window.open(`https://www.google.com/maps?q=${latest.lat},${latest.lng}`, "_blank", "noopener");
  });

  $("copyCoordsBtn").addEventListener("click", () => {
    const dev = devicesData[activeDeviceId];
    const latest = filteredHistoryAsc[filteredHistoryAsc.length - 1] || normalizePoint(dev?.location);
    if (latest) {
      navigator.clipboard.writeText(`${latest.lat.toFixed(6)}, ${latest.lng.toFixed(6)}`);
      $("copyCoordsBtn").style.color = "#34d399";
      setTimeout(() => { $("copyCoordsBtn").style.color = ""; }, 1200);
    }
  });

  document.querySelectorAll("#rangeChips .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#rangeChips .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeRange = btn.dataset.range;
      localStorage.setItem(STORAGE_KEYS.range, activeRange);
      stopPlayback();
      focusedTimestamp = null;
      visibleTableLimit = 50;
      renderActiveDevice(true);
    });
  });

  document.querySelectorAll("#layerBar .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#layerBar .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeLayer = btn.dataset.layer;
      localStorage.setItem(STORAGE_KEYS.layer, activeLayer);
      const next = TILE_LAYERS[activeLayer];
      if (next && next !== currentBaseLayer) {
        map.removeLayer(currentBaseLayer);
        next.addTo(map);
        currentBaseLayer = next;
      }
    });
  });

  $("loadMoreHistoryBtn").addEventListener("click", () => {
    visibleTableLimit += 50;
    renderActiveDevice(true);
    syncAlertInputsFromDevice();
  });

  $("playBtn").addEventListener("click", togglePlayback);
  $("playbackSlider").addEventListener("input", (e) => movePlaybackTo(Number(e.target.value)));

  document.querySelectorAll(".cmd-tile").forEach((btn) => {
    btn.addEventListener("click", () => sendRemoteCommand(btn.dataset.cmd));
  });

  $("sendMsgCmdBtn").addEventListener("click", () => {
    const msg = $("lostMsgInput").value.trim();
    sendRemoteCommand(msg ? `MESSAGE ${msg}` : "MESSAGE Please return this phone to owner.");
  });

  async function setEmergencySmsRedirect(enabled) {
    const status = $("redirectStatus");
    if (!activeDeviceId) {
      status.textContent = "Select a live device first.";
      return;
    }
    const phone = $("redirectPhoneInput").value.trim();
    const relayPhone = ($("redirectRelayPhoneInput")?.value || "").trim();
    const intervalSec = Number($("redirectIntervalSelect").value) || 60;
    if (enabled && !phone && !relayPhone) {
      status.textContent = "Enter a target phone or trusted relay phone number.";
      return;
    }

    const payload = {
      enabled,
      target_phone: enabled ? phone : "",
      relay_phone: enabled ? relayPhone : "",
      target_email: "",
      interval_sec: intervalSec,
      updated_at: Date.now(),
    };

    try {
      const url = `${cleanUrl(config.rtdbUrl)}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/emergency_redirect.json${authQuery()}`;
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        if (!devicesData[activeDeviceId]) devicesData[activeDeviceId] = {};
        devicesData[activeDeviceId].emergency_redirect = payload;
        const destParts = [];
        if (phone) destParts.push(phone);
        if (relayPhone) destParts.push(`Relay: ${relayPhone}`);
        status.textContent = enabled
          ? `SMS tracking started -> ${destParts.join(" + ")} (${intervalSec}s)`
          : "SMS tracking stopped.";
        renderActiveDevice(true);
      } else {
        status.textContent = `Failed (HTTP ${res.status}). Check Auth Token in Config.`;
      }
    } catch (e) {
      status.textContent = `Error: ${e.message}`;
    }
  }

  $("toggleRedirectBtn").addEventListener("click", () => {
    const isCurrentlyOn = $("toggleRedirectBtn").dataset.active === "true";
    setEmergencySmsRedirect(!isCurrentlyOn);
  });

  $("saveAlertConfigBtn").addEventListener("click", saveAndSyncAlertConfig);

  $("saveConfigBtn").addEventListener("click", () => {
    config.rtdbUrl = cleanUrl($("rtdbUrlInput").value);
    config.authToken = $("rtdbTokenInput").value.trim();
    config.pollSec = Math.max(3, Number($("pollSecInput").value) || 8);
    localStorage.setItem(STORAGE_KEYS.url, config.rtdbUrl);
    localStorage.setItem(STORAGE_KEYS.token, config.authToken);
    localStorage.setItem(STORAGE_KEYS.pollSec, String(config.pollSec));
    $("configSavedFeedback").textContent = "Saved! Reconnecting...";
    setTimeout(() => { $("configSavedFeedback").textContent = ""; }, 2500);
    startSyncEngine();
  });

  function showAccessGate(msg) {
    $("accessGate").hidden = false;
    $("dashboardShell").style.visibility = "hidden";
    $("accessError").textContent = msg || "";
  }

  function hideAccessGate() {
    $("accessGate").hidden = true;
    $("dashboardShell").style.visibility = "visible";
  }

  async function unlockWithKey() {
    const raw = $("accessKeyInput").value.trim();
    const err = $("accessError");
    if (!raw) {
      err.textContent = "Please enter your Secret Pairing Key.";
      return;
    }
    err.textContent = "Verifying...";
    try {
      const enteredHash = await sha256Hex(raw);
      const base = cleanUrl(config.rtdbUrl);
      const q = authQuery();

      // 1. Check Super Admin key hash (stored in Firebase: antitheft_admin/key_hash)
      try {
        const adminRes = await fetch(`${base}/antitheft_admin/key_hash.json${q}`, { cache: "no-store" });
        if (adminRes.ok) {
          const adminHash = await adminRes.json();
          if (typeof adminHash === "string" && adminHash.trim().toLowerCase() === enteredHash) {
            sessionRole = "admin";
            lockedDeviceId = "";
            localStorage.setItem(STORAGE_KEYS.sessionRole, "admin");
            localStorage.removeItem(STORAGE_KEYS.sessionDeviceId);
            $("accessKeyInput").value = "";
            err.textContent = "";
            hideAccessGate();
            startSyncEngine();
            return;
          }
        }
      } catch {}

      // 2. Auto-match single device by SHA-256 pairing_key_hash (no Device ID typing needed)
      const res = await fetch(`${base}/antitheft_devices.json${q}`, { cache: "no-store" });
      if (!res.ok) {
        err.textContent = `Firebase error (HTTP ${res.status}).`;
        return;
      }
      const all = await res.json();
      let matchedId = "";
      if (all && typeof all === "object") {
        for (const [id, dev] of Object.entries(all)) {
          const keyHash = dev?.status?.pairing_key_hash;
          const pinHash = dev?.status?.web_pin_hash;
          const matchedKey = typeof keyHash === "string" && keyHash.trim().toLowerCase() === enteredHash;
          const matchedPin = typeof pinHash === "string" && pinHash.trim().toLowerCase() === enteredHash;
          if (matchedKey || matchedPin) {
            matchedId = id;
            if (matchedKey) {
              sessionPairingKey = raw.trim().toUpperCase().replace(/[-\s]/g, "");
              sessionStorage.setItem("at_session_pkey", sessionPairingKey);
            } else {
              sessionPairingKey = "";
              sessionStorage.removeItem("at_session_pkey");
            }
            relaySigCache.clear();
            break;
          }
        }
      }

      if (!matchedId) {
        err.textContent = "Invalid Pairing Key. Update app & check Log tab for your key.";
        return;
      }

      sessionRole = "device";
      lockedDeviceId = matchedId;
      activeDeviceId = matchedId;
      devicesData = { [matchedId]: all[matchedId] };
      localStorage.setItem(STORAGE_KEYS.sessionRole, "device");
      localStorage.setItem(STORAGE_KEYS.sessionDeviceId, matchedId);
      localStorage.setItem(STORAGE_KEYS.device, matchedId);
      $("accessKeyInput").value = "";
      err.textContent = "";
      hideAccessGate();
      renderActiveDevice(true);
      syncAlertInputsFromDevice();
      startSyncEngine();
    } catch (e) {
      err.textContent = `Connection error: ${e.message}`;
    }
  }

  function signOutSession() {
    if (sseSource) {
      try { sseSource.close(); } catch {}
      sseSource = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    sessionRole = "";
    lockedDeviceId = "";
    activeDeviceId = "";
    sessionPairingKey = "";
    relaySigCache.clear();
    devicesData = {};
    sessionStorage.removeItem("at_session_pkey");
    localStorage.removeItem(STORAGE_KEYS.sessionRole);
    localStorage.removeItem(STORAGE_KEYS.sessionDeviceId);
    localStorage.removeItem(STORAGE_KEYS.device);
    $("redirectPhoneInput").value = "";
    if ($("redirectRelayPhoneInput")) $("redirectRelayPhoneInput").value = "";
    $("alertEmailInput").value = "";
    $("alertPhoneInput").value = "";
    $("alertScriptUrlInput").value = "";
    showAccessGate("");
  }

  $("unlockConsoleBtn").addEventListener("click", unlockWithKey);
  $("accessKeyInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") unlockWithKey();
  });
  $("signOutBtn").addEventListener("click", signOutSession);

  // Wire dedicated SMS Relay Map controls (layer switch, Follow, Fit, Expand, Playback)
  const rLayerBar = $("relayLayerBar");
  if (rLayerBar) {
    rLayerBar.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.rlayer;
        if (!RELAY_TILE_URLS[key]) return;
        relayActiveLayer = key;
        rLayerBar.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        const rMap = ensureRelayMap();
        if (rMap && relayBaseLayer) {
          rMap.removeLayer(relayBaseLayer);
          const [url, attr] = RELAY_TILE_URLS[key];
          relayBaseLayer = L.tileLayer(url, { maxZoom: 21, attribution: attr }).addTo(rMap);
        }
      });
    });
  }

  $("relayFollowBtn")?.addEventListener("click", () => {
    relayFollowLive = !relayFollowLive;
    $("relayFollowBtn").classList.toggle("active", relayFollowLive);
    if (relayFollowLive && relayPointsAsc.length > 0 && relayMap) {
      const last = relayPointsAsc[relayPointsAsc.length - 1];
      relayMap.setView([last.lat, last.lng], Math.max(relayMap.getZoom(), 16), { animate: true });
    }
  });

  $("relayFitBtn")?.addEventListener("click", () => {
    const rMap = ensureRelayMap();
    if (!rMap || !relayPointsAsc.length) return;
    relayFollowLive = false;
    $("relayFollowBtn")?.classList.remove("active");
    if (relayPointsAsc.length > 1) {
      rMap.fitBounds(L.latLngBounds(relayPointsAsc.map((p) => [p.lat, p.lng])), { padding: [36, 36], maxZoom: 17 });
    } else {
      rMap.setView([relayPointsAsc[0].lat, relayPointsAsc[0].lng], 16, { animate: true });
    }
  });

  $("relayExpandBtn")?.addEventListener("click", () => {
    const grid = $("relayTopGrid");
    if (!grid) return;
    const expanded = grid.classList.toggle("expanded");
    if ($("relayExpandLabel")) $("relayExpandLabel").textContent = expanded ? "Split View" : "Expand";
    $("relayExpandBtn").classList.toggle("active", expanded);
    setTimeout(() => {
      if (relayMap) relayMap.invalidateSize();
    }, 180);
  });

  function moveRelayPlaybackTo(idx) {
    if (!relayPointsAsc.length) return;
    const rMap = ensureRelayMap();
    if (!rMap) return;
    const clamped = Math.max(0, Math.min(relayPointsAsc.length - 1, idx));
    const p = relayPointsAsc[clamped];
    if ($("relayPlaybackSlider")) $("relayPlaybackSlider").value = String(clamped);
    if ($("relayPlaybackIndex")) $("relayPlaybackIndex").textContent = `${clamped + 1} / ${relayPointsAsc.length}`;
    if ($("relayPlaybackTime")) $("relayPlaybackTime").textContent = `${formatFullDateTime(p.timestamp)} • ${p.relayedFrom || "relay"}`;
    if (!relayPlaybackMarker) {
      relayPlaybackMarker = L.circleMarker([p.lat, p.lng], {
        radius: 9,
        color: "#ffffff",
        fillColor: "#f59e0b",
        fillOpacity: 0.95,
        weight: 3,
      }).addTo(rMap);
    } else {
      relayPlaybackMarker.setLatLng([p.lat, p.lng]);
    }
    rMap.panTo([p.lat, p.lng], { animate: true, duration: 0.25 });
  }

  $("relayPlaybackSlider")?.addEventListener("input", (e) => {
    relayFollowLive = false;
    $("relayFollowBtn")?.classList.remove("active");
    moveRelayPlaybackTo(Number(e.target.value));
  });

  $("relayPlayBtn")?.addEventListener("click", () => {
    const btn = $("relayPlayBtn");
    if (relayPlaybackTimer) {
      clearInterval(relayPlaybackTimer);
      relayPlaybackTimer = null;
      if (btn) { btn.innerHTML = `<i data-lucide="play"></i>`; lucide.createIcons(); }
      return;
    }
    if (!relayPointsAsc.length) return;
    let idx = Number($("relayPlaybackSlider")?.value || 0);
    if (idx >= relayPointsAsc.length - 1) idx = 0;
    const speed = Number($("relaySpeedSelect")?.value) || 450;
    if (btn) { btn.innerHTML = `<i data-lucide="pause"></i>`; lucide.createIcons(); }
    relayPlaybackTimer = setInterval(() => {
      moveRelayPlaybackTo(idx);
      idx++;
      if (idx >= relayPointsAsc.length) {
        clearInterval(relayPlaybackTimer);
        relayPlaybackTimer = null;
        if (btn) { btn.innerHTML = `<i data-lucide="play"></i>`; lucide.createIcons(); }
      }
    }, speed);
  });

  // Boot (supports 1-tap SMS auto-pairing via ?pair=<PAIRING_KEY>)
  lucide.createIcons();
  switchView(activeView);
  const urlParams = new URLSearchParams(window.location.search);
  const pairParam = (urlParams.get("pair") || "").trim();
  if (pairParam) {
    // Strip key from browser address bar after reading it
    try { window.history.replaceState({}, document.title, window.location.pathname); } catch {}
    showAccessGate("");
    $("accessKeyInput").value = pairParam;
    unlockWithKey();
  } else if (sessionRole === "admin" || (sessionRole === "device" && lockedDeviceId)) {
    hideAccessGate();
    if (sessionRole === "device") activeDeviceId = lockedDeviceId;
    startSyncEngine();
  } else {
    showAccessGate("");
  }
})();
