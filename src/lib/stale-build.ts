// After an update is published, a tab opened earlier asks for page files that
// are gone. Only a full reload fixes that.
export function isStaleBuild(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|importing a module script failed|unable to preload|valid JavaScript MIME type/i.test(
    message,
  );
}

// Reloads, but not again within half a minute, so it can never loop.
export function reloadOnce() {
  const last = Number(sessionStorage.getItem("stale-reload") ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem("stale-reload", String(Date.now()));
  window.location.reload();
}
