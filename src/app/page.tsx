"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Shield, MapPin, AlertTriangle, Terminal, Radio, Settings, Users,
  Lock, Siren, VolumeX, Camera, PowerOff, EyeOff, Eye, RefreshCw,
  Download, Navigation, Play, Pause, Maximize2, Minimize2, Plus, Copy,
  LogOut, Cpu, CheckCircle2, Smartphone, Crosshair, Scan, Trash2,
  KeyRound, ChevronDown, ChevronUp, Battery, Wifi
} from "lucide-react";
import {
  DEFAULT_RTDB, sha256Hex, verifyRelaySignature, generateJoinCode,
  generateAdminKey, formatTimeAgo, formatDateTime, haversineMeters, normalizePoint,
  isValidAppsScriptUrl, escapeCsvCell
} from "@/lib/firebase";
import type { MapPoint } from "@/components/LeafletMap";

const LeafletMap = dynamic(() => import("@/components/LeafletMap"), { ssr: false });

type ViewKey = "family" | "tracker" | "smstracker" | "controls" | "alerts" | "lastgasp" | "config";
type GateTab = "family" | "manual";

const GUARD_FIELDS = [
  { key: "armed", label: "Master Protection Armed", desc: "Continuous GPS & tamper guards" },
  { key: "feat_tracking", label: "GPS Location Tracking", desc: "Live route & history sync" },
  { key: "feat_intruder", label: "Intruder Capture", desc: "Wrong PIN photo & email alert" },
  { key: "feat_sim", label: "SIM Watchdog", desc: "Alert on SIM swap/removal" },
  { key: "feat_remote", label: "Remote Control", desc: "Lock, siren & locate commands" },
  { key: "feat_snatch", label: "Snatch Guard", desc: "Sudden grab/pull detection" },
  { key: "feat_charger", label: "Charger Guard", desc: "Unplug alarm trigger" },
  { key: "feat_geofence", label: "Geofence Safe Zone", desc: "Alert when leaving zone" },
  { key: "feat_last_gasp", label: "Last-Gasp Alert", desc: "Final snapshot before shutoff" },
];

