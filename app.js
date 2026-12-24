(() => {
  const DEFAULT_RTDB = "https://stealthapp-50da2-default-rtdb.firebaseio.com";
  const STORAGE_KEYS = {
    url: "at_rtdb_url",
    token: "at_rtdb_token",
    pollSec: "at_poll_sec",
  };

  let config = {
    rtdbUrl: localStorage.getItem(STORAGE_KEYS.url) || DEFAULT_RTDB,
    authToken: localStorage.getItem(STORAGE_KEYS.token) || "",
    pollSec: Number(localStorage.getItem(STORAGE_KEYS.pollSec)) || 10,
  };

  let devicesData = {};
  let activeDeviceId = "";
  let activeRange = "all";
  let filteredHistory = [];
  let pollTimer = null;

  // Map setup (Free Google Maps tile layers + Carto Dark Mode)
  const tileLayers = {
    hybrid: L.tileLayer("https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Hybrid",
    }),
    streets: L.tileLayer("https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Maps",
    }),
    satellite: L.tileLayer("https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}", {
      maxZoom: 21,
      attribution: "Google Satellite",
    }),
    dark: L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      maxZoom: 20,
      attribution: "CartoDB Dark",
    }),
  };

  const map = L.map("map", {
    center: [24.8607, 67.0011],
    zoom: 12,
    zoomControl: false,
    layers: [tileLayers.hybrid],
  });
  L.control.zoom({ position: "bottomright" }).addTo(map);

  let currentBaseLayer = tileLayers.hybrid;
  let routeLine = L.polyline([], { color: "#38bdf8", weight: 4, opacity: 0.9 }).addTo(map);
  let historyMarkersLayer = L.layerGroup().addTo(map);
  let liveMarker = null;
  let accuracyCircle = null;
  let playbackMarker = null;
  let playbackTimer = null;
  let hasAutoFitOnce = false;

  // DOM Elements
  const elConn = document.getElementById("connStatus");
  const elDeviceSelect = document.getElementById("deviceSelect");
  const elHistoryList = document.getElementById("historyList");
  const elAlertsList = document.getElementById("alertsList");
  const elCoordsText = document.getElementById("coordsText");
  const elSlider = document.getElementById("playbackSlider");
  const elPlayTime = document.getElementById("playbackTime");
  const elPlayIdx = document.getElementById("playbackIndex");
  const elCmdStatus = document.getElementById("cmdStatus");

  // Populate config inputs
  document.getElementById("rtdbUrlInput").value = config.rtdbUrl;
  document.getElementById("rtdbTokenInput").value = config.authToken;
  document.getElementById("pollSecInput").value = String(config.pollSec);

  function authQuery() {
    return config.authToken ? `?auth=${encodeURIComponent(config.authToken)}` : "";
  }

  function cleanUrl(u) {
    return (u || DEFAULT_RTDB).trim().replace(/\/+$/, "");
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

  function formatTime(ts) {
    if (!ts) return "Unknown";
    return new Date(Number(ts)).toLocaleString();
  }

  function formatDuration(ms) {
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `${mins} min`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }

  function normalizePoint(raw, fallbackTs) {
    if (!raw || typeof raw !== "object") return null;
    const lat = Number(raw.lat ?? raw.latitude);
    const lng = Number(raw.lng ?? raw.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      lat,
      lng,
      accuracy: Number(raw.accuracy_m ?? raw.accuracy ?? 0),
      provider: raw.provider || "fused",
      battery: Number(raw.battery_pct ?? -1),
      network: raw.network || "UNKNOWN",
      trigger: raw.trigger || "continuous",
      timestamp: Number(raw.timestamp || fallbackTs || Date.now()),
    };
  }

  async function fetchDevices() {
    try {
      const url = `${cleanUrl(config.rtdbUrl)}/antitheft_devices.json${authQuery()}`;
      const res = await fetch(url);
      if (!res.ok) {
        elConn.textContent = `Firebase HTTP ${res.status} (Check Config/Rules)`;
        return;
      }
      const data = await res.json();
      if (!data || typeof data !== "object") {
        elConn.textContent = "Connected — No devices yet";
        devicesData = {};
        elDeviceSelect.innerHTML = `<option value="">No devices found</option>`;
        return;
      }

      devicesData = data;
      const ids = Object.keys(data);
      elConn.textContent = `Live • ${ids.length} device(s) • ${new Date().toLocaleTimeString()}`;

      if (!activeDeviceId || !devicesData[activeDeviceId]) {
        activeDeviceId = ids[0];
      }

      elDeviceSelect.innerHTML = ids
        .map((id) => {
          const model = data[id]?.location?.model || data[id]?.status?.model || "Android";
          const sel = id === activeDeviceId ? "selected" : "";
          return `<option value="${id}" ${sel}>${id} (${model})</option>`;
        })
        .join("");

      renderActiveDevice();
    } catch (err) {
      elConn.textContent = "Offline / Network Error";
    }
  }

  function filterByRange(points) {
    if (activeRange === "all") return points;
    const now = Date.now();
    const ranges = {
      "1h": 3600e3,
      "6h": 6 * 3600e3,
      "24h": 24 * 3600e3,
      "7d": 7 * 24 * 3600e3,
    };
    const cutoff = now - (ranges[activeRange] || 0);
    return points.filter((p) => p.timestamp >= cutoff);
  }

  function detectStopPoints(pointsAsc) {
    // Groups consecutive points within 60m lasting >= 4 minutes
    const stops = [];
    if (pointsAsc.length < 2) return stops;
    let anchor = pointsAsc[0];
    let startTs = anchor.timestamp;
    let endTs = anchor.timestamp;
    let count = 1;

    for (let i = 1; i < pointsAsc.length; i++) {
      const p = pointsAsc[i];
      const dist = haversineMeters(anchor.lat, anchor.lng, p.lat, p.lng);
      if (dist <= 60) {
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

  function renderActiveDevice() {
    const dev = devicesData[activeDeviceId];
    if (!dev) return;

    const currentPt = normalizePoint(dev.location);
    const historyMap = new Map();
    if (dev.history && typeof dev.history === "object") {
      for (const [k, v] of Object.entries(dev.history)) {
        const pt = normalizePoint(v, k);
        if (pt) historyMap.set(pt.timestamp, pt);
      }
    }
    if (currentPt) historyMap.set(currentPt.timestamp, currentPt);

    const allAsc = Array.from(historyMap.values()).sort((a, b) => a.timestamp - b.timestamp);
    filteredHistory = filterByRange(allAsc);

    // Total distance
    let totalMeters = 0;
    for (let i = 1; i < filteredHistory.length; i++) {
      totalMeters += haversineMeters(
        filteredHistory[i - 1].lat,
        filteredHistory[i - 1].lng,
        filteredHistory[i].lat,
        filteredHistory[i].lng
      );
    }

    // Update Stats
    const latest = currentPt || filteredHistory[filteredHistory.length - 1] || null;
    document.getElementById("statBattery").textContent =
      latest && latest.battery >= 0 ? `${latest.battery}%` : `${dev.status?.battery_pct ?? "--"}%`;
    document.getElementById("statNetwork").textContent =
      latest?.network || dev.status?.network || "--";
    document.getElementById("statDistance").textContent = `${(totalMeters / 1000).toFixed(2)} km`;
    document.getElementById("statPoints").textContent = String(filteredHistory.length);

    if (latest) {
      elCoordsText.textContent = `${latest.lat.toFixed(5)}, ${latest.lng.toFixed(5)} (±${Math.round(latest.accuracy)}m)`;
    }

    // Route Polyline & Markers
    const latLngs = filteredHistory.map((p) => [p.lat, p.lng]);
    routeLine.setLatLngs(latLngs);
    historyMarkersLayer.clearLayers();

    // Stop / Stay point pins
    const stops = detectStopPoints(filteredHistory);
    stops.forEach((s) => {
      L.circleMarker([s.lat, s.lng], {
        radius: 8,
        color: "#f59e0b",
        fillColor: "#fbbf24",
        fillOpacity: 0.75,
        weight: 2,
      })
        .bindPopup(
          `<b>Stopped Here (${formatDuration(s.durationMs)})</b><br>From: ${formatTime(s.startTs)}<br>To: ${formatTime(s.endTs)}<br><a href="https://maps.google.com/?q=${s.lat},${s.lng}" target="_blank">Open in Google Maps</a>`
        )
        .addTo(historyMarkersLayer);
    });

    // Live pulsing marker
    if (latest) {
      if (liveMarker) map.removeLayer(liveMarker);
      if (accuracyCircle) map.removeLayer(accuracyCircle);

      liveMarker = L.marker([latest.lat, latest.lng], {
        icon: L.divIcon({ className: "pulse-marker", iconSize: [18, 18], iconAnchor: [9, 9] }),
      })
        .bindPopup(
          `<b>${activeDeviceId} (LIVE)</b><br>${latest.lat.toFixed(6)}, ${latest.lng.toFixed(6)}<br>Battery: ${latest.battery}% | ${latest.network}<br>Trigger: ${latest.trigger}<br>Time: ${formatTime(latest.timestamp)}<br><a href="https://maps.google.com/?q=${latest.lat},${latest.lng}" target="_blank">Open in Google Maps</a>`
        )
        .addTo(map);

      if (latest.accuracy > 0) {
        accuracyCircle = L.circle([latest.lat, latest.lng], {
          radius: latest.accuracy,
          color: "#10b981",
          fillColor: "#10b981",
          fillOpacity: 0.12,
          weight: 1,
        }).addTo(map);
      }

      if (!hasAutoFitOnce) {
        fitRouteBounds();
        hasAutoFitOnce = true;
      }
    }

    // Update Playback Slider
    elSlider.max = String(Math.max(0, filteredHistory.length - 1));
    elSlider.value = String(Math.max(0, filteredHistory.length - 1));
    elPlayIdx.textContent = filteredHistory.length
      ? `${filteredHistory.length} / ${filteredHistory.length}`
      : "0 / 0";
    elPlayTime.textContent = latest ? formatTime(latest.timestamp) : "No points";

    // Render History List (newest first)
    const rev = [...filteredHistory].reverse().slice(0, 120);
    if (rev.length === 0) {
      elHistoryList.innerHTML = `<div class="empty-state">No location fixes in selected range.</div>`;
    } else {
      elHistoryList.innerHTML = rev
        .map(
          (p) => `
        <div class="item-card" data-lat="${p.lat}" data-lng="${p.lng}">
          <div class="item-top">
            <span>${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</span>
            <span class="badge">${p.trigger}</span>
          </div>
          <div class="item-sub">${formatTime(p.timestamp)} • Bat ${p.battery}% • ${p.network}</div>
        </div>`
        )
        .join("");

      elHistoryList.querySelectorAll(".item-card").forEach((card) => {
        card.addEventListener("click", () => {
          map.flyTo([Number(card.dataset.lat), Number(card.dataset.lng)], 17);
        });
      });
    }

    // Render Alerts Feed
    const alerts = dev.alerts && typeof dev.alerts === "object"
      ? Object.values(dev.alerts).sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
      : [];

    if (alerts.length === 0) {
      elAlertsList.innerHTML = `<div class="empty-state">No security alerts recorded yet.</div>`;
    } else {
      elAlertsList.innerHTML = alerts
        .map(
          (a) => `
        <div class="item-card alert-card" data-lat="${a.lat ?? ""}" data-lng="${a.lng ?? ""}">
          <div class="item-top">
            <span>${a.type || "ALERT"}</span>
            <span class="badge alert">${a.battery_pct ?? "--"}%</span>
          </div>
          <div class="item-sub">${a.details || ""}<br>${formatTime(a.timestamp)}</div>
        </div>`
        )
        .join("");

      elAlertsList.querySelectorAll(".alert-card").forEach((card) => {
        card.addEventListener("click", () => {
          const lat = Number(card.dataset.lat);
          const lng = Number(card.dataset.lng);
          if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0) {
            map.flyTo([lat, lng], 18);
          }
        });
      });
    }
  }

  function fitRouteBounds() {
    if (filteredHistory.length > 1) {
      map.fitBounds(routeLine.getBounds(), { padding: [50, 50] });
    } else if (filteredHistory.length === 1) {
      map.flyTo([filteredHistory[0].lat, filteredHistory[0].lng], 16);
    }
  }

  function movePlaybackTo(idx) {
    if (!filteredHistory.length) return;
    const clamped = Math.max(0, Math.min(filteredHistory.length - 1, idx));
    const p = filteredHistory[clamped];
    elSlider.value = String(clamped);
    elPlayIdx.textContent = `${clamped + 1} / ${filteredHistory.length}`;
    elPlayTime.textContent = `${formatTime(p.timestamp)} • ${p.trigger}`;

    if (playbackMarker) {
      playbackMarker.setLatLng([p.lat, p.lng]);
    } else {
      playbackMarker = L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: "playback-marker", iconSize: [14, 14], iconAnchor: [7, 7] }),
      }).addTo(map);
    }
    map.panTo([p.lat, p.lng], { animate: true, duration: 0.25 });
  }

  function togglePlayback() {
    const icon = document.getElementById("playIcon");
    if (playbackTimer) {
      clearInterval(playbackTimer);
      playbackTimer = null;
      icon.setAttribute("data-lucide", "play");
      lucide.createIcons();
      return;
    }
    if (!filteredHistory.length) return;
    let idx = Number(elSlider.value);
    if (idx >= filteredHistory.length - 1) idx = 0;

    const speed = Number(document.getElementById("speedSelect").value) || 450;
    icon.setAttribute("data-lucide", "pause");
    lucide.createIcons();

    playbackTimer = setInterval(() => {
      movePlaybackTo(idx);
      idx++;
      if (idx >= filteredHistory.length) {
        clearInterval(playbackTimer);
        playbackTimer = null;
        icon.setAttribute("data-lucide", "play");
        lucide.createIcons();
      }
    }, speed);
  }

  async function sendRemoteCommand(actionStr) {
    if (!activeDeviceId) {
      elCmdStatus.textContent = "Select a device first.";
      return;
    }
    try {
      const cmdId = `web_${Date.now()}`;
      const url = `${cleanUrl(config.rtdbUrl)}/antitheft_devices/${activeDeviceId}/commands/${cmdId}.json${authQuery()}`;
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: actionStr,
          status: "pending",
          requested_at: Date.now(),
          source: "web_map",
        }),
      });
      if (res.ok) {
        elCmdStatus.textContent = `Sent "${actionStr}" → waiting for phone pickup.`;
      } else {
        elCmdStatus.textContent = `Failed (HTTP ${res.status}). Check Firebase auth/rules.`;
      }
    } catch (e) {
      elCmdStatus.textContent = `Error: ${e.message}`;
    }
  }

  function exportCsv() {
    if (!filteredHistory.length) return;
    const rows = ["timestamp,iso_time,lat,lng,accuracy_m,battery_pct,network,trigger"];
    filteredHistory.forEach((p) => {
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

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    fetchDevices();
    pollTimer = setInterval(fetchDevices, Math.max(5, config.pollSec) * 1000);
  }

  // Event Listeners
  elDeviceSelect.addEventListener("change", (e) => {
    activeDeviceId = e.target.value;
    hasAutoFitOnce = false;
    renderActiveDevice();
  });

  document.getElementById("refreshBtn").addEventListener("click", fetchDevices);
  document.getElementById("fitRouteBtn").addEventListener("click", fitRouteBounds);
  document.getElementById("exportCsvBtn").addEventListener("click", exportCsv);
  document.getElementById("playBtn").addEventListener("click", togglePlayback);
  elSlider.addEventListener("input", (e) => movePlaybackTo(Number(e.target.value)));

  document.getElementById("openGmapsBtn").addEventListener("click", () => {
    const latest = filteredHistory[filteredHistory.length - 1];
    if (latest) window.open(`https://maps.google.com/?q=${latest.lat},${latest.lng}`, "_blank");
  });

  document.getElementById("copyCoordsBtn").addEventListener("click", () => {
    const latest = filteredHistory[filteredHistory.length - 1];
    if (latest) navigator.clipboard.writeText(`${latest.lat.toFixed(6)}, ${latest.lng.toFixed(6)}`);
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      activeRange = chip.dataset.range;
      renderActiveDevice();
    });
  });

  document.querySelectorAll(".layer-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".layer-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const next = tileLayers[btn.dataset.layer];
      if (next && next !== currentBaseLayer) {
        map.removeLayer(currentBaseLayer);
        next.addTo(map);
        currentBaseLayer = next;
      }
    });
  });

  document.querySelectorAll(".cmd-btn").forEach((btn) => {
    btn.addEventListener("click", () => sendRemoteCommand(btn.dataset.cmd));
  });

  document.getElementById("sendMsgCmdBtn").addEventListener("click", () => {
    const msg = document.getElementById("lostMsgInput").value.trim();
    sendRemoteCommand(msg ? `MESSAGE ${msg}` : "MESSAGE Please return this phone to owner.");
  });

  document.getElementById("saveConfigBtn").addEventListener("click", () => {
    config.rtdbUrl = cleanUrl(document.getElementById("rtdbUrlInput").value);
    config.authToken = document.getElementById("rtdbTokenInput").value.trim();
    config.pollSec = Math.max(5, Number(document.getElementById("pollSecInput").value) || 10);
    localStorage.setItem(STORAGE_KEYS.url, config.rtdbUrl);
    localStorage.setItem(STORAGE_KEYS.token, config.authToken);
    localStorage.setItem(STORAGE_KEYS.pollSec, String(config.pollSec));
    startPolling();
  });

  document.getElementById("openSidebarBtn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("open");
  });
  document.getElementById("closeSidebarBtn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.remove("open");
  });

  lucide.createIcons();
  startPolling();
})();
