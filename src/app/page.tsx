"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Shield, MapPin, AlertTriangle, Terminal, Radio, Settings, Users,
  Lock, Siren, VolumeX, Camera, PowerOff, EyeOff, Eye, RefreshCw,
  Download, Navigation, Play, Pause, Maximize2, Minimize2, Plus, Copy,
  LogOut, Cpu, CheckCircle2, Smartphone, Crosshair, Scan
} from "lucide-react";
import {
  DEFAULT_RTDB, sha256Hex, verifyRelaySignature, generateJoinCode,
  generateAdminKey, formatTimeAgo, formatDateTime, haversineMeters, normalizePoint
} from "@/lib/firebase";
import type { MapPoint } from "@/components/LeafletMap";

const LeafletMap = dynamic(() => import("@/components/LeafletMap"), { ssr: false });

type ViewKey = "family" | "tracker" | "smstracker" | "controls" | "alerts" | "lastgasp" | "config";

const GUARD_FIELDS = [
  { key: "armed", label: "Master Protection Armed" },
  { key: "feat_tracking", label: "GPS Location Tracking" },
  { key: "feat_intruder", label: "Intruder Capture" },
  { key: "feat_sim", label: "SIM Watchdog" },
  { key: "feat_remote", label: "Remote Control" },
  { key: "feat_snatch", label: "Snatch Guard" },
  { key: "feat_charger", label: "Charger Guard" },
  { key: "feat_geofence", label: "Geofence Safe Zone" },
  { key: "feat_last_gasp", label: "Last-Gasp Emergency Alert" },
];