export default function DashboardPage() {
  const [rtdbUrl] = useState(DEFAULT_RTDB);
  const [sessionRole, setSessionRole] = useState<"" | "device" | "family" | "admin">("");
  const [lockedDeviceId, setLockedDeviceId] = useState("");
  const [familyId, setFamilyId] = useState("");
  const [familyData, setFamilyData] = useState<any>(null);
  const [sessionPairingKey, setSessionPairingKey] = useState("");

  // Dual-mode login gate state
  const [gateTab, setGateTab] = useState<GateTab>("family");
  const [accessInput, setAccessInput] = useState("");
  const [accessError, setAccessError] = useState("");
  const [showCreateFam, setShowCreateFam] = useState(false);
  const [newFamName, setNewFamName] = useState("");
  const [newFamRecovery, setNewFamRecovery] = useState("");
  const [createdCreds, setCreatedCreds] = useState<{ code: string; adminKey: string; name: string } | null>(null);
  const [credsCopied, setCredsCopied] = useState("");

  // Forgot / Reset Admin Key & Family Key state
  const [showResetKey, setShowResetKey] = useState(false);
  const [resetFamIdent, setResetFamIdent] = useState("");
  const [resetProof, setResetProof] = useState("");
  const [resetNewAdminKey, setResetNewAdminKey] = useState("");
  const [resetAlsoJoinCode, setResetAlsoJoinCode] = useState(false);
  const [resetResult, setResetResult] = useState<{ code: string; adminKey: string; oldCode?: string } | null>(null);

  // In-console Security Keys rotation state
  const [customAdminKey, setCustomAdminKey] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [rotatedKeyDisplay, setRotatedKeyDisplay] = useState("");
  const [keyActionMsg, setKeyActionMsg] = useState("");

  const [devices, setDevices] = useState<Record<string, any>>({});
  const [activeDeviceId, setActiveDeviceId] = useState("");
  const [activeView, setActiveView] = useState<ViewKey>("tracker");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [online, setOnline] = useState(false);
  const [confirmDeleteFam, setConfirmDeleteFam] = useState(false);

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
  const [smsKillFlash, setSmsKillFlash] = useState(false);
  const [cmdStatus, setCmdStatus] = useState("");
  const [cfgEmail, setCfgEmail] = useState("");
  const [cfgPhone, setCfgPhone] = useState("");
  const [cfgScript, setCfgScript] = useState("");
  const [cfgPin, setCfgPin] = useState("");
  const [cfgShowPinEdit, setCfgShowPinEdit] = useState(false);
  const [showAdvRelay, setShowAdvRelay] = useState(false);
  const [showFamAdvRelay, setShowFamAdvRelay] = useState(false);
  const [famEmail, setFamEmail] = useState("");
  const [famPhone, setFamPhone] = useState("");
  const [famScript, setFamScript] = useState("");
  const [famPin, setFamPin] = useState("");
  const [famShowPinEdit, setFamShowPinEdit] = useState(false);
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
  }, []);

  const fetchAll = useCallback(async () => {
    if (!sessionRole) return;
    try {
      const base = rtdbUrl.replace(/\/+$/, "");
      if (sessionRole === "device" && lockedDeviceId) {
        const res = await fetch(`${base}/antitheft_devices/${encodeURIComponent(lockedDeviceId)}.json`, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (!data) {
            signOut();
            setAccessError("Device node was deleted from database — signed out.");
            return;
          }
          setDevices({ [lockedDeviceId]: data });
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
          if (!fData || fData.migrated_to) {
            if (fData?.migrated_to) {
              const nextCode = String(fData.migrated_to).trim().toUpperCase();
              localStorage.setItem("at_nx_fam", nextCode);
              setFamilyId(nextCode);
              return;
            }
            // Family node was deleted from Firebase — sign out cleanly!
            signOut();
            setAccessError("Family was deleted from database — signed out.");
            return;
          }
          const allDevs = (await dRes.json()) || {};
          setFamilyData(fData || null);
          const membersObj = fData?.members || {};
          const scoped: Record<string, any> = {};
          Object.entries<any>(membersObj).forEach(([id, meta]) => {
            const dev = allDevs[id];
            if (!dev) return;
            const st = dev?.status || {};
            const joinedAt = Number(meta?.joined_at || 0);
            const lastSeen = Number(st.last_seen || 0);
            // Ghost guard: if phone explicitly switched back to personal & cleared family_id after joining, exclude it
            const explicitlyLeft =
              st.app_mode === "personal" &&
              (!st.family_id || String(st.family_id).toUpperCase() !== familyId.toUpperCase()) &&
              lastSeen >= joinedAt;
            if (!explicitlyLeft) {
              scoped[id] = dev;
            }
          });
          setDevices(scoped);
          setOnline(true);
          const validIds = Object.keys(scoped);
          setActiveDeviceId((prev) => (prev && scoped[prev] ? prev : validIds[0] || ""));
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
    const timer = setInterval(fetchAll, 3000);
    return () => clearInterval(timer);
  }, [sessionRole, fetchAll]);

  const activeDev = activeDeviceId ? devices[activeDeviceId] : null;

  // Sync device config inputs when active device changes
  useEffect(() => {
    if (!activeDev) return;
    const c = activeDev.config || {};
    setCfgEmail(c.owner_email || "");
    setCfgPhone(c.trusted_phone || "");
    setCfgScript(c.apps_script_url || "");
    setCfgPin("");
    setCfgShowPinEdit(false);
    const r = activeDev.emergency_redirect || {};
    if (r.target_phone) setTargetPhone(r.target_phone);
    if (r.relay_phone) setRelayPhone(r.relay_phone);
    if (r.interval_sec) setSmsInterval(Number(r.interval_sec));
  }, [activeDeviceId]);

  // Sync family defaults inputs when family changes
  useEffect(() => {
    const d = familyData?.defaults || {};
    if (d.owner_email && !famEmail) setFamEmail(d.owner_email);
    if (d.trusted_phone && !famPhone) setFamPhone(d.trusted_phone);
    if (d.apps_script_url && !famScript) setFamScript(d.apps_script_url);
  }, [familyData?.join_code]);

  async function unlockWithKey(overrideKey?: string, preferredTab?: GateTab) {
    const raw = (overrideKey ?? accessInput).trim();
    const modeTab = preferredTab ?? gateTab;
    if (!raw) {
      setAccessError(
        modeTab === "family"
          ? "Enter your Family Admin Key (e.g. ABCD-EFGH)."
          : "Enter your Device Pairing Key or Emergency Web PIN."
      );
      return;
    }
    setAccessError("Verifying...");
    try {
      const hash = await sha256Hex(raw);
      const base = rtdbUrl.replace(/\/+$/, "");

      // 1. Super Admin (works on either tab)
      try {
        const aRes = await fetch(`${base}/antitheft_admin/key_hash.json`, { cache: "no-store" });
        if (aRes.ok) {
          const aHash = await aRes.json();
          if (typeof aHash === "string" && aHash.trim().toLowerCase() === hash) {
            localStorage.setItem("at_nx_role", "admin");
            setSessionRole("admin");
            setAccessInput("");
            setAccessError("");
            setActiveView("family");
            return;
          }
        }
      } catch {}

      // 2. Family Admin Key (prioritized on Family Login tab, supported on both)
      if (modeTab === "family" || !overrideKey) {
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
        if (modeTab === "family") {
          setAccessError("Family Admin Key not found. Switch to Manual Login for a single device key.");
          return;
        }
      }

      // 3. Single Device Pairing Key or Emergency Web PIN (isolated to ONLY that device)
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
      setAccessError("Invalid key or PIN. Check StealthApp → Log tab.");
    } catch (e: any) {
      setAccessError(`Connection error: ${e.message}`);
    }
  }

  async function createFamily() {
    const name = newFamName.trim() || "My Family";
    let code = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateJoinCode();
      const checkRes = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(candidate)}.json`, { cache: "no-store" });
      if (checkRes.ok && (await checkRes.json()) === null) {
        code = candidate;
        break;
      }
    }
    if (!code) {
      setAccessError("Could not allocate a unique Join Code. Please try again.");
      return;
    }
    const adminKey = generateAdminKey();
    const adminKeyHash = await sha256Hex(adminKey);
    const rec = newFamRecovery.trim();
    const recoveryHash = rec ? await sha256Hex(rec) : "";
    const payload: Record<string, any> = {
      name,
      join_code: code,
      admin_key_hash: adminKeyHash,
      created_at: Date.now(),
      defaults: { owner_email: "", trusted_phone: "", apps_script_url: "", sms_pin: "" },
      members: {},
    };
    if (recoveryHash) payload.recovery_hash = recoveryHash;
    const res = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(code)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      setCreatedCreds({ code, adminKey, name });
      localStorage.setItem("at_nx_role", "family");
      localStorage.setItem("at_nx_fam", code);
      setFamilyId(code);
      setFamilyData(payload);
      setShowCreateFam(false);
      setNewFamRecovery("");
    } else {
      setAccessError(`Could not create family (HTTP ${res.status}).`);
    }
  }

  // Migrate family to a brand-new Join Code without disconnecting existing phones!
  async function rotateJoinCodeForFamily(oldCode: string, famObj: any): Promise<string | null> {
    let newCode = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const candidate = generateJoinCode();
      if (candidate === oldCode) continue;
      const checkRes = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(candidate)}.json`, { cache: "no-store" });
      if (checkRes.ok && (await checkRes.json()) === null) {
        newCode = candidate;
        break;
      }
    }
    if (!newCode) return null;
    const nextPayload = { ...famObj, join_code: newCode, migrated_to: null, rotated_at: Date.now() };
    const putRes = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(newCode)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nextPayload),
    });
    if (!putRes.ok) return null;
    // Leave redirect stub on old code so connected member phones auto-upgrade without logging out,
    // while new devices cannot join with the expired old code!
    const stubRes = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(oldCode)}.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ migrated_to: newCode, rotated_at: Date.now() }),
    });
    if (!stubRes.ok) {
      // Best effort: still point admin to newCode, caller can retry cleanup if needed
      console.warn(`Could not write migration stub on old code (HTTP ${stubRes.status})`);
    }
    localStorage.setItem("at_nx_fam", newCode);
    setFamilyId(newCode);
    setFamilyData(nextPayload);
    return newCode;
  }

  async function resetForgottenFamilyKeys() {
    const ident = resetFamIdent.trim();
    const proof = resetProof.trim();
    if (!ident || !proof) {
      setAccessError("Enter Family Name/Code AND your Recovery Phrase/Email or a connected phone's Pairing Key.");
      return;
    }
    setAccessError("Verifying ownership...");
    try {
      const base = rtdbUrl.replace(/\/+$/, "");
      const [fRes, dRes] = await Promise.all([
        fetch(`${base}/antitheft_families.json`, { cache: "no-store" }),
        fetch(`${base}/antitheft_devices.json`, { cache: "no-store" }),
      ]);
      if (!fRes.ok) {
        setAccessError(`Firebase error (HTTP ${fRes.status}).`);
        return;
      }
      const fams = (await fRes.json()) || {};
      const allDevs = (dRes.ok ? await dRes.json() : {}) || {};
      const identUpper = ident.toUpperCase();

      // Match by Join Code OR Family Name (skip migrated stubs)
      const candidates = Object.entries<any>(fams).filter(([fId, fam]) => {
        if (!fam || fam.migrated_to) return false;
        return fId.toUpperCase() === identUpper || String(fam.name || "").trim().toUpperCase() === identUpper;
      });
      if (candidates.length === 0) {
        setAccessError("No active family matched that Name or Join Code.");
        return;
      }

      const proofHash = await sha256Hex(proof);
      const proofLower = proof.toLowerCase();
      let matchedEntry: [string, any] | null = null;

      for (const [fId, fam] of candidates) {
        const recMatch = typeof fam?.recovery_hash === "string" && fam.recovery_hash.toLowerCase() === proofHash;
        const emailMatch =
          fam?.defaults?.owner_email && String(fam.defaults.owner_email).trim().toLowerCase() === proofLower;
        let deviceKeyMatch = false;
        Object.keys(fam?.members || {}).forEach((devId) => {
          const st = allDevs[devId]?.status || {};
          if (
            (typeof st.pairing_key_hash === "string" && st.pairing_key_hash.toLowerCase() === proofHash) ||
            (typeof st.web_pin_hash === "string" && st.web_pin_hash.toLowerCase() === proofHash)
          ) {
            deviceKeyMatch = true;
          }
        });
        if (recMatch || emailMatch || deviceKeyMatch) {
          matchedEntry = [fId, fam];
          break;
        }
      }

      if (!matchedEntry) {
        setAccessError("Verification failed. Enter the matching Recovery Email/Phrase or a connected phone's Pairing Key / Web PIN.");
        return;
      }

      const [targetCode, targetFam] = matchedEntry;
      const rawNewKey = resetNewAdminKey.trim();
      if (rawNewKey && rawNewKey.replace(/[-\s]/g, "").length < 8) {
        setAccessError("New Admin Key must be at least 8 characters.");
        return;
      }
      const nextAdminKey = rawNewKey ? rawNewKey.toUpperCase() : generateAdminKey();
      const nextAdminHash = await sha256Hex(nextAdminKey);

      const putKeyRes = await fetch(`${base}/antitheft_families/${encodeURIComponent(targetCode)}/admin_key_hash.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextAdminHash),
      });
      if (!putKeyRes.ok) {
        setAccessError(`Failed to update Admin Key (HTTP ${putKeyRes.status}).`);
        return;
      }
      const updatedFam = { ...targetFam, admin_key_hash: nextAdminHash };
      let finalCode = targetCode;
      let oldCode: string | undefined;
      if (resetAlsoJoinCode) {
        const rotated = await rotateJoinCodeForFamily(targetCode, updatedFam);
        if (rotated) {
          oldCode = targetCode;
          finalCode = rotated;
        }
      } else {
        localStorage.setItem("at_nx_fam", targetCode);
        setFamilyId(targetCode);
        setFamilyData(updatedFam);
      }
      localStorage.setItem("at_nx_role", "family");
      setResetResult({ code: finalCode, adminKey: nextAdminKey, oldCode });
      setAccessError("");
      setResetProof("");
      setResetNewAdminKey("");
    } catch (e: any) {
      setAccessError(`Reset error: ${e.message}`);
    }
  }

  async function rotateAdminKeyInConsole() {
    if (!familyId || sessionRole !== "family") return;
    const raw = customAdminKey.trim();
    if (raw && raw.replace(/[-\s]/g, "").length < 8) {
      setKeyActionMsg("Admin Key must be at least 8 characters.");
      return;
    }
    const nextKey = raw ? raw.toUpperCase() : generateAdminKey();
    const nextHash = await sha256Hex(nextKey);
    const res = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/admin_key_hash.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(nextHash),
    });
    if (res.ok) {
      setRotatedKeyDisplay(nextKey);
      setCustomAdminKey("");
      setKeyActionMsg("Admin Key updated! Save this new key safely right now.");
      fetchAll();
    } else {
      setKeyActionMsg(`Failed HTTP ${res.status}`);
    }
  }

  async function handleConsoleRotateJoinCode() {
    if (!familyId || !familyData || sessionRole !== "family") return;
    const rotated = await rotateJoinCodeForFamily(familyId, familyData);
    if (rotated) {
      setKeyActionMsg(`Join Code rotated to ${rotated}! Connected phones auto-upgrade seamlessly.`);
    } else {
      setKeyActionMsg("Could not rotate Join Code.");
    }
  }

  async function saveRecoveryPhrase() {
    if (!familyId || sessionRole !== "family") return;
    const val = recoveryInput.trim();
    if (val.length < 4) {
      setKeyActionMsg("Recovery Email or Phrase must be at least 4 characters.");
      return;
    }
    const hash = await sha256Hex(val);
    const res = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/recovery_hash.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(hash),
    });
    if (res.ok) {
      setRecoveryInput("");
      setKeyActionMsg("Recovery phrase/email saved (SHA-256 hashed)!");
      fetchAll();
    }
  }

  async function deleteCurrentFamily() {
    if (!familyId || sessionRole !== "family") return;
    const memberIds = Object.keys(familyData?.members || {});
    // Detach every member cleanly before removing the family record
    await Promise.all(
      memberIds.map((id) =>
        fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/status.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ app_mode: "personal", family_id: "", member_label: "" }),
        }).catch(() => null)
      )
    );
    const delRes = await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}.json`, {
      method: "DELETE",
    });
    if (!delRes.ok) {
      setFamFeedback(`Could not delete family (HTTP ${delRes.status}).`);
      return;
    }
    signOut();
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
    setConfirmDeleteFam(false);
    setAccessError("");
    setShowResetKey(false);
    setResetResult(null);
    setRotatedKeyDisplay("");
    setKeyActionMsg("");
    setFamEmail("");
    setFamPhone("");
    setFamScript("");
    setFamPin("");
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

  // Family overview KPI stats
  const familyStats = useMemo(() => {
    const entries = Object.entries<any>(devices);
    let liveCount = 0;
    let warnCount = 0;
    entries.forEach(([, d]) => {
      const st = d?.status || {};
      const seen = Number(st.last_seen || 0);
      if (seen > 0 && Date.now() - seen < 5 * 60000) liveCount++;
      if (st.notif_ok === false || st.sms_ok === false || st.loc_ok === false || st.gps_on === false) warnCount++;
    });
    return { total: entries.length, liveCount, warnCount };
  }, [devices]);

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
    setFamFeedback(res.ok ? `Command "${action}" sent to ${devices[id]?.status?.member_label || id}.` : `Failed (HTTP ${res.status})`);
    if (res.ok) fetchAll();
  }

  async function emergencyStopAllSms(targetId?: string) {
    const id = targetId || activeDeviceId;
    if (!id) return;
    const now = Date.now();
    await Promise.all([
      fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/emergency_redirect.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: false,
          target_phone: "",
          relay_phone: "",
          target_email: "",
          interval_sec: 60,
          updated_at: now,
        }),
      }),
      fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/commands/stop_sms_${now}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "STOP_SMS", status: "pending", requested_at: now, source: "emergency_kill_btn" }),
      }),
    ]);
    setSmsStatus("EMERGENCY STOP SENT — all SMS tracking terminated!");
    setSmsKillFlash(true);
    setTimeout(() => setSmsKillFlash(false), 3500);
    setFamFeedback(`EMERGENCY STOP SMS sent to ${devices[id]?.status?.member_label || id}.`);
    fetchAll();
  }

  async function toggleSmsRedirect(enabled: boolean) {
    if (!activeDeviceId) return;
    if (!enabled) {
      await emergencyStopAllSms(activeDeviceId);
      return;
    }
    if (!targetPhone.trim() && !relayPhone.trim()) {
      setSmsStatus("Enter a Target Phone or Trusted Relay Phone.");
      return;
    }
    const payload = {
      enabled: true,
      target_phone: targetPhone.trim(),
      relay_phone: relayPhone.trim(),
      target_email: "",
      interval_sec: smsInterval,
      updated_at: Date.now(),
    };
    const res = await fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/emergency_redirect.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSmsStatus(res.ok ? "Live SMS Tracking started (runs until you press Stop)." : `Error HTTP ${res.status}`);
    if (res.ok) fetchAll();
  }

  async function saveDeviceConfig(extraPatch?: Record<string, any>) {
    if (!activeDeviceId) return;
    const payload: Record<string, any> = { updated_at: Date.now(), ...(extraPatch || {}) };
    if (!extraPatch) {
      if (cfgEmail.trim()) payload.owner_email = cfgEmail.trim();
      if (cfgPhone.trim()) payload.trusted_phone = cfgPhone.trim();
      if (cfgScript.trim()) {
        if (!isValidAppsScriptUrl(cfgScript.trim())) {
          setCfgFeedback("Relay URL must start with https://script.google.com/macros/s/");
          return;
        }
        payload.apps_script_url = cfgScript.trim();
      }
      if (cfgPin.trim()) {
        if (!/^\d{4,8}$/.test(cfgPin.trim())) {
          setCfgFeedback("SMS PIN must be 4 to 8 digits.");
          return;
        }
        payload.sms_pin = cfgPin.trim();
      }
    }
    const res = await fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(activeDeviceId)}/config.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!extraPatch) {
      setCfgFeedback(res.ok ? "Saved & synced to phone!" : `Failed HTTP ${res.status}`);
      if (res.ok && cfgPin.trim()) {
        setCfgPin("");
        setCfgShowPinEdit(false);
      }
    }
    if (res.ok) fetchAll();
  }

  async function saveFamilyDefaults() {
    if (!familyId) return;
    const defaults: Record<string, any> = { updated_at: Date.now() };
    if (famEmail.trim()) defaults.owner_email = famEmail.trim();
    if (famPhone.trim()) defaults.trusted_phone = famPhone.trim();
    if (famScript.trim()) {
      if (!isValidAppsScriptUrl(famScript.trim())) {
        setFamFeedback("Relay URL must start with https://script.google.com/macros/s/");
        return;
      }
      defaults.apps_script_url = famScript.trim();
    }
    if (famPin.trim()) {
      if (!/^\d{4,8}$/.test(famPin.trim())) {
        setFamFeedback("Shared SMS PIN must be 4 to 8 digits.");
        return;
      }
      defaults.sms_pin = famPin.trim();
    }
    await fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/defaults.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(defaults),
    });
    const memberIds = Object.keys(devices);
    await Promise.all(
      memberIds.map((id) =>
        fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(id)}/config.json`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(defaults),
        })
      )
    );
    setFamFeedback(`Synced alert defaults to ${memberIds.length} connected phone(s)!`);
    if (famPin.trim()) {
      setFamPin("");
      setFamShowPinEdit(false);
    }
    fetchAll();
  }

  async function removeFamilyMember(memberId: string) {
    if (!familyId) return;
    await Promise.all([
      fetch(`${rtdbUrl}/antitheft_families/${encodeURIComponent(familyId)}/members/${encodeURIComponent(memberId)}.json`, {
        method: "DELETE",
      }),
      fetch(`${rtdbUrl}/antitheft_devices/${encodeURIComponent(memberId)}/status.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_mode: "personal", family_id: "", member_label: "" }),
      }),
    ]);
    setFamFeedback("Device disconnected from family cleanly.");
    fetchAll();
  }

  function exportCsv() {
    if (!directPointsAsc.length) return;
    const rows = ["timestamp,iso,lat,lng,accuracy_m,battery_pct,network,trigger"];
    directPointsAsc.forEach((p) =>
      rows.push(
        [
          p.timestamp,
          new Date(p.timestamp).toISOString(),
          p.lat,
          p.lng,
          p.accuracy,
          p.battery,
          p.network,
          p.trigger,
        ]
          .map(escapeCsvCell)
          .join(",")
      )
    );
    const url = URL.createObjectURL(new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(activeDeviceId || "device").replace(/[^A-Za-z0-9_-]/g, "_")}_gps.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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

  // =========================================================================
  // DUAL-MODE ACCESS GATE (Family Login vs Manual Login + Key Recovery)
  // =========================================================================
  if (!sessionRole || createdCreds || resetResult) {
    return (
      <div className="access-gate">
        <div className="access-card access-card-wide">
          <div className="access-logo"><Shield size={26} /></div>
          <h2>
            {createdCreds
              ? `${createdCreds.name} Created!`
              : resetResult
                ? "Keys Reset Successfully!"
                : showResetKey
                  ? "Reset Admin / Family Key"
                  : "Stealth Anti-Theft Console"}
          </h2>

          {resetResult ? (
            <div style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 12 }}>
              <p style={{ color: "#cbd5e1", fontSize: 13, margin: 0 }}>
                Save your NEW credentials safely right now{resetResult.oldCode ? ` (old code ${resetResult.oldCode} retired)` : ""}:
              </p>
              <div className="cred-box emerald">
                <div className="metric-label">FAMILY JOIN CODE</div>
                <div className="cred-row">
                  <span className="mono cred-code emerald-text">{resetResult.code}</span>
                  <button
                    className="btn-surface small"
                    onClick={() => { navigator.clipboard?.writeText(resetResult.code); setCredsCopied("Join Code copied!"); }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
              <div className="cred-box">
                <div className="metric-label">NEW FAMILY ADMIN KEY</div>
                <div className="cred-row">
                  <span className="mono cred-code">{resetResult.adminKey}</span>
                  <button
                    className="btn-surface small"
                    onClick={() => { navigator.clipboard?.writeText(resetResult.adminKey); setCredsCopied("Admin Key copied!"); }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
              {credsCopied && <div className="save-feedback" style={{ textAlign: "center" }}>{credsCopied}</div>}
              <button
                className="btn-emerald access-btn"
                onClick={() => {
                  setResetResult(null);
                  setShowResetKey(false);
                  setSessionRole("family");
                  setActiveView("family");
                }}
              >
                Open Family Admin Dashboard
              </button>
            </div>
          ) : createdCreds ? (
            <div style={{ textAlign: "left", display: "flex", flexDirection: "column", gap: 12 }}>
              <p style={{ color: "#cbd5e1", fontSize: 13, margin: 0 }}>
                Save BOTH codes safely right now. Only keep the Admin Key private!
              </p>
              <div className="cred-box emerald">
                <div className="metric-label">1. FAMILY JOIN CODE (for children / sister phones)</div>
                <div className="cred-row">
                  <span className="mono cred-code emerald-text">{createdCreds.code}</span>
                  <button
                    className="btn-surface small"
                    onClick={() => { navigator.clipboard?.writeText(createdCreds.code); setCredsCopied("Join Code copied!"); }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
              <div className="cred-box">
                <div className="metric-label">2. FAMILY ADMIN KEY (ONLY for your dashboard login)</div>
                <div className="cred-row">
                  <span className="mono cred-code">{createdCreds.adminKey}</span>
                  <button
                    className="btn-surface small"
                    onClick={() => { navigator.clipboard?.writeText(createdCreds.adminKey); setCredsCopied("Admin Key copied!"); }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </div>
              {credsCopied && <div className="save-feedback" style={{ textAlign: "center" }}>{credsCopied}</div>}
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
          ) : showResetKey ? (
            <>
              <p>To reset your forgotten <strong>Admin Key</strong>, enter 2 simple things:</p>
              <label className="field-label" style={{ textAlign: "left", margin: "4px 0 0" }}>1. Family Name OR Join Code</label>
              <input
                type="text"
                className="text-input"
                placeholder="e.g. admin  or  FAM-AXMG"
                value={resetFamIdent}
                onChange={(e) => setResetFamIdent(e.target.value)}
              />
              <label className="field-label" style={{ textAlign: "left", margin: "4px 0 0" }}>2. Recovery Email/Word  OR  Phone Pairing Key / Web PIN</label>
              <input
                type="password"
                className="text-input mono"
                placeholder="If no email was set, enter Pairing Key from phone Log tab"
                value={resetProof}
                onChange={(e) => setResetProof(e.target.value)}
              />
              <label className="field-label" style={{ textAlign: "left", margin: "4px 0 0" }}>3. New Admin Key (optional)</label>
              <input
                type="text"
                className="text-input mono"
                placeholder="Leave blank to auto-generate one"
                value={resetNewAdminKey}
                onChange={(e) => setResetNewAdminKey(e.target.value)}
              />
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "#cbd5e1", textAlign: "left", cursor: "pointer" }}>
                <input type="checkbox" checked={resetAlsoJoinCode} onChange={(e) => setResetAlsoJoinCode(e.target.checked)} />
                Also rotate Family Join Code (old code expires, connected phones stay linked)
              </label>
              <button className="btn-emerald access-btn" onClick={resetForgottenFamilyKeys}>
                Verify &amp; Reset Key
              </button>
              <button className="btn-surface access-btn" onClick={() => { setShowResetKey(false); setAccessError(""); }}>
                Back to Sign In
              </button>
              <div className="access-error">{accessError}</div>
            </>
          ) : showCreateFam ? (
            <>
              <p>Create one private Family Admin Console. Every member phone keeps its own isolated data node.</p>
              <input
                type="text"
                className="text-input"
                placeholder="Family Name (e.g. Shah Family)"
                value={newFamName}
                onChange={(e) => setNewFamName(e.target.value)}
              />
              <input
                type="text"
                className="text-input"
                placeholder="Recovery Email or Secret Phrase (for Admin Key reset)"
                value={newFamRecovery}
                onChange={(e) => setNewFamRecovery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && createFamily()}
              />
              <button className="btn-emerald access-btn" onClick={createFamily}>
                <Plus size={16} /> Create Family &amp; Generate Codes
              </button>
              <button className="btn-surface access-btn" onClick={() => setShowCreateFam(false)}>
                Back to Sign In
              </button>
              <div className="access-error">{accessError}</div>
            </>
          ) : (
            <>
              <div className="gate-tabs">
                <button
                  className={`gate-tab ${gateTab === "family" ? "active" : ""}`}
                  onClick={() => { setGateTab("family"); setAccessError(""); }}
                >
                  <Users size={15} /> Family Login
                </button>
                <button
                  className={`gate-tab ${gateTab === "manual" ? "active" : ""}`}
                  onClick={() => { setGateTab("manual"); setAccessError(""); }}
                >
                  <KeyRound size={15} /> Manual Login
                </button>
              </div>

              {gateTab === "family" ? (
                <>
                  <p>Sign in with your <strong>Family Admin Key</strong> to monitor every connected family phone in one place.</p>
                  <input
                    type="password"
                    className="text-input mono"
                    placeholder="Admin Key (e.g. ABCD-EFGH)"
                    value={accessInput}
                    onChange={(e) => setAccessInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && unlockWithKey(undefined, "family")}
                  />
                  <button className="btn-emerald access-btn" onClick={() => unlockWithKey(undefined, "family")}>
                    Open Family Console
                  </button>
                  <button className="btn-surface access-btn" onClick={() => { setShowCreateFam(true); setAccessError(""); }}>
                    <Plus size={16} /> Create New Family (Admin)
                  </button>
                  <button
                    className="adv-toggle-btn"
                    style={{ margin: "2px auto 0", border: "none", color: "#34d399" }}
                    onClick={() => { setShowResetKey(true); setAccessError(""); }}
                  >
                    Forgot Admin Key? Reset by Family Name
                  </button>
                </>
              ) : (
                <>
                  <p>Sign in with one phone&apos;s <strong>Secret Pairing Key</strong> or <strong>Emergency Web PIN</strong>. Strictly isolated to that device.</p>
                  <input
                    type="password"
                    className="text-input mono"
                    placeholder="Pairing Key or Web PIN (e.g. K7P9-M2X4)"
                    value={accessInput}
                    onChange={(e) => setAccessInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && unlockWithKey(undefined, "manual")}
                  />
                  <button className="btn-emerald access-btn" onClick={() => unlockWithKey(undefined, "manual")}>
                    Unlock Single Device
                  </button>
                </>
              )}
              <div className="access-error">{accessError}</div>
              <div className="access-hint">Zero-cost isolated RTDB architecture • Every device stays private</div>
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
  const hasDeviceSmsPin = Boolean(activeDev?.config?.sms_pin);
  const hasFamilySmsPin = Boolean(familyData?.defaults?.sms_pin);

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
            <span className="brand-sub">{sessionRole === "family" ? familyData?.name || "Family Admin" : sessionRole === "admin" ? "Super Admin" : "Single Device"}</span>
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
              <div className="device-select-wrap">
                <Smartphone size={14} />
                <select value={activeDeviceId} onChange={(e) => setActiveDeviceId(e.target.value)}>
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
              </div>
            )}
            <button className="icon-btn" onClick={fetchAll} title="Refresh"><RefreshCw size={16} /></button>
          </div>
        </header>

        <div className="content-pane">
          {/* =============================================================== */}
          {/* FAMILY ADMIN CONSOLE (Modern Multi-Device View)                 */}
          {/* =============================================================== */}
          {activeView === "family" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
              {/* KPI Strip */}
              <div className="metrics-grid">
                <div className="metric-card">
                  <div className="metric-icon emerald"><Users size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">CONNECTED PHONES</span>
                    <span className="metric-value">{familyStats.total}</span>
                    <span className="metric-sub">Isolated RTDB nodes</span>
                  </div>
                </div>
                <div className="metric-card">
                  <div className="metric-icon blue"><Wifi size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">ONLINE NOW</span>
                    <span className="metric-value emerald-text">{familyStats.liveCount} Live</span>
                    <span className="metric-sub">Active in last 5 min</span>
                  </div>
                </div>
                <div className="metric-card">
                  <div className="metric-icon amber"><AlertTriangle size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">HEALTH ALERTS</span>
                    <span className="metric-value">{familyStats.warnCount}</span>
                    <span className="metric-sub">{familyStats.warnCount ? "Needs permission check" : "All devices healthy"}</span>
                  </div>
                </div>
                {sessionRole === "family" && (
                  <div className="metric-card">
                    <div className="metric-icon purple"><KeyRound size={19} /></div>
                    <div className="metric-body">
                      <span className="metric-label">FAMILY JOIN CODE</span>
                      <div className="metric-value-row">
                        <span className="metric-value mono emerald-text">{familyId}</span>
                        <button
                          className="mini-copy-btn"
                          title="Copy Join Code"
                          onClick={() => { navigator.clipboard?.writeText(familyId); setFamFeedback(`Copied ${familyId}!`); }}
                        >
                          <Copy size={14} />
                        </button>
                      </div>
                      <span className="metric-sub">{familyData?.name || "Family Admin"}</span>
                    </div>
                  </div>
                )}
              </div>

              {famFeedback && (
                <div className="fam-toast">
                  <span>{famFeedback}</span>
                  <button onClick={() => setFamFeedback("")}>×</button>
                </div>
              )}

              {/* Connected Family Devices Grid with Live Current Locations */}
              <div className="section-card">
                <div className="section-head">
                  <div>
                    <h3>{sessionRole === "family" ? `${familyData?.name || "Family"} — Connected Devices` : "All Connected Devices"}</h3>
                    <p>Every phone stores its location, history, alerts &amp; commands inside its own private database node.</p>
                  </div>
                  {sessionRole === "family" && !confirmDeleteFam && (
                    <button className="btn-surface small" style={{ color: "#fb7185" }} onClick={() => setConfirmDeleteFam(true)}>
                      <Trash2 size={13} /> Delete Family
                    </button>
                  )}
                </div>

                {confirmDeleteFam && (
                  <div className="confirm-bar">
                    <span>Delete <strong>{familyData?.name || familyId}</strong> and disconnect all {familyStats.total} device(s)? Their individual device data stays untouched.</span>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="btn-danger" onClick={deleteCurrentFamily}>Confirm Delete</button>
                      <button className="btn-surface small" onClick={() => setConfirmDeleteFam(false)}>Cancel</button>
                    </div>
                  </div>
                )}

                {Object.keys(devices).length === 0 ? (
                  <div className="empty-box">
                    No family phones joined yet. Open <strong>StealthApp</strong> on a member&apos;s phone → tap <strong>Join Family</strong> → enter code <strong className="mono" style={{ color: "#34d399" }}>{familyId}</strong>.
                  </div>
                ) : (
                  <div className="fam-member-grid">
                    {Object.entries<any>(devices).map(([id, d]) => {
                      const st = d?.status || {};
                      const loc = normalizePoint(d?.location);
                      const seen = Number(st.last_seen || 0);
                      const live = seen > 0 && Date.now() - seen < 5 * 60000;
                      const warns: string[] = [];
                      if (st.notif_ok === false) warns.push("Notif OFF");
                      if (st.sms_ok === false) warns.push("SMS OFF");
                      if (st.loc_ok === false) warns.push("Loc OFF");
                      if (st.gps_on === false) warns.push("GPS OFF");
                      const selected = activeDeviceId === id;
                      return (
                        <div key={id} className={`fam-member-card ${selected ? "selected" : ""}`}>
                          <div className="fam-card-top">
                            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                              <div className={`fam-avatar ${live ? "live" : ""}`}><Smartphone size={18} /></div>
                              <div style={{ minWidth: 0 }}>
                                <div className="fam-name truncate">{st.member_label || st.model || id}</div>
                                <div className="fam-meta mono truncate">{st.model || "Android"} • {id}</div>
                              </div>
                            </div>
                            <span className={live ? "live-tag" : "warn-tag"} style={{ marginRight: 0 }}>
                              {live ? "LIVE" : formatTimeAgo(seen)}
                            </span>
                          </div>

                          {/* Current Live Location Preview right inside Family Card */}
                          <div className="fam-loc-box">
                            <MapPin size={15} style={{ color: loc ? "#34d399" : "#64748b", flexShrink: 0 }} />
                            <div style={{ minWidth: 0, flex: 1 }}>
                              {loc ? (
                                <>
                                  <div className="mono" style={{ fontSize: 12, color: "#e9edef", fontWeight: 600 }}>
                                    {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
                                  </div>
                                  <div style={{ fontSize: 11, color: "#8696a0" }}>
                                    ±{Math.round(loc.accuracy)}m • {formatTimeAgo(loc.timestamp)} • {loc.provider}
                                  </div>
                                </>
                              ) : (
                                <div style={{ fontSize: 12, color: "#8696a0" }}>Waiting for first GPS fix…</div>
                              )}
                            </div>
                            {loc && (
                              <a
                                className="table-btn gmaps"
                                style={{ marginLeft: 0 }}
                                href={`https://www.google.com/maps?q=${loc.lat},${loc.lng}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Navigation size={11} /> Maps
                              </a>
                            )}
                          </div>

                          {/* Status chips */}
                          <div className="fam-chips">
                            <span className="fam-chip"><Battery size={11} /> {st.battery_pct >= 0 ? `${st.battery_pct}%` : "--"}</span>
                            <span className="fam-chip"><Wifi size={11} /> {st.network || "Unknown"}</span>
                            <span className={`fam-chip ${st.armed ? "ok" : ""}`}>{st.armed ? "Armed" : "Standby"}</span>
                            {(st.sms_tracking_active === true || d?.emergency_redirect?.enabled === true) && (
                              <span className="fam-chip err">⚠ SMS LIVE</span>
                            )}
                            {warns.map((w) => (
                              <span key={w} className="fam-chip err">⚠ {w}</span>
                            ))}
                          </div>

                          <div className="fam-card-actions">
                            <button className="btn-emerald small-btn" onClick={() => { setActiveDeviceId(id); setActiveView("tracker"); }}>
                              <MapPin size={12} /> Map
                            </button>
                            <button className="table-btn" style={{ marginLeft: 0 }} onClick={() => setActiveDeviceId(id)}>
                              {selected ? "Selected" : "Manage"}
                            </button>
                            <button className="table-btn" style={{ marginLeft: 0 }} onClick={() => sendCommand("LOCATE", id)}>Locate</button>
                            <button className="table-btn" style={{ marginLeft: 0 }} onClick={() => sendCommand("LOCK", id)}>Lock</button>
                            <button
                              className="table-btn"
                              style={{ marginLeft: 0, color: st.siren_active ? "#fb7185" : undefined }}
                              onClick={() => sendCommand("SIREN", id)}
                            >
                              {st.siren_active ? "Siren ON" : "Siren"}
                            </button>
                            <button
                              className={st.siren_active ? "btn-danger small-btn" : "table-btn"}
                              style={{ marginLeft: 0 }}
                              onClick={() => sendCommand("STOP", id)}
                            >
                              Stop
                            </button>
                            {(st.sms_tracking_active === true || d?.emergency_redirect?.enabled === true) && (
                              <button
                                className="btn-danger small-btn"
                                style={{ marginLeft: 0 }}
                                onClick={() => emergencyStopAllSms(id)}
                              >
                                Stop SMS
                              </button>
                            )}
                            {sessionRole === "family" && (
                              <button className="table-btn" style={{ marginLeft: "auto", color: "#fb7185" }} onClick={() => removeFamilyMember(id)}>
                                Remove
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Per-Device Remote Guard Switches + Shared Alert Defaults side by side */}
              <div className="fam-bottom-grid">
                {activeDev && (
                  <div className="section-card">
                    <div className="section-head">
                      <div>
                        <h3>Guards — {activeDev?.status?.member_label || activeDeviceId}</h3>
                        <p>Controls ONLY this selected phone ({activeDeviceId}).</p>
                      </div>
                    </div>
                    <div className="guard-grid">
                      {GUARD_FIELDS.map((g) => {
                        const val = g.key === "armed"
                          ? Boolean(activeDev?.config?.armed ?? activeDev?.status?.armed)
                          : Boolean(activeDev?.config?.[g.key] ?? true);
                        return (
                          <button
                            key={g.key}
                            className={`guard-pill ${val ? "on" : ""}`}
                            onClick={() => saveDeviceConfig({ [g.key]: !val })}
                          >
                            <div style={{ textAlign: "left" }}>
                              <strong>{g.label}</strong>
                              <span>{g.desc}</span>
                            </div>
                            <span className="guard-state">{val ? "ON" : "OFF"}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {sessionRole === "family" && (
                  <div className="section-card">
                    <div className="section-head">
                      <div>
                        <h3>Shared Family Alert Defaults</h3>
                        <p>Push Admin contact info &amp; SMS PIN to every connected member phone.</p>
                      </div>
                      <button className="adv-toggle-btn" onClick={() => setShowFamAdvRelay((v) => !v)}>
                        Advanced {showFamAdvRelay ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    </div>
                    <div className="form-stack">
                      <div>
                        <label className="field-label">Owner Alert Email</label>
                        <input className="text-input" placeholder="you@gmail.com" value={famEmail} onChange={(e) => setFamEmail(e.target.value)} />
                      </div>
                      <div>
                        <label className="field-label">Emergency Phone Number</label>
                        <input className="text-input mono" placeholder="03001234567" value={famPhone} onChange={(e) => setFamPhone(e.target.value)} />
                      </div>
                      <div>
                        <label className="field-label">Shared SMS Command PIN</label>
                        <div className="pin-status-row">
                          <span className={`badge-pill ${hasFamilySmsPin ? "emerald" : "rose"}`}>
                            {hasFamilySmsPin ? "PIN Set" : "Not Set"}
                          </span>
                          <button className="btn-surface small" onClick={() => setFamShowPinEdit((v) => !v)}>
                            {famShowPinEdit ? "Cancel" : hasFamilySmsPin ? "Reset PIN" : "Set PIN"}
                          </button>
                        </div>
                        {famShowPinEdit && (
                          <input
                            className="text-input mono"
                            style={{ marginTop: 8 }}
                            type="password"
                            placeholder="New 4–8 digit PIN"
                            value={famPin}
                            onChange={(e) => setFamPin(e.target.value)}
                          />
                        )}
                      </div>

                      {showFamAdvRelay && (
                        <div className="adv-drawer">
                          <label className="field-label">Advanced Mail Relay (Google Apps Script URL)</label>
                          <input
                            className="text-input mono"
                            placeholder="Keep blank to preserve existing relay URL"
                            value={famScript}
                            onChange={(e) => setFamScript(e.target.value)}
                          />
                          <span className="field-hint">Stored permanently once saved — leave blank unless updating your Apps Script deployment.</span>
                        </div>
                      )}

                      <div className="form-actions">
                        <button className="btn-emerald" onClick={saveFamilyDefaults}>
                          <CheckCircle2 size={15} /> Push to Family ({familyStats.total})
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Family Security Keys Management: Rotate Admin Key, Join Code & Recovery */}
              {sessionRole === "family" && (
                <div className="section-card">
                  <div className="section-head">
                    <div>
                      <h3>Security Keys &amp; Recovery ({familyData?.name || familyId})</h3>
                      <p>Rotate your Admin Key or Family Join Code anytime. Connected phones auto-upgrade with zero disconnect.</p>
                    </div>
                    <span className={`badge-pill ${familyData?.recovery_hash ? "emerald" : "rose"}`}>
                      {familyData?.recovery_hash ? "Recovery Set" : "No Recovery Phrase"}
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 14 }}>
                    <div className="cred-box">
                      <div className="metric-label">ROTATE / RESET ADMIN KEY</div>
                      <input
                        className="text-input mono"
                        style={{ marginTop: 8 }}
                        placeholder="Custom key (or blank = random)"
                        value={customAdminKey}
                        onChange={(e) => setCustomAdminKey(e.target.value)}
                      />
                      <button className="btn-emerald small-btn" style={{ marginTop: 8 }} onClick={rotateAdminKeyInConsole}>
                        <KeyRound size={13} /> Reset Admin Key
                      </button>
                      {rotatedKeyDisplay && (
                        <div className="cred-row" style={{ marginTop: 10 }}>
                          <span className="mono emerald-text" style={{ fontWeight: 700, fontSize: 15 }}>{rotatedKeyDisplay}</span>
                          <button
                            className="btn-surface small"
                            onClick={() => { navigator.clipboard?.writeText(rotatedKeyDisplay); setKeyActionMsg("New Admin Key copied!"); }}
                          >
                            <Copy size={12} /> Copy
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="cred-box emerald">
                      <div className="metric-label">FAMILY JOIN CODE</div>
                      <div className="cred-row" style={{ marginTop: 8 }}>
                        <span className="mono cred-code emerald-text">{familyId}</span>
                        <button
                          className="btn-surface small"
                          onClick={() => { navigator.clipboard?.writeText(familyId); setKeyActionMsg("Join Code copied!"); }}
                        >
                          <Copy size={12} /> Copy
                        </button>
                      </div>
                      <button className="btn-surface small" style={{ marginTop: 10 }} onClick={handleConsoleRotateJoinCode}>
                        <RefreshCw size={12} /> Rotate Family Join Code
                      </button>
                    </div>

                    <div className="cred-box">
                      <div className="metric-label">RECOVERY EMAIL / PHRASE</div>
                      <input
                        className="text-input"
                        style={{ marginTop: 8 }}
                        placeholder="New recovery word or email"
                        value={recoveryInput}
                        onChange={(e) => setRecoveryInput(e.target.value)}
                      />
                      <button className="btn-surface small" style={{ marginTop: 8 }} onClick={saveRecoveryPhrase}>
                        <CheckCircle2 size={12} /> Save Recovery Hash
                      </button>
                    </div>
                  </div>
                  {keyActionMsg && <div className="save-feedback" style={{ marginTop: 12 }}>{keyActionMsg}</div>}
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* LIVE GPS MAP (DIRECT ONLY)                                      */}
          {/* =============================================================== */}
          {activeView === "tracker" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className="metrics-grid">
                <div className="metric-card">
                  <div className="metric-icon emerald"><MapPin size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">LIVE COORDINATES</span>
                    <span className="metric-value mono">{latestDirect ? `${latestDirect.lat.toFixed(5)}, ${latestDirect.lng.toFixed(5)}` : "Waiting"}</span>
                    <span className="metric-sub">{latestDirect ? `±${Math.round(latestDirect.accuracy)} m • ${latestDirect.provider}` : "--"}</span>
                  </div>
                </div>
                <div className="metric-card">
                  <div className="metric-icon blue"><RefreshCw size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">LAST UPDATE</span>
                    <span className="metric-value">{latestDirect ? formatTimeAgo(latestDirect.timestamp) : "No signal"}</span>
                    <span className="metric-sub">{latestDirect ? formatDateTime(latestDirect.timestamp) : "--"}</span>
                  </div>
                </div>
                <div className="metric-card">
                  <div className="metric-icon amber"><Battery size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">BATTERY &amp; NETWORK</span>
                    <span className="metric-value">{activeDev?.status?.battery_pct >= 0 ? `${activeDev.status.battery_pct}%` : "--"}</span>
                    <span className="metric-sub">{activeDev?.status?.network || "--"}</span>
                  </div>
                </div>
                <div className="metric-card">
                  <div className="metric-icon purple"><Navigation size={19} /></div>
                  <div className="metric-body">
                    <span className="metric-label">ROUTE STATS</span>
                    <span className="metric-value">{directPointsAsc.length} pts • {directDistKm} km</span>
                    <span className="metric-sub">{alertsList.length} security alert(s)</span>
                  </div>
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

          {/* =============================================================== */}
          {/* DEDICATED EMERGENCY SMS LIVE TRACKER + SEPARATE RELAY MAP       */}
          {/* =============================================================== */}
          {activeView === "smstracker" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              <div className={`relay-top-grid ${relayExpand ? "expanded" : ""}`}>
                <div className="section-card">
                  <div className="section-head">
                    <div>
                      <h3>Emergency SMS Live Tracker</h3>
                      <p>Send live Google Maps GPS &amp; silent SMS-to-Cloud relay packets.</p>
                    </div>
                    <span className={`badge-pill ${rOn ? "rose" : "emerald"}`}>{rOn ? `ACTIVE • ${rNode.interval_sec || 60}s` : "IDLE"}</span>
                  </div>
                  <div className="form-stack">
                    <div>
                      <label className="field-label">Target Phone (Friend / Stranger)</label>
                      <input className="text-input mono" placeholder="03001234567" value={targetPhone} onChange={(e) => setTargetPhone(e.target.value)} />
                    </div>
                    <div>
                      <label className="field-label">Trusted Relay Phone (StealthApp Installed)</label>
                      <input className="text-input mono" placeholder="03111234567 (optional)" value={relayPhone} onChange={(e) => setRelayPhone(e.target.value)} />
                    </div>
                    <div>
                      <label className="field-label">SMS Interval</label>
                      <select className="text-input mono" value={smsInterval} onChange={(e) => setSmsInterval(Number(e.target.value))}>
                        <option value={30}>Every 30 seconds</option>
                        <option value={60}>Every 60 seconds (Recommended)</option>
                        <option value={120}>Every 2 minutes</option>
                        <option value={300}>Every 5 minutes</option>
                      </select>
                    </div>
                    <div className="form-actions">
                      <button className={rOn ? "btn-danger" : "btn-emerald"} onClick={() => toggleSmsRedirect(!rOn)}>
                        <Radio size={15} /> {rOn ? "Stop SMS Tracking" : "Start SMS Tracking"}
                      </button>
                      <span className="save-feedback">{smsStatus}</span>
                    </div>
                    <button
                      className={`btn-kill-sms ${smsKillFlash ? "stopped" : ""}`}
                      onClick={() => emergencyStopAllSms()}
                    >
                      {smsKillFlash ? <CheckCircle2 size={15} /> : <PowerOff size={15} />}
                      {smsKillFlash ? "STOPPED ✓ — ALL SMS OFF" : "EMERGENCY STOP ALL SMS"}
                    </button>
                    <div className="field-hint">
                      Runs continuously until you press Stop • Synced with phone &amp; database even after refresh.<br />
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

              <div className="section-card">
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
                  <div className="alerts-grid">
                    {[...relayPointsAsc].reverse().map((rp) => (
                      <div key={rp.timestamp} className="alert-card" style={{ borderLeftColor: "#38bdf8" }}>
                        <div className="alert-card-top">
                          <span className={rp.relayVerified ? "live-tag" : "warn-tag"} style={{ marginRight: 0 }}>
                            {rp.relayVerified ? "VERIFIED KEY" : "VIA SMS RELAY"}
                          </span>
                          <span className="alert-bat">{rp.battery >= 0 ? `${rp.battery}%` : "--"} • {rp.network}</span>
                        </div>
                        <div className="alert-details mono" style={{ color: "#6ee7b7" }}>{rp.lat.toFixed(6)}, {rp.lng.toFixed(6)}</div>
                        <div className="alert-meta">{formatDateTime(rp.timestamp)} • From {rp.relayedFrom || "unknown"}</div>
                        <div className="alert-actions">
                          <button className="table-btn" style={{ marginLeft: 0 }} onClick={() => { setRelayFollow(false); setRelayFocusPt({ lat: rp.lat, lng: rp.lng, label: `Via SMS Relay • ${rp.relayedFrom || "unknown"}` }); }}>
                            Show on Relay Map
                          </button>
                          <a className="table-btn gmaps" style={{ marginLeft: 0 }} href={`https://www.google.com/maps?q=${rp.lat},${rp.lng}`} target="_blank" rel="noopener noreferrer">
                            Google Maps
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* REMOTE COMMANDS                                                 */}
          {/* =============================================================== */}
          {activeView === "controls" && (
            <div className="controls-layout">
              <div className="section-card">
                <div className="section-head">
                  <div>
                    <h3>Remote Command Center</h3>
                    <p>{cmdStatus || "Dispatched instantly via isolated Firebase RTDB node."}</p>
                  </div>
                </div>
                <div className="cmd-grid">
                  <button className="cmd-tile info" onClick={() => sendCommand("LOCATE")}><MapPin /><div><strong>Locate Now</strong><span>Fresh GPS fix</span></div></button>
                  <button className="cmd-tile danger" onClick={() => sendCommand("LOCK")}><Lock /><div><strong>Lock Screen</strong><span>Immediate lock</span></div></button>
                  <button className="cmd-tile danger" onClick={() => sendCommand("SIREN")}><Siren /><div><strong>Sound Siren</strong><span>Max volume alarm</span></div></button>
                  <button className="cmd-tile warn" onClick={() => sendCommand("STOP")}><VolumeX /><div><strong>Stop Siren</strong><span>Silence alarm</span></div></button>
                  <button className="cmd-tile purple" onClick={() => sendCommand("CAPTURE")}><Camera /><div><strong>Capture Intruder</strong><span>Silent front shot</span></div></button>
                  <button className="cmd-tile dark" onClick={() => sendCommand("SHUTDOWN")}><PowerOff /><div><strong>Fake Shutdown</strong><span>Trap power menu</span></div></button>
                  <button className="cmd-tile" onClick={() => sendCommand("HIDE")}><EyeOff /><div><strong>Hide Icon</strong><span>Stealth launcher</span></div></button>
                  <button className="cmd-tile" onClick={() => sendCommand("SHOW")}><Eye /><div><strong>Show Icon</strong><span>Restore launcher</span></div></button>
                </div>
              </div>
              <div className="section-card">
                <div className="section-head"><div><h3>Command Queue</h3><p>Live execution log</p></div></div>
                {commandsList.length === 0 ? <div className="empty-box">No commands sent yet.</div> : (
                  <div className="command-queue-list">
                    {commandsList.slice(0, 20).map((c) => (
                      <div key={c.id} className="queue-item">
                        <div>
                          <div className="queue-action">{c.action}</div>
                          <div className="queue-time">{formatDateTime(c.requested_at)}</div>
                        </div>
                        <span className={`queue-status ${c.status === "executed" ? "done" : ""}`}>{c.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* =============================================================== */}
          {/* ALERTS                                                          */}
          {/* =============================================================== */}
          {activeView === "alerts" && (
            <div className="section-card">
              <div className="section-head"><div><h3>Intruder &amp; Security Alerts</h3><p>{activeDeviceId || "No device"}</p></div></div>
              {alertsList.length === 0 ? <div className="empty-box">No security alerts recorded.</div> : (
                <div className="alerts-grid">
                  {alertsList.map((a) => (
                    <div key={a.id} className="alert-card">
                      <div className="alert-card-top">
                        <span className="alert-type">{a.type || "Alert"}</span>
                        <span className="alert-bat">{a.battery_pct >= 0 ? `${a.battery_pct}%` : "--"}</span>
                      </div>
                      <div className="alert-details">{a.details || ""}</div>
                      <div className="alert-meta">{formatDateTime(a.timestamp)}</div>
                      {Number.isFinite(Number(a.lat)) && Number.isFinite(Number(a.lng)) && (
                        <div className="alert-actions">
                          <a className="table-btn gmaps" style={{ marginLeft: 0 }} href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noopener noreferrer">
                            Google Maps
                          </a>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* LAST-GASP VAULT                                                 */}
          {/* =============================================================== */}
          {activeView === "lastgasp" && (
            <div className="section-card">
              <div className="section-head"><div><h3>Last-Gasp Emergency Vault</h3><p>Final forensic snapshots before battery death or shutoff</p></div></div>
              {lastGaspList.length === 0 ? <div className="empty-box">No Last-Gasp snapshots yet.</div> : (
                <div className="alerts-grid">
                  {lastGaspList.map((g) => (
                    <div key={g.id} className="alert-card" style={{ borderLeftColor: "#f59e0b" }}>
                      <div className="alert-card-top">
                        <span className="alert-type" style={{ color: "#fbbf24" }}>{g.trigger || "Emergency"}</span>
                        <span className="alert-bat">{g.battery_pct ?? "--"}%</span>
                      </div>
                      <div className="alert-details">
                        {g.model || ""} • Carrier: {g.network_operator || "--"}
                      </div>
                      <div className="alert-meta">
                        {formatDateTime(g.timestamp)} • Wi-Fi: {Array.isArray(g.nearby_wifi) ? g.nearby_wifi.join(", ") : "None"}
                      </div>
                      {Number.isFinite(Number(g.lat)) && Number.isFinite(Number(g.lng)) && (
                        <div className="alert-actions">
                          <a className="table-btn gmaps" style={{ marginLeft: 0 }} href={`https://www.google.com/maps?q=${g.lat},${g.lng}`} target="_blank" rel="noopener noreferrer">
                            Google Maps
                          </a>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* =============================================================== */}
          {/* CONFIG & ALERTS (Clean, Uncluttered + Collapsed Mail Relay)     */}
          {/* =============================================================== */}
          {activeView === "config" && (
            <div className="section-card config-card">
              <div className="section-head">
                <div>
                  <h3>Config &amp; Alerts — {activeDev?.status?.member_label || activeDeviceId || "No device"}</h3>
                  <p>Synced privately to <code>antitheft_devices/{activeDeviceId}/config</code></p>
                </div>
                <button className="adv-toggle-btn" onClick={() => setShowAdvRelay((v) => !v)}>
                  Advanced Mail Relay {showAdvRelay ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              </div>
              <div className="form-stack">
                <div>
                  <label className="field-label">Owner Alert Email</label>
                  <input className="text-input" placeholder="you@gmail.com" value={cfgEmail} onChange={(e) => setCfgEmail(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">Emergency Phone Number</label>
                  <input className="text-input mono" placeholder="03001234567" value={cfgPhone} onChange={(e) => setCfgPhone(e.target.value)} />
                </div>
                <div>
                  <label className="field-label">SMS Command PIN</label>
                  <div className="pin-status-row">
                    <span className={`badge-pill ${hasDeviceSmsPin ? "emerald" : "rose"}`}>
                      {hasDeviceSmsPin ? "PIN Configured" : "Not Set"}
                    </span>
                    <button className="btn-surface small" onClick={() => setCfgShowPinEdit((v) => !v)}>
                      {cfgShowPinEdit ? "Cancel" : hasDeviceSmsPin ? "Reset PIN" : "Set PIN"}
                    </button>
                  </div>
                  {cfgShowPinEdit && (
                    <input
                      className="text-input mono"
                      style={{ marginTop: 8 }}
                      type="password"
                      placeholder="Enter new 4–8 digit PIN"
                      value={cfgPin}
                      onChange={(e) => setCfgPin(e.target.value)}
                    />
                  )}
                </div>

                {showAdvRelay && (
                  <div className="adv-drawer">
                    <label className="field-label">Google Apps Script URL (Stored Relay)</label>
                    <input
                      className="text-input mono"
                      placeholder="https://script.google.com/macros/s/..."
                      value={cfgScript}
                      onChange={(e) => setCfgScript(e.target.value)}
                    />
                    <span className="field-hint">Tucked away here so the main form stays clean. Leave blank to keep your existing relay URL untouched.</span>
                  </div>
                )}

                <div className="form-actions">
                  <button className="btn-emerald" onClick={() => saveDeviceConfig()}>
                    <CheckCircle2 size={15} /> Save &amp; Sync to Phone
                  </button>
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
