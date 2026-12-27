/**
 * Zero-dependency Firebase Anonymous Auth helper for AntiTheft-WebMap (AND-01).
 * Automatically caches and refreshes a short-lived idToken once Anonymous Auth
 * is enabled in Firebase Console (Authentication -> Sign-in method -> Anonymous).
 */
const STORAGE_KEY = "at_web_fb_auth_v1";

export async function getWebFirebaseIdToken(apiKey: string): Promise<string> {
  if (!apiKey || typeof window === "undefined") return "";
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.idToken && parsed.expiresAt > Date.now() + 120_000) {
        return String(parsed.idToken);
      }
      if (parsed.refreshToken) {
        const resp = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(parsed.refreshToken)}`,
        });
        if (resp.ok) {
          const data = await resp.json();
          const saved = {
            idToken: data.id_token,
            refreshToken: data.refresh_token || parsed.refreshToken,
            expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
          return saved.idToken;
        }
      }
    }
    const resp = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ returnSecureToken: true }),
    });
    if (!resp.ok) return "";
    const data = await resp.json();
    const saved = {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    return saved.idToken;
  } catch {
    return "";
  }
}
