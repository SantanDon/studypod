export function createReadinessCheck(probe, now = Date.now, timeoutMs = 3000) {
  let expires = 0;
  let pending;
  return () => {
    if (!pending || now() >= expires) {
      expires = now() + 15000;
      pending = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        Promise.resolve().then(probe).then(() => resolve(true), () => resolve(false))
          .finally(() => clearTimeout(timer));
      });
    }
    return pending;
  };
}
