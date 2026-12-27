export const DEFAULT_RTDB = "https://stealthapp-50da2-default-rtdb.firebaseio.com";
export const MIN_VALID_EPOCH_MS = 1577836800000;

export async function sha256Hex(raw: string): Promise<string> {
  const normalized = String(raw || "").trim().toUpperCase().replace(/[-\s]/g, "");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function randomChars(chars: string, length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export function isValidAppsScriptUrl(url: string): boolean {
  const trimmed = String(url || "").trim();
  return trimmed.startsWith("https://script.google.com/macros/s/");
}

export function escapeCsvCell(val: unknown): string {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function verifyRelaySignature(
  deviceId: string,
  pairingKey: string,
  rawPacket: Record<string, any>
): Promise<"verified" | "invalid" | "unverified"> {
  if (!pairingKey || !rawPacket?.relay_sig) return "unverified";
  const ts = Number(rawPacket.timestamp || 0);
  const lat = Number(rawPacket.lat ?? rawPacket.latitude);
  const lng = Number(rawPacket.lng ?? rawPacket.longitude);
  const sig = String(rawPacket.relay_sig || "").trim().toUpperCase();
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !ts || !sig) return "invalid";
  const normKey = String(pairingKey).trim().toUpperCase().replace(/[-\s]/g, "");
  const material = `${String(deviceId).trim()}|${ts}|${lat.toFixed(6)},${lng.toFixed(6)}`;
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(normKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const buf = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(material));
  const computed = Array.from(new Uint8Array(buf))
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  return timingSafeEqualStr(computed, sig) ? "verified" : "invalid";
}

export function generateJoinCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return `FAM-${randomChars(chars, 6)}`;
}

export function generateAdminKey(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return `${randomChars(chars, 4)}-${randomChars(chars, 4)}-${randomChars(chars, 4)}`;
}

export function formatTimeAgo(ts: number): string {
  const num = Number(ts);
  if (!Number.isFinite(num) || num < MIN_VALID_EPOCH_MS) return "Offline";
  const diff = Date.now() - num;
  if (diff < 0) return "Just now";
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function formatDateTime(ts: number): string {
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

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function normalizePoint(raw: any, fallbackKey?: string) {
  if (!raw || typeof raw !== "object") return null;
  const lat = Number(raw.lat ?? raw.latitude);
  const lng = Number(raw.lng ?? raw.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  let ts = Number(raw.timestamp || raw.fix_time || fallbackKey);
  if (!Number.isFinite(ts) || ts <= 0) ts = Date.now();
  return {
    lat,
    lng,
    accuracy: Number(raw.accuracy_m ?? raw.accuracy ?? 0),
    provider: String(raw.provider || "fused"),
    battery: Number(raw.battery_pct ?? raw.battery ?? -1),
    network: String(raw.network || "UNKNOWN"),
    trigger: String(raw.trigger || "continuous"),
    model: raw.model ? String(raw.model) : "",
    timestamp: ts,
    isClockValid: ts >= MIN_VALID_EPOCH_MS,
    source: String(raw.source || raw.provider || "direct"),
    relayedFrom: raw.relayed_from ? String(raw.relayed_from) : "",
    relaySig: raw.relay_sig ? String(raw.relay_sig).toUpperCase() : "",
  };
}
