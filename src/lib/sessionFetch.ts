const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/** Add session proofs only to StudyPod writes. Keep proofs in page memory. */
export function createSessionFetch(fetcher: typeof fetch, apiBase: string, pageUrl: string): typeof fetch {
  const bases = [new URL(apiBase, pageUrl), new URL("/api", pageUrl)];
  const proofs = new Map<string, Promise<string | null>>();

  function loadProof(endpoint: string): Promise<string | null> {
    const cached = proofs.get(endpoint);
    if (cached) return cached;
    const pending = fetcher(endpoint, { credentials: "include", cache: "no-store", redirect: "error" })
      .then(async response => {
        if (!response.ok) throw new Error("StudyPod could not verify this session.");
        const { token } = await response.json();
        if (token !== null && !(typeof token === "string" && /^[0-9a-f]{64}$/.test(token)))
          throw new Error("StudyPod returned an invalid session proof.");
        return token as string | null;
      }).catch(error => {
        if (proofs.get(endpoint) === pending) proofs.delete(endpoint);
        throw error;
      });
    proofs.set(endpoint, pending);
    return pending;
  }

  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    if (safeMethods.has(method)) return fetcher(input, init);
    const url = new URL(request?.url ?? String(input), pageUrl);
    const base = bases.find(candidate => candidate.origin === url.origin &&
      (url.pathname.startsWith(candidate.pathname.replace(/\/$/, "") + "/") ||
       url.pathname === "/oauth/authorize/decision"));
    const credentials = init?.credentials ?? request?.credentials ?? "same-origin";
    if (!base || credentials === "omit" || (credentials === "same-origin" && url.origin !== new URL(pageUrl).origin))
      return fetcher(input, init);

    const endpoint = base.origin + base.pathname.replace(/\/$/, "") + "/auth/csrf";
    const replayable = !(typeof ReadableStream !== "undefined" && init?.body instanceof ReadableStream);
    const send = async (proof: string | null, first: boolean) => {
      const headers = new Headers(init?.headers ?? request?.headers);
      if (proof) headers.set("X-CSRF-Token", proof);
      return fetcher(first && replayable && request ? request.clone() : input, {
        ...init, headers, ...(proof ? { redirect: "error" as const } : {}),
      });
    };
    let response = await send(await loadProof(endpoint), true);
    if (response.status === 403 && (await response.clone().json().catch((): null => null))?.code === "CSRF_PROOF_REQUIRED") {
      // The middleware rejects before it reaches any route or changes state.
      proofs.delete(endpoint);
      if (replayable) response = await send(await loadProof(endpoint), false);
    }
    if (response.ok && /\/auth\/(?:signin|signup|refresh|signout|mfa\/verify|reset-passphrase)\/?$/i.test(url.pathname))
      proofs.delete(endpoint);
    return response;
  };
}