export default function DashboardPage() {
  const [rtdbUrl] = useState(DEFAULT_RTDB);
  const [sessionRole, setSessionRole] = useState<"" | "device" | "family" | "admin">("");
  const [lockedDeviceId, setLockedDeviceId] = useState("");
  const [familyId, setFamilyId] = useState("");
  const [familyData, setFamilyData] = useState<any>(null);
  const [sessionPairingKey, setSessionPairingKey] = useState("");
  const [accessInput, setAccessInput] = useState("");
  const [accessError, setAccessError] = useState("");
  const [showCreateFam, setShowCreateFam] = useState(false);
  const [newFamName, setNewFamName] = useState("");
  const [createdCreds, setCreatedCreds] = useState<{ code: string; adminKey: string } | null>(null);

  const [devices, setDevices] = useState<Record<string, any>>({});
  const [activeDeviceId, setActiveDeviceId] = useState("");
  const [activeView, setActiveView] = useState<ViewKey>("tracker");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [online, setOnline] = useState(false);

  // Map states
  const [layer, setLayer] = useState("hybrid");
  const [range, setRange] = useState("all");
  const [follow, setFollow] = useState(true);
  const [showTrail, setShowTrail] = useState(true);
  const [fitSignal, setFitSignal] = useState(0);
  const [focusPt, setFocusPt] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [playIdx, setPlayIdx] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const playTimer = useRef<any>(null);

  // Relay Map states
  const [relayLayer, setRelayLayer] = useState("hybrid");
  const [relayFollow, setRelayFollow] = useState(true);
  const [relayExpand, setRelayExpand] = useState(false);
  const [relayFitSig, setRelayFitSig] = useState(0);
  const [relayFocusPt, setRelayFocusPt] = useState<{ lat: number; lng: number; label: string } | null>(null);
  const [relayPlayIdx, setRelayPlayIdx] = useState<number | null>(null);
  const [relayPlaying, setRelayPlaying] = useState(false);
  const relayPlayTimer = useRef<any>(null);
  const [relayVerdicts, setRelayVerdicts] = useState<Record<string, "verified" | "invalid" | "unverified">>({});

  // Forms
  const [targetPhone, setTargetPhone] = useState("");
  const [relayPhone, setRelayPhone] = useState("");
  const [smsInterval, setSmsInterval] = useState(60);
  const [smsStatus, setSmsStatus] = useState("");
  const [cmdStatus, setCmdStatus] = useState("");
  const [cfgEmail, setCfgEmail] = useState("");
  const [cfgPhone, setCfgPhone] = useState("");
  const [cfgScript, setCfgScript] = useState("");
  const [cfgPin, setCfgPin] = useState("");
  const [cfgFeedback, setCfgFeedback] = useState("");
  const [famFeedback, setFamFeedback] = useState("");

  // Restore session
  useEffect(() => {
    const role = (localStorage.getItem("at_nx_role") || "") as "" | "device" | "family" | "admin";
    const devId = localStorage.getItem("at_nx_dev") || "";
    const fam = localStorage.getItem("at_nx_fam") || "";
    const pkey = sessionStorage.getItem("at_nx_pkey") || "";
    if (role) {
      setSessionRole(role);
      setLockedDeviceId(devId);
      setFamilyId(fam);
      setSessionPairingKey(pkey);
      if (role === "device" && devId) setActiveDeviceId(devId);
      if (role === "family") setActiveView("family");
    }
    const params = new URLSearchParams(window.location.search);
    const pair = (params.get("pair") || "").trim();
    if (pair) {
      try { window.history.replaceState({}, document.title, window.location.pathname); } catch {}
      setAccessInput(pair);
      unlockWithKey(pair);
    }
  }, []);

  const fetchAll = useCallback(async () => {
    if (!sessionRole) return;
    try {
      const base = rtdbUrl.replace(/\/+$/, "");
      if (sessionRole === "device" && lockedDeviceId) {
        const res = await fetch(`${base}/antitheft_devices/${encodeURIComponent(lockedDeviceId)}.json`, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          setDevices(data ? { [lockedDeviceId]: data } : {});
          setActiveDeviceId(lockedDeviceId);
          setOnline(true);
        }
        return;
      }
      if (sessionRole === "family" && familyId) {
        const [fRes, dRes] = await Promise.all([
          fetch(`${base}/antitheft_families/${encodeURIComponent(familyId)}.json`, { cache: "no-store" }),
          fetch(`${base}/antitheft_devices.json`, { cache: "no-store" }),
        ]);
        if (fRes.ok && dRes.ok) {
          const fData = await fRes.json();
          const allDevs = (await dRes.json()) || {};
          setFamilyData(fData || null);
          const memberIds = Object.keys(fData?.members || {});
          const scoped: Record<string, any> = {};
          memberIds.forEach((id) => {
            if (allDevs[id]) scoped[id] = allDevs[id];
          });
          setDevices(scoped);
          setOnline(true);
          setActiveDeviceId((prev) => (prev && scoped[prev] ? prev : memberIds[0] || ""));
        }
        return;
      }
      if (sessionRole === "admin") {
        const res = await fetch(`${base}/antitheft_devices.json`, { cache: "no-store" });
        if (res.ok) {
          const allDevs = (await res.json()) || {};
          setDevices(allDevs);
          setOnline(true);
          const ids = Object.keys(allDevs).sort(
            (a, b) => Number(allDevs[b]?.status?.last_seen || 0) - Number(allDevs[a]?.status?.last_seen || 0)
          );
          setActiveDeviceId((prev) => (prev && allDevs[prev] ? prev : ids[0] || ""));
        }
      }
    } catch {
      setOnline(false);
    }
  }, [sessionRole, lockedDeviceId, familyId, rtdbUrl]);

  useEffect(() => {
    if (!sessionRole) return;
    fetchAll();
    const timer = setInterval(fetchAll, 8000);
    return () => clearInterval(timer);
  }, [sessionRole, fetchAll]);

  const activeDev = activeDeviceId ? devices[activeDeviceId] : null;

  // Sync form inputs when active device changes
  useEffect(() => {
    if (!activeDev) return;
    const c = activeDev.config || {};
    setCfgEmail(c.owner_email || "");
    setCfgPhone(c.trusted_phone || "");
    setCfgScript(c.apps_script_url || "");
    const r = activeDev.emergency_redirect || {};
    if (r.target_phone) setTargetPhone(r.target_phone);
    if (r.relay_phone) setRelayPhone(r.relay_phone);
    if (r.interval_sec) setSmsInterval(Number(r.interval_sec));
  }, [activeDeviceId]);

  async function unlockWithKey(overrideKey?: string) {
    const raw = (overrideKey ?? accessInput).trim();
    if (!raw) {
      setAccessError("Enter your Pairing Key, Family Admin Key, or Emergency Web PIN.");
      return;
    }
    setAccessError("Verifying...");
    try {
      const hash = await sha256Hex(raw);
      const base = rtdbUrl.replace(/\/+$/, "");

      // 1. Super Admin
      try {
        const aRes = await fetch(`${base}/antitheft_admin/key_hash.json`, { cache: "no-store" });
        if (aRes.ok) {
          const aHash = await aRes.json();
          if (typeof aHash === "string" && aHash.trim().toLowerCase() === hash) {
            localStorage.setItem("at_nx_role", "admin");
            setSessionRole("admin");
            setAccessInput("");
            setAccessError("");
            setActiveView("tracker");
            return;
          }
        }
      } catch {}

      // 2. Family Admin Key
      try {
        const fRes = await fetch(`${base}/antitheft_families.json`, { cache: "no-store" });
        if (fRes.ok) {
          const fams = (await fRes.json()) || {};
          for (const [fId, fam] of Object.entries<any>(fams)) {
            if (typeof fam?.admin_key_hash === "string" && fam.admin_key_hash.trim().toLowerCase() === hash) {
              localStorage.setItem("at_nx_role", "family");
              localStorage.setItem("at_nx_fam", fId);
              setSessionRole("family");
              setFamilyId(fId);
              setFamilyData(fam);
              setAccessInput("");
              setAccessError("");
              setActiveView("family");
              return;
            }
          }
        }
      } catch {}

      // 3. Single Device Pairing Key or Emergency Web PIN
      const dRes = await fetch(`${base}/antitheft_devices.json`, { cache: "no-store" });
      if (!dRes.ok) {
        setAccessError(`Firebase error (HTTP ${dRes.status}).`);
        return;
      }
      const all = (await dRes.json()) || {};
      for (const [id, dev] of Object.entries<any>(all)) {
        const kh = dev?.status?.pairing_key_hash;
        const ph = dev?.status?.web_pin_hash;
        const matchedKey = typeof kh === "string" && kh.trim().toLowerCase() === hash;
        const matchedPin = typeof ph === "string" && ph.trim().toLowerCase() === hash;
        if (matchedKey || matchedPin) {
          localStorage.setItem("at_nx_role", "device");
          localStorage.setItem("at_nx_dev", id);
          if (matchedKey) {
            const norm = raw.toUpperCase().replace(/[-\s]/g, "");
            sessionStorage.setItem("at_nx_pkey", norm);
            setSessionPairingKey(norm);
          } else {
            sessionStorage.removeItem("at_nx_pkey");
            setSessionPairingKey("");
          }
          setSessionRole("device");
          setLockedDeviceId(id);
          setActiveDeviceId(id);
          setDevices({ [id]: dev });
          setAccessInput("");
          setAccessError("");
          setActiveView("tracker");
          return;
        }
      }
      setAccessError("Invalid key or PIN. Check your app Log tab or Family Admin card.");
    } catch (e: any) {
      setAccessError(`Connection error: ${e.message}`);
    }
  }

  async function createFamily() {
    const name = newFamName.trim() || "My Family";
    const code = generateJoinCode();
    const adminKey = generateAdminKey();
    const adminKeyHash = await sha256Hex(adminKey);
    const payload = {
      name,
      join_code: code,
      admin_key_hash: adminKeyHash,
      created_at: Date.now(),
      defaults: { owner_email: "", trusted_phone: "", apps_script_url: "", sms_pin: "" },
      members: {},
    };
    const res = await fetch(`${rtdbUrl}/antitheft_families/${code}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setCreatedCreds({ code, adminKey });
      localStorage.setItem("at_nx_role", "family");
      localStorage.setItem("at_nx_fam", code);
      setFamilyId(code);
      setFamilyData(payload);
    } else {
      setAccessError(`Could not create family (HTTP ${res.status}).`);
    }
  }

  function signOut() {
    localStorage.removeItem("at_nx_role");
    localStorage.removeItem("at_nx_dev");
    localStorage.removeItem("at_nx_fam");
    sessionStorage.removeItem("at_nx_pkey");
    setSessionRole("");
    setLockedDeviceId("");
    setFamilyId("");
    setFamilyData(null);
    setActiveDeviceId("");
    setDevices({});
    setSessionPairingKey("");
    setCreatedCreds(null);
  }

  // Direct GPS points (strictly separated from SMS Relay!)
  const directPointsAsc = useMemo<MapPoint[]>(() => {
    if (!activeDev) return [];
    const m = new Map<number, MapPoint>();
    if (activeDev.history && typeof activeDev.history === "object") {
      Object.entries<any>(activeDev.history).forEach(([k, v]) => {
        const pt = normalizePoint(v, k);
        if (pt) m.set(pt.timestamp, pt);
      });
    }
    const cur = normalizePoint(activeDev.location);
    if (cur) m.set(cur.timestamp, cur);
    const all = Array.from(m.values()).sort((a, b) => a.timestamp - b.timestamp);
    if (range === "current") return all.length ? [all[all.length - 1]] : [];
    const now = Date.now();
    if (range === "24h") return all.filter((p) => now - p.timestamp <= 86400000);
    if (range === "7d") return all.filter((p) => now - p.timestamp <= 7 * 86400000);
    return all;
  }, [activeDev, range]);

  // Verify SMS relay signatures asynchronously
  useEffect(() => {
    if (!activeDev?.relay_locations || !sessionPairingKey || !activeDeviceId) return;
    Object.entries<any>(activeDev.relay_locations).forEach(async ([k, v]) => {
      const ck = `${activeDeviceId}|${k}`;
      if (relayVerdicts[ck]) return;
      const verdict = await verifyRelaySignature(activeDeviceId, sessionPairingKey, v);
      setRelayVerdicts((prev) => ({ ...prev, [ck]: verdict }));
    });
  }, [activeDev, sessionPairingKey, activeDeviceId, relayVerdicts]);

  // Separate SMS Relay points
  const relayPointsAsc = useMemo<MapPoint[]>(() => {
    if (!activeDev?.relay_locations || typeof activeDev.relay_locations !== "object") return [];
    const arr: MapPoint[] = [];
    Object.entries<any>(activeDev.relay_locations).forEach(([k, v]) => {
      const pt = normalizePoint(v, k);
      if (!pt) return;
      const vState = sessionPairingKey ? relayVerdicts[`${activeDeviceId}|${k}`] || "unverified" : "unverified";
      if (vState === "invalid") return;
      arr.push({ ...pt, source: "sms_relay", relayVerified: vState === "verified" });
    });
    return arr.sort((a, b) => a.timestamp - b.timestamp);
  }, [activeDev, relayVerdicts, sessionPairingKey, activeDeviceId]);

  const directDistKm = useMemo(() => {
    let m = 0;
    for (let i = 1; i < directPointsAsc.length; i++) {
      const d = haversineMeters(directPointsAsc[i - 1].lat, directPointsAsc[i - 1].lng, directPointsAsc[i].lat, directPointsAsc[i].lng);
      if (d < 50000) m += d;
    }
    return (m / 1000).toFixed(2);
  }, [directPointsAsc]);

  const relayDistKm = useMemo(() => {
    let m = 0;
    for (let i = 1; i < relayPointsAsc.length; i++) {
      const d = haversineMeters(relayPointsAsc[i - 1].lat, relayPointsAsc[i - 1].lng, relayPointsAsc[i].lat, relayPointsAsc[i].lng);
      if (d < 50000) m += d;
    }
    return (m / 1000).toFixed(2);
  }, [relayPointsAsc]);

  const latestDirect = directPointsAsc[directPointsAsc.length - 1] || null;
  const alertsList = useMemo(() => {
    if (!activeDev?.alerts) return [];
    return Object.entries<any>(activeDev.alerts)
      .map(([k, v]) => ({ id: k, ...v, timestamp: Number(v?.timestamp || k || 0) }))
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [activeDev]);

  const lastGaspList = useMemo(() => {
    if (!activeDev?.last_gasp) return [];
    return Object.entries<any>(activeDev.last_gasp)
      .map(([k, v]) => ({ id: k, ...v, timestamp: Number(v?.timestamp || k || 0) }))
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [activeDev]);

  const commandsList = useMemo(() => {
    if (!activeDev?.commands) return [];
    return Object.entries<any>(activeDev.commands)
      .map(([k, v]) => ({ id: k, ...v, requested_at: Number(v?.requested_at || 0) }))
      .sort((a, b) => b.requested_at - a.requested_at);
  }, [activeDev]);

  async function sendCommand(action: string, targetId?: string) {
    const id = targetId || activeDeviceId;
    if (!id) return;
    const cmdId = `web_${Date.now()}`;
    const res = await fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/commands/${cmdId}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, status: "pending", requested_at: Date.now(), source: "nextjs_web" }),
    });
    setCmdStatus(res.ok ? `Sent "${action}" → waiting for phone.` : `Failed (HTTP ${res.status})`);
    if (res.ok) fetchAll();
  }

  async function toggleSmsRedirect(enabled: boolean) {
    if (!activeDeviceId) return;
    if (enabled && !targetPhone.trim() && !relayPhone.trim()) {
      setSmsStatus("Enter a Target Phone or Trusted Relay Phone.");
      return;
    }
    const payload = {
      enabled,
      target_phone: enabled ? targetPhone.trim() : "",
      relay_phone: enabled ? relayPhone.trim() : "",
      target_email: "",
      interval_sec: smsInterval,
      updated_at: Date.now(),
    };
    const res = await fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/emergency_redirect.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSmsStatus(res.ok ? (enabled ? "Live SMS Tracking started." : "SMS Tracking stopped.") : `Error HTTP ${res.status}`);
    if (res.ok) fetchAll();
  }

  async function saveDeviceConfig(extraPatch?: Record<string, any>) {
    if (!activeDeviceId) return;
    const payload: Record<string, any> = { updated_at: Date.now(), ...(extraPatch || {}) };
    if (!extraPatch) {
      if (cfgEmail.trim()) payload.owner_email = cfgEmail.trim();
      if (cfgPhone.trim()) payload.trusted_phone = cfgPhone.trim();
      if (cfgScript.trim()) payload.apps_script_url = cfgScript.trim();
      if (cfgPin.trim()) payload.sms_pin = cfgPin.trim();
    }
    const res = await fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/config.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!extraPatch) {
      setCfgFeedback(res.ok ? "Saved & synced to phone!" : `Failed HTTP ${res.status}`);
      if (res.ok) setCfgPin("");
    }
    if (res.ok) fetchAll();
  }

  async function saveFamilyDefaults() {
    if (!familyId) return;
    const defaults: Record<string, any> = { updated_at: Date.now() };
    if (cfgEmail.trim()) defaults.owner_email = cfgEmail.trim();
    if (cfgPhone.trim()) defaults.trusted_phone = cfgPhone.trim();
    if (cfgScript.trim()) defaults.apps_script_url = cfgScript.trim();
    if (cfgPin.trim()) defaults.sms_pin = cfgPin.trim();
    await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/defaults.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(defaults),
    });
    // Push shared defaults to every member phone automatically
    const memberIds = Object.keys(familyData?.members || {});
    await Promise.all(
      memberIds.map((id) =>
        fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/config.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(defaults),
        })
      )
    );
    setFamFeedback(`Synced defaults to ${memberIds.length} member phone(s)!`);
    if (cfgPin.trim()) setCfgPin("");
    fetchAll();
  }

  async function removeFamilyMember(memberId: string) {
    if (!familyId) return;
    await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/members/${encodeURIComponent(memberId)}.json`, {
      method: "DELETE",
    });
    fetchAll();
  }

  function exportCsv() {
    if (!directPointsAsc.length) return;
    const rows = ["timestamp,iso,lat,lng,accuracy_m,battery_pct,network,trigger"];
    directPointsAsc.forEach((p) =>
      rows.push(`${p.timestamp},${new Date(p.timestamp).toISOString()},${p.lat},${p.lng},${p.accuracy},${p.battery},${p.network},${p.trigger}`)
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv" }));
    a.download = `${activeDeviceId || "device"}_gps.csv`;
    a.click();
  }

  function togglePlay(isRelay: boolean) {
    const list = isRelay ? relayPointsAsc : directPointsAsc;
    if (!list.length) return;
    const timerRef = isRelay ? relayPlayTimer : playTimer;
    const setFlag = isRelay ? setRelayPlaying : setPlaying;
    const setIdx = isRelay ? setRelayPlayIdx : setPlayIdx;
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
      setFlag(false);
      return;
    }
    let idx = 0;
    setFlag(true);
    setIdx(0);
    timerRef.current = setInterval(() => {
      idx++;
      if (idx >= list.length) {
        clearInterval(timerRef.current);
        timerRef.current = null;
        setFlag(false);
      } else {
        setIdx(idx);
      }
    }, 450);
  }

  // ACCESS GATE
  if (!sessionRole || createdCreds) {
    return (
      <div className="access-gate">
        <div className="access-card" style={{ maxWidth: 430 }}>
          <div className="access-logo"><Shield size={26} /></div>
          <h2>{createdCreds ? "Family Created!" : "Anti-Theft Console"}</h2>

          {createdCreds ? (
            <div style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 10 }}>
              <p style={{ color: "#cbd5e1", fontSize: 13 }}>Save BOTH codes safely right now:</p>
              <div className="metric-card" style={{ padding: 12 }}>
                <div className="metric-label">Family Join Code (give to Sister / Children)</div>
                <div className="mono" style={{ fontSize: 20, color: "#34d399", fontWeight: 700 }}>{createdCreds.code}</div>
              </div>
              <div className="metric-card" style={{ padding: 12 }}>
                <div className="metric-label">Family Admin Key (ONLY for you to log in!)</div>
                <div className="mono" style={{ fontSize: 20, color: "#f8fafc", fontWeight: 700 }}>{createdCreds.adminKey}</div>
              </div>
              <button
                className="btn-emerald access-btn"
                onClick={() => {
                  setCreatedCreds(null);
                  setSessionRole("family");
                  setActiveView("family");
                }}
              >
                Open Family Admin Dashboard
              </button>
            </div>
          ) : !showCreateFam ? (
            <>
              <p>Enter your <strong>Secret Pairing Key</strong>, <strong>Family Admin Key</strong>, or <strong>Emergency Web PIN</strong>.</p>
              <input
                type="password"
                className="text-input mono"
                placeholder="e.g. K7P9-M2X4"
                value={accessInput}
                onChange={(e) => setAccessInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && unlockWithKey()}
              />
              <button className="btn-emerald access-btn" onClick={() => unlockWithKey()}>
                Unlock Dashboard
              </button>
              <button className="btn-surface access-btn" onClick={() => setShowCreateFam(true)}>
                <Plus size={16} /> Create New Family (Admin)
              </button>
              <div className="access-error">{accessError}</div>
            </>
          ) : (
            <>
              <p>Create one Family Admin dashboard so your children/sister only enter a short Join Code.</p>
              <input
                type="text"
                className="text-input"
                placeholder="Family Name (e.g. Shah Family)"
                value={newFamName}
                onChange={(e) => setNewFamName(e.target.value)}
              />
              <button className="btn-emerald access-btn" onClick={createFamily}>Create Family &amp; Generate Codes</button>
              <button className="btn-surface access-btn" onClick={() => setShowCreateFam(false)}>Back to Sign In</button>
              <div className="access-error">{accessError}</div>
            </>
          )}
        </div>
      </div>
    );
  }

  const rNode = activeDev?.emergency_redirect;
  const rOn = Boolean(rNode && rNode.enabled && (rNode.target_phone || rNode.relay_phone));
  const healthMissing: string[] = [];
  if (activeDev?.status) {
    if (activeDev.status.notif_ok === false) healthMissing.push("Notif OFF");
    if (activeDev.status.sms_ok === false) healthMissing.push("SMS OFF");
    if (activeDev.status.loc_ok === false) healthMissing.push("Loc OFF");
    if (activeDev.status.gps_on === false) healthMissing.push("GPS OFF");
  }

  const navItems: { key: ViewKey; label: string; icon: any; badge?: string }[] = [
    ...(sessionRole === "family" || sessionRole === "admin"
      ? [{ key: "family" as ViewKey, label: "Family Admin", icon: Users, badge: String(Object.keys(devices).length) }]
      : []),
    { key: "tracker", label: "Live GPS Map", icon: MapPin },
    { key: "smstracker", label: "SMS Live Tracker", icon: Radio, badge: rOn ? "ON" : undefined },
    { key: "controls", label: "Remote Commands", icon: Terminal },
    { key: "alerts", label: "Security Alerts", icon: AlertTriangle, badge: alertsList.length ? String(alertsList.length) : undefined },
    { key: "lastgasp", label: "Last-Gasp Vault", icon: Cpu, badge: lastGaspList.length ? String(lastGaspList.length) : undefined },
    { key: "config", label: "Config & Alerts", icon: Settings },
  ];

  return (
    <div className="dashboard-shell">
      <div className={`sidebar-backdrop ${sidebarOpen ? "open" : ""}`} onClick={() => setSidebarOpen(false)} />
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-logo"><Shield size={20} /></div>
          <div className="brand-text">
            <h1>Anti-Theft <span>OS</span></h1>
            <span className="brand-sub">{sessionRole === "family" ? familyData?.name || "Family Admin" : sessionRole === "admin" ? "Super Admin" : "Device Console"}</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          {navItems.map((it) => {
            const Icon = it.icon;
            return (
              <button
                key={it.key}
                className={`nav-item ${activeView === it.key ? "active" : ""}`}
                onClick={() => { setActiveView(it.key); setSidebarOpen(false); }}
              >
                <Icon size={17} />
                <span>{it.label}</span>
                {it.badge && <span className="nav-badge">{it.badge}</span>}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button className="nav-item" onClick={signOut}><LogOut size={16} /><span>Sign Out / Lock</span></button>
        </div>
      </aside>

      <main className="main-shell">
        <header className="top-header">
          <div className="header-left">
            <button className="icon-btn mobile-only" onClick={() => setSidebarOpen(true)} aria-label="Menu">☰</button>
            <div className="header-titles">
              <div className="title-row">
                <h2>{navItems.find((n) => n.key === activeView)?.label || "Dashboard"}</h2>
                <span className={`live-rtdb-pill ${online ? "" : "offline"}`}>
                  <span className="pulse-dot" />
                  <span>{online ? "LIVE RTDB" : "RETRY"}</span>
                </span>
              </div>
              <p className="header-subtitle">
                {activeDev?.status?.member_label || activeDev?.status?.model || activeDeviceId || "No device selected"}
                {healthMissing.length > 0 && <span style={{ color: "#fb7185", marginLeft: 8 }}>⚠ {healthMissing.join(", ")}</span>}
              </p>
            </div>
          </div>

          <div className="header-right">
            {(sessionRole === "family" || sessionRole === "admin") && (
              <select
                className="text-input mono"
                style={{ width: "auto", minWidth: 160, padding: "7px 10px", fontSize: 12 }}
                value={activeDeviceId}
                onChange={(e) => setActiveDeviceId(e.target.value)}
              >
                {Object.keys(devices).length === 0 && <option value="">No phones yet</option>}
                {Object.entries<any>(devices).map(([id, d]) => {
                  const seen = Number(d?.status?.last_seen || 0);
                  const live = seen > 0 && Date.now() - seen < 5 * 60000;
                  return (
                    <option key={id} value={id}>
                      {d?.status?.member_label || d?.status?.model || id} — {live ? "LIVE" : formatTimeAgo(seen)}
                    </option>
                  );
                })}
              </select>
            )}
            <button className="icon-btn" onClick={fetchAll} title="Refresh"><RefreshCw size={16} /></button>
          </div>
        </header>

        <div className="content-pane">
          {/* FAMILY ADMIN CONSOLE */}
          {activeView === "family" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {sessionRole === "family" && (
                <div className="section-card config-card">
                  <div className="section-head">
                    <div>
                      <h3>{familyData?.name || "Family Admin"} — Join Code</h3>
                      <p>Give this code to sister/children inside StealthApp → Settings → Family Mode → Join Family.</p>
                    </div>
                    <button
                      className="btn-emerald"
                      onClick={() => { navigator.clipboard?.writeText(familyId); setFamFeedback("Join Code copied!"); }}
                    >
                      <Copy size={15} /> {familyId}
                    </button>
                  </div>
                </div>
              )}

              <div className="section-card config-card">
                <div className="section-head">
                  <div>
                    <h3>Family Phones ({Object.keys(devices).length})</h3>
                    <p>Every phone stores data in its own isolated database node (zero mixing).</p>
                  </div>
                </div>
                {Object.keys(devices).length === 0 ? (
                  <div className="empty-box">No family phones joined yet. Enter Join Code <strong>{familyId}</strong> inside StealthApp!</div>
                ) : (
                  <div className="alert-list">
                    {Object.entries<any>(devices).map(([id, d]) => {
                      const st = d?.status || {};
                      const seen = Number(st.last_seen || 0);
                      const live = seen > 0 && Date.now() - seen < 5 * 60000;
                      const warns = [];
                      if (st.notif_ok === false) warns.push("Notif OFF");
                      if (st.sms_ok === false) warns.push("SMS OFF");
                      if (st.loc_ok === false) warns.push("Loc OFF");
                      if (st.gps_on === false) warns.push("GPS OFF");
                      return (
                        <div key={id} className="alert-item" style={{ borderColor: activeDeviceId === id ? "#10b981" : undefined }}>
                          <div className="alert-top">
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <Smartphone size={16} />
                              <strong>{st.member_label || st.model || id}</strong>
                              <span className={live ? "live-tag" : "warn-tag"}>{live ? "LIVE" : formatTimeAgo(seen)}</span>
                              {st.battery_pct >= 0 && <span className="mono" style={{ fontSize: 12, color: "#94a3b8" }}>{st.battery_pct}%</span>}
                              {warns.length > 0 && <span className="warn-tag" style={{ background: "rgba(244,63,94,0.2)", color: "#fb7185" }}>{warns.join(", ")}</span>}
                            </div>
                            <span className="mono" style={{ fontSize: 11, color: "#64748b" }}>{id}</span>
                          </div>
                          <div className="alert-actions" style={{ marginTop: 10, flexWrap: "wrap" }}>
                            <button className="table-btn" onClick={() => { setActiveDeviceId(id); setActiveView("tracker"); }}>Open Map</button>
                            <button className="table-btn" onClick={() => sendCommand("LOCK", id)}>Lock</button>
                            <button className="table-btn" onClick={() => sendCommand("SIREN", id)}>Siren</button>
                            <button className="table-btn" onClick={() => sendCommand("LOCATE", id)}>Locate</button>
                            {sessionRole === "family" && (
                              <button className="table-btn" style={{ color: "#fb7185" }} onClick={() => removeFamilyMember(id)}>Remove</button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {activeDev && (
                <div className="section-card config-card">
                  <div className="section-head">
                    <div>
                      <h3>Remote Guard Controls — {activeDev?.status?.member_label || activeDeviceId}</h3>
                      <p>Admin controls every guard switch remotely (synced to phone config).</p>
                    </div>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 }}>
                    {GUARD_FIELDS.map((g) => {
                      const val = g.key === "armed"
                        ? Boolean(activeDev?.config?.armed ?? activeDev?.status?.armed)
                        : Boolean(activeDev?.config?.[g.key] ?? true);
                      return (
                        <button
                          key={g.key}
                          className={val ? "btn-emerald" : "btn-surface"}
                          style={{ justifyContent: "space-between", width: "100%" }}
                          onClick={() => saveDeviceConfig({ [g.key]: !val })}
                        >
                          <span>{g.label}</span>
                          <strong>{val ? "ON" : "OFF"}</strong>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {sessionRole === "family" && (
                <div className="section-card config-card">
                  <div className="section-head">
                    <div>
                      <h3>Shared Family Alert Defaults</h3>
                      <p>Set once here — automatically pushed to every family member phone!</p>
                    </div>
                  </div>
                  <div className="form-stack">
                    <input className="text-input" placeholder="Admin Email (all alerts go here)" value={cfgEmail} onChange={(e) => setCfgEmail(e.target.value)} />
                    <input className="text-input mono" placeholder="Admin Phone Number" value={cfgPhone} onChange={(e) => setCfgPhone(e.target.value)} />
                    <input className="text-input mono" placeholder="Google Apps Script URL (optional)" value={cfgScript} onChange={(e) => setCfgScript(e.target.value)} />
                    <input className="text-input mono" type="password" placeholder="Shared SMS Command PIN (4-8 digits)" value={cfgPin} onChange={(e) => setCfgPin(e.target.value)} />
                    <div className="form-actions">
                      <button className="btn-emerald" onClick={saveFamilyDefaults}>Push to All Family Phones</button>
                      <span className="save-feedback">{famFeedback}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* LIVE GPS MAP (DIRECT ONLY) */}
          {activeView === "tracker" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="metrics-grid">
                <div className="metric-card">
                  <div className="metric-label">Live Coordinates</div>
                  <div className="metric-value mono">{latestDirect ? `${latestDirect.lat.toFixed(5)}, ${latestDirect.lng.toFixed(5)}` : "Waiting"}</div>
                  <div className="metric-sub">{latestDirect ? `±${Math.round(latestDirect.accuracy)} m • ${latestDirect.provider}` : "--"}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Last Update</div>
                  <div className="metric-value">{latestDirect ? formatTimeAgo(latestDirect.timestamp) : "No signal"}</div>
                  <div className="metric-sub">{latestDirect ? formatDateTime(latestDirect.timestamp) : "--"}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Battery &amp; Network</div>
                  <div className="metric-value">{activeDev?.status?.battery_pct >= 0 ? `${activeDev.status.battery_pct}%` : "--"}</div>
                  <div className="metric-sub">{activeDev?.status?.network || "--"}</div>
                </div>
                <div className="metric-card">
                  <div className="metric-label">Route Stats</div>
                  <div className="metric-value">{directPointsAsc.length} pts • {directDistKm} km</div>
                  <div className="metric-sub">{alertsList.length} security alert(s)</div>
                </div>
              </div>

              <div className="toolbar-card">
                <div className="toolbar-group">
                  <div className="segmented-group">
                    {["current", "all", "24h", "7d"].map((r) => (
                      <button key={r} className={`seg-btn ${range === r ? "active" : ""}`} onClick={() => setRange(r)}>{r.toUpperCase()}</button>
                    ))}
                  </div>
                  <div className="segmented-group">
                    {["hybrid", "streets", "satellite", "dark"].map((l) => (
                      <button key={l} className={`seg-btn ${layer === l ? "active" : ""}`} onClick={() => setLayer(l)}>{l}</button>
                    ))}
                  </div>
                  <button className={`toggle-pill ${showTrail ? "active" : ""}`} onClick={() => setShowTrail((v) => !v)}>Trail</button>
                  <button className={`toggle-pill ${follow ? "active" : ""}`} onClick={() => setFollow((v) => !v)}><Crosshair size={14} /> Follow</button>
                  <button className="toggle-pill" onClick={() => setFitSignal((s) => s + 1)}><Scan size={14} /> Fit</button>
                </div>
                <div className="toolbar-group">
                  <button className="btn-emerald" onClick={() => sendCommand("LOCATE")}>Fetch Live Now</button>
                  {latestDirect && (
                    <a className="btn-surface" href={`https://www.google.com/maps?q=${latestDirect.lat},${latestDirect.lng}`} target="_blank" rel="noopener noreferrer">
                      <Navigation size={14} /> Maps
                    </a>
                  )}
                  <button className="btn-surface" onClick={exportCsv}><Download size={14} /> CSV</button>
                </div>
              </div>

              <div className="map-card">
                <LeafletMap
                  points={directPointsAsc}
                  layer={layer}
                  follow={follow}
                  showTrail={showTrail}
                  height={440}
                  accentColor="#10b981"
                  playbackIdx={playIdx}
                  focusPoint={focusPt}
                  fitSignal={fitSignal}
                />
                <div className="playback-dock">
                  <button className="play-btn" onClick={() => togglePlay(false)}>
                    {playing ? <Pause size={16} /> : <Play size={16} />}
                  </button>
                  <div className="playback-track">
                    <div className="playback-labels">
                      <span>{playIdx !== null && directPointsAsc[playIdx] ? formatDateTime(directPointsAsc[playIdx].timestamp) : "Route Playback Ready"}</span>
                      <span className="mono">{playIdx !== null ? playIdx + 1 : directPointsAsc.length} / {directPointsAsc.length}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, directPointsAsc.length - 1)}
                      value={playIdx ?? Math.max(0, directPointsAsc.length - 1)}
                      onChange={(e) => { setFollow(false); setPlayIdx(Number(e.target.value)); }}
                    />
                  </div>
                </div>
              </div>

              <div className="table-card">
                <div className="table-header"><h3>Location Movement History (Direct GPS)</h3></div>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead><tr><th>Time</th><th>Coordinates</th><th>Trigger</th><th>Battery</th><th>Action</th></tr></thead>
                    <tbody>
                      {[...directPointsAsc].reverse().slice(0, 40).map((p) => (
                        <tr key={p.timestamp}>
                          <td>{formatDateTime(p.timestamp)}</td>
                          <td className="mono" style={{ color: "#6ee7b7" }}>{p.lat.toFixed(6)}, {p.lng.toFixed(6)}</td>
                          <td>{p.trigger}</td>
                          <td>{p.battery >= 0 ? `${p.battery}%` : "--"} • {p.network}</td>
                          <td>
                            <button className="table-btn" onClick={() => { setFollow(false); setFocusPt({ lat: p.lat, lng: p.lng, label: formatDateTime(p.timestamp) }); }}>Focus</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* DEDICATED EMERGENCY SMS LIVE TRACKER + SEPARATE RELAY MAP */}
          {activeView === "smstracker" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className={`relay-top-grid ${relayExpand ? "expanded" : ""}`}>
                <div className="section-card config-card">
                  <div className="section-head">
                    <div>
                      <h3>Emergency SMS Live Tracker</h3>
                      <p>Send live Google Maps GPS &amp; silent SMS-to-Cloud relay packets.</p>
                    </div>
                    <span className={`badge-pill ${rOn ? "rose" : "emerald"}`}>{rOn ? `ACTIVE • ${rNode.interval_sec || 60}s` : "IDLE"}</span>
                  </div>
                  <div className="form-stack">
                    <label className="field-label">Target Phone (Friend / Stranger)</label>
                    <input className="text-input mono" placeholder="03001234567" value={targetPhone} onChange={(e) => setTargetPhone(e.target.value)} />
                    <label className="field-label">Trusted Relay Phone (StealthApp Installed)</label>
                    <input className="text-input mono" placeholder="03111234567 (optional)" value={relayPhone} onChange={(e) => setRelayPhone(e.target.value)} />
                    <label className="field-label">SMS Interval</label>
                    <select className="text-input mono" value={smsInterval} onChange={(e) => setSmsInterval(Number(e.target.value))}>
                      <option value={30}>Every 30 seconds</option>
                      <option value={60}>Every 60 seconds (Recommended)</option>
                      <option value={120}>Every 2 minutes</option>
                      <option value={300}>Every 5 minutes</option>
                    </select>
                    <div className="form-actions">
                      <button className={rOn ? "btn-danger" : "btn-emerald"} onClick={() => toggleSmsRedirect(!rOn)}>
                        <Radio size={15} /> {rOn ? "Stop SMS Tracking" : "Start SMS Tracking"}
                      </button>
                      <span className="save-feedback">{smsStatus}</span>
                    </div>
                    <div className="field-hint">
                      Offline SMS: <code>AT#PIN#TRACK_SMS</code> • <code>AT#PIN#TRACK_SMS 0300...</code> • <code>AT#PIN#STOP_SMS</code>
                    </div>
                  </div>
                </div>

                <div className="map-card relay-map-card">
                  <div className="relay-map-head">
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <h3 style={{ margin: 0, fontSize: 15 }}>Live SMS Relay Map</h3>
                        <span className="badge-pill emerald">{relayPointsAsc.length} Fixes</span>
                      </div>
                      <div className="relay-stats-line">
                        {relayPointsAsc.length ? `${relayDistKm} km • Latest ${formatTimeAgo(relayPointsAsc[relayPointsAsc.length - 1].timestamp)}` : "Waiting for offline SMS relay fixes…"}
                      </div>
                    </div>
                    <div className="relay-map-actions">
                      <div className="segmented-group">
                        {["hybrid", "streets", "dark"].map((l) => (
                          <button key={l} className={`seg-btn ${relayLayer === l ? "active" : ""}`} onClick={() => setRelayLayer(l)}>{l}</button>
                        ))}
                      </div>
                      <button className={`toggle-pill ${relayFollow ? "active" : ""}`} onClick={() => setRelayFollow((v) => !v)}>Follow</button>
                      <button className="toggle-pill" onClick={() => setRelayFitSig((s) => s + 1)}>Fit</button>
                      <button className={`toggle-pill ${relayExpand ? "active" : ""}`} onClick={() => setRelayExpand((v) => !v)}>
                        {relayExpand ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {relayExpand ? "Split" : "Expand"}
                      </button>
                    </div>
                  </div>
                  <LeafletMap
                    points={relayPointsAsc}
                    layer={relayLayer}
                    follow={relayFollow}
                    showTrail={true}
                    height={relayExpand ? 500 : 360}
                    accentColor="#38bdf8"
                    playbackIdx={relayPlayIdx}
                    focusPoint={relayFocusPt}
                    fitSignal={relayFitSig}
                    isRelay={true}
                  />
                  <div className="playback-dock">
                    <button className="play-btn" onClick={() => togglePlay(true)}>
                      {relayPlaying ? <Pause size={16} /> : <Play size={16} />}
                    </button>
                    <div className="playback-track">
                      <div className="playback-labels">
                        <span>{relayPlayIdx !== null && relayPointsAsc[relayPlayIdx] ? formatDateTime(relayPointsAsc[relayPlayIdx].timestamp) : "Relay Route Ready"}</span>
                        <span className="mono">{relayPlayIdx !== null ? relayPlayIdx + 1 : relayPointsAsc.length} / {relayPointsAsc.length}</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(0, relayPointsAsc.length - 1)}
                        value={relayPlayIdx ?? Math.max(0, relayPointsAsc.length - 1)}
                        onChange={(e) => { setRelayFollow(false); setRelayPlayIdx(Number(e.target.value)); }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="section-card config-card">
                <div className="section-head">
                  <div>
                    <h3>SMS Relay History &amp; Offline GPS Activity</h3>
                    <p>Strictly separated from direct Live GPS. Visible only to matching key owner.</p>
                  </div>
                  <span className="badge-pill emerald">{relayDistKm} km</span>
                </div>
                {relayPointsAsc.length === 0 ? (
                  <div className="empty-box">No SMS relay locations received yet.</div>
                ) : (
                  <div className="alert-list">
                    {[...relayPointsAsc].reverse().map((rp) => (
                      <div key={rp.timestamp} className="alert-item">
                        <div className="alert-top">
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <span className={rp.relayVerified ? "live-tag" : "warn-tag"}>{rp.relayVerified ? "VERIFIED KEY" : "VIA SMS RELAY"}</span>
                            <strong>{formatDateTime(rp.timestamp)}</strong>
                          </div>
                          <span className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>{rp.battery >= 0 ? `${rp.battery}%` : "--"} • {rp.network}</span>
                        </div>
                        <div style={{ fontSize: 12, color: "#cbd5e1", marginTop: 6 }}>
                          From: <strong className="mono">{rp.relayedFrom || "unknown"}</strong> • <span className="mono" style={{ color: "#6ee7b7" }}>{rp.lat.toFixed(6)}, {rp.lng.toFixed(6)}</span>
                        </div>
                        <div className="alert-actions" style={{ marginTop: 8 }}>
                          <button className="table-btn" onClick={() => { setRelayFollow(false); setRelayFocusPt({ lat: rp.lat, lng: rp.lng, label: `Via SMS Relay • ${rp.relayedFrom || "unknown"}` }); }}>Show on Relay Map</button>
                          <a className="table-btn gmaps" href={`https://www.google.com/maps?q=${rp.lat},${rp.lng}`} target="_blank" rel="noopener noreferrer">Google Maps</a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* REMOTE COMMANDS */}
          {activeView === "controls" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="section-card config-card">
                <div className="section-head"><div><h3>Remote Command Center</h3><p>{cmdStatus || "Dispatched instantly via Firebase RTDB."}</p></div></div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: 10 }}>
                  <button className="btn-emerald" onClick={() => sendCommand("LOCATE")}><MapPin size={15} /> Locate Now</button>
                  <button className="btn-danger" onClick={() => sendCommand("LOCK")}><Lock size={15} /> Lock Screen</button>
                  <button className="btn-danger" onClick={() => sendCommand("SIREN")}><Siren size={15} /> Sound Siren</button>
                  <button className="btn-surface" onClick={() => sendCommand("STOP")}><VolumeX size={15} /> Stop Siren</button>
                  <button className="btn-surface" onClick={() => sendCommand("CAPTURE")}><Camera size={15} /> Capture Intruder</button>
                  <button className="btn-surface" onClick={() => sendCommand("SHUTDOWN")}><PowerOff size={15} /> Fake Shutdown</button>
                  <button className="btn-surface" onClick={() => sendCommand("HIDE")}><EyeOff size={15} /> Hide Icon</button>
                  <button className="btn-surface" onClick={() => sendCommand("SHOW")}><Eye size={15} /> Show Icon</button>
                </div>
              </div>
              <div className="section-card config-card">
                <h3>Command Queue</h3>
                {commandsList.length === 0 ? <div className="empty-box">No commands sent yet.</div> : (
                  <div className="queue-list">
                    {commandsList.slice(0, 20).map((c) => (
                      <div key={c.id} className="queue-item">
                        <div><strong>{c.action}</strong><div className="queue-time">{formatDateTime(c.requested_at)}</div></div>
                        <span className={`queue-status ${c.status === "executed" ? "done" : ""}`}>{c.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ALERTS */}
          {activeView === "alerts" && (
            <div className="section-card config-card">
              <h3>Intruder &amp; Security Alerts</h3>
              {alertsList.length === 0 ? <div className="empty-box">No security alerts recorded.</div> : (
                <div className="alert-list">
                  {alertsList.map((a) => (
                    <div key={a.id} className="alert-item">
                      <div className="alert-top"><strong>{a.type || "Alert"}</strong><span className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>{formatDateTime(a.timestamp)}</span></div>
                      <div style={{ fontSize: 13, color: "#cbd5e1", marginTop: 4 }}>{a.details || ""}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* LAST-GASP VAULT */}
          {activeView === "lastgasp" && (
            <div className="section-card config-card">
              <h3>Last-Gasp Emergency Vault</h3>
              {lastGaspList.length === 0 ? <div className="empty-box">No Last-Gasp snapshots yet.</div> : (
                <div className="alert-list">
                  {lastGaspList.map((g) => (
                    <div key={g.id} className="alert-item">
                      <div className="alert-top"><strong>{g.trigger || "Emergency"}</strong><span className="mono" style={{ fontSize: 11, color: "#94a3b8" }}>{formatDateTime(g.timestamp)}</span></div>
                      <div style={{ fontSize: 12, color: "#cbd5e1", marginTop: 6 }}>
                        Battery: {g.battery_pct ?? "--"}% • {g.model || ""} • Carrier: {g.network_operator || "--"} • Wi-Fi: {Array.isArray(g.nearby_wifi) ? g.nearby_wifi.join(", ") : "None"}
                      </div>
                      {Number.isFinite(Number(g.lat)) && Number.isFinite(Number(g.lng)) && (
                        <div className="alert-actions" style={{ marginTop: 8 }}>
                          <a className="table-btn gmaps" href={`https://www.google.com/maps?q=${g.lat},${g.lng}`} target="_blank" rel="noopener noreferrer">Google Maps</a>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* CONFIG & ALERTS */}
          {activeView === "config" && (
            <div className="section-card config-card">
              <div className="section-head"><div><h3>Config &amp; Alerts ({activeDeviceId || "No device"})</h3><p>Synced to antitheft_devices/{activeDeviceId}/config.json</p></div></div>
              <div className="form-stack">
                <label className="field-label">Owner Email</label>
                <input className="text-input" placeholder="you@gmail.com" value={cfgEmail} onChange={(e) => setCfgEmail(e.target.value)} />
                <label className="field-label">Trusted Emergency Phone</label>
                <input className="text-input mono" placeholder="03001234567" value={cfgPhone} onChange={(e) => setCfgPhone(e.target.value)} />
                <label className="field-label">Google Apps Script URL</label>
                <input className="text-input mono" placeholder="https://script.google.com/..." value={cfgScript} onChange={(e) => setCfgScript(e.target.value)} />
                <label className="field-label">SMS Command PIN (4-8 digits)</label>
                <input className="text-input mono" type="password" placeholder="Leave blank to keep current" value={cfgPin} onChange={(e) => setCfgPin(e.target.value)} />
                <div className="form-actions">
                  <button className="btn-emerald" onClick={() => saveDeviceConfig()}><CheckCircle2 size={15} /> Save &amp; Sync to Phone</button>
                  <span className="save-feedback">{cfgFeedback}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
