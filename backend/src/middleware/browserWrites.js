import { createHmac, timingSafeEqual } from "node:crypto";

const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function sessionProof(cookies = {}) {
  const { accessToken = "", refreshToken = "" } = cookies;
  if (!accessToken && !refreshToken) return null;
  // Both signed session credentials contribute to the key. The client receives
  // only a domain-separated proof, never either HttpOnly credential.
  return createHmac("sha256", JSON.stringify([accessToken, refreshToken]))
    .update("StudyPod/browser-write/v1")
    .digest("hex");
}

export function issueBrowserWriteProof(req, res) {
  res.set("Cache-Control", "private, no-store");
  res.set("X-Content-Type-Options", "nosniff");
  res.json({ token: sessionProof(req.cookies) });
}

export function isAllowedBrowserOrigin(origin, allowedOrigins, development) {
  if (allowedOrigins.includes(origin)) return true;
  if (!development) return false;
  try {
    const url = new URL(origin);
    return url.origin === origin && url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function verifyOrigin(allowedOrigins, development) {
  return (req, res, next) => {
    const fetchingProof = req.method === "GET" && /^\/api\/auth\/csrf\/?$/i.test(req.path);
    if (!fetchingProof && readMethods.has(req.method)) return next();
    const usesSession = req.cookies?.accessToken || req.cookies?.refreshToken;
    const changesSession = /^\/api\/auth\/(?:signup|signin|signout|refresh|mfa\/verify|reset-passphrase)\/?$/i.test(req.path);
    if (!usesSession && !changesSession && !fetchingProof) return next();

    const reject = () => res.status(403).json({ error: "Request origin could not be verified." });
    const origin = req.get("origin");
    const referer = req.get("referer");
    const site = req.get("sec-fetch-site");
    if (origin || referer) {
      try {
        const url = new URL(origin || referer);
        if (origin && url.origin !== origin) return reject();
        const sameOrigin = url.origin === `${req.protocol}://${req.get("host")}`;
        return sameOrigin || isAllowedBrowserOrigin(url.origin, allowedOrigins, development)
          ? next() : reject();
      } catch {
        return reject();
      }
    }
    if (site) return site === "same-origin" ? next() : reject();
    if (fetchingProof) return next();
    // Non-browser session clients can use JSON or explicitly identify an XHR.
    // Browsers must preflight either before sending it across origins.
    return req.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json" || req.get("x-requested-with") === "XMLHttpRequest"
      ? next() : reject();
  };
}

export function protectBrowserWrites(allowedOrigins, development) {
  const originGuard = verifyOrigin(allowedOrigins, development);
  return (req, res, next) => originGuard(req, res, () => {
    if (readMethods.has(req.method)) return next();
    const expected = sessionProof(req.cookies);
    if (!expected) return next();
    const supplied = req.get("x-csrf-token");
    if (typeof supplied === "string" && /^[0-9a-f]{64}$/.test(supplied) &&
        timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"))) return next();

    return res.status(403).set("Cache-Control", "no-store").json({
      code: "CSRF_PROOF_REQUIRED", error: "Refresh the session proof and try again.",
    });
  });
}
