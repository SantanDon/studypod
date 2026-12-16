export function trustedBrowserOrigin(origin, allowedOrigins, production) {
  if (!origin || origin === "null") return false;
  return allowedOrigins.includes(origin) ||
    (!production && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin));
}

// CORS controls whether a browser can read a response. Reject unwanted
// cookie writes before handlers can change state, including simple forms.
export function protectCookieWrites(isTrusted) {
  return (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const session = req.cookies?.accessToken || req.cookies?.refreshToken;
    const auth = /^\/api\/auth(?:\/|$)/i.test(req.path);
    if (!session && !auth) return next();

    const origin = req.get("Origin");
    if (isTrusted(origin)) return next();
    // Browser-set metadata allows same-origin self-hosts without a CORS list.
    if (req.get("Sec-Fetch-Site") === "same-origin" && origin !== "null") return next();
    // Non-browser clients may sign in without cookies or an Origin.
    if (!origin && !session && !req.get("Sec-Fetch-Site") && req.is("application/json")) return next();
    return res.status(403).json({ error: "Untrusted request origin" });
  };
}
