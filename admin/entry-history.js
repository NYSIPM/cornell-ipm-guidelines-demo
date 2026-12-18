// admin/entry-history.js
//
// Helps editors decide what to do with Decap's "A local backup was recovered
// for this entry" prompt, and shows who last changed the page they're editing.
//
// Decap keeps unsaved edits in this browser and offers them back the next time
// the entry is opened. That backup is always the editor's own work, but Decap
// doesn't say whether the published page has changed since. Restoring an old
// backup and publishing it can silently undo someone else's later changes.
//
// This module:
//   1. Looks up the last commit to the entry's file on the live branch (through
//      the /cms-git proxy) whenever an entry is opened.
//   2. Shows "Last changed by <name> on <date>" in a small notice.
//   3. Adds that information and plain advice to Decap's backup prompt.
//
// It is started by auth0-cms-bridge.js once the editor is signed in, and does
// nothing on localhost (the local backend has no GitHub history to ask).

(function () {
  const BACKUP_PROMPT = /local backup was recovered/i;
  const ENTRY_ROUTE = /^#\/collections\/([^/]+)\/entries\/(.+?)\/?$/;
  const CACHE_MS = 60 * 1000;

  let getToken = null;
  let repoInfo = null; // { repo, branch, folders: { collectionName: folder } }
  const cache = new Map(); // path -> { at, promise }
  let current = null; // { key, info } for the entry currently open
  let notice = null;

  // ---------------------------------------------------------------------------
  // config.yml: only the few values needed here, read with simple line matching
  // (all collections are folder collections with the same layout).
  async function loadConfig() {
    const res = await fetch("config.yml", { cache: "no-store" });
    if (!res.ok) throw new Error(`config.yml: HTTP ${res.status}`);
    const text = await res.text();

    const repo = (text.match(/^\s+repo:\s*["']?([^"'\s]+)/m) || [])[1];
    const branch = (text.match(/^\s+branch:\s*["']?([^"'\s]+)/m) || [])[1] || "main";
    const folders = {};
    let name = null;
    for (const line of text.split(/\r?\n/)) {
      const n = line.match(/^ {2}- name:\s*["']?([^"'\s]+)/);
      if (n) {
        name = n[1];
        continue;
      }
      const f = line.match(/^ {4}folder:\s*["']?([^"'\s]+)/);
      if (f && name) folders[name] = f[1].replace(/\/+$/, "");
    }
    if (!repo) throw new Error("config.yml: backend.repo not found");
    return { repo, branch, folders };
  }

  // ---------------------------------------------------------------------------
  // GitHub history lookup (GET requests are forwarded by netlify/functions/cms-git).
  async function lastCommitFor(path) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;

    const promise = (async () => {
      const token = await getToken();
      const url =
        `/cms-git/repos/${repoInfo.repo}/commits` +
        `?sha=${encodeURIComponent(repoInfo.branch)}` +
        `&path=${encodeURIComponent(path)}&per_page=1`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`commits: HTTP ${res.status}`);
      const list = await res.json();
      const c = Array.isArray(list) ? list[0] : null;
      if (!c) return null;
      return {
        name: c.commit?.author?.name || c.author?.login || "someone",
        date: new Date(c.commit?.author?.date || c.commit?.committer?.date),
      };
    })();

    cache.set(path, { at: Date.now(), promise });
    promise.catch(() => cache.delete(path));
    return promise;
  }

  // Decap's entry URL is the file path relative to the collection folder,
  // without the extension. Index pages may or may not keep "/index".
  async function historyForRoute(collection, slug) {
    const folder = repoInfo.folders[collection];
    if (!folder) return null;
    const base = `${folder}/${slug}`;
    const candidates = /\/index$/.test(slug)
      ? [`${base}.qmd`]
      : [`${base}.qmd`, `${base}/index.qmd`];
    for (const path of candidates) {
      const info = await lastCommitFor(path);
      if (info) return info;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Display
  function formatDate(d) {
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function relative(d) {
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 60) return `${days} days ago`;
    return `${Math.floor(days / 30)} months ago`;
  }

  function showNotice(info) {
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "cms-entry-history";
      notice.setAttribute("role", "status");
      notice.style.cssText =
        "position:fixed;left:16px;bottom:16px;z-index:9999;max-width:360px;" +
        "background:#fff;color:#313d3e;border:1px solid #c4c8d0;border-left:4px solid #b31b1b;" +
        "border-radius:5px;box-shadow:0 2px 8px rgba(0,0,0,.12);padding:8px 12px;" +
        "font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;";
      document.body.appendChild(notice);
    }
    notice.textContent =
      `Published version last changed by ${info.name}, ` +
      `${formatDate(info.date)} (${relative(info.date)}).`;
    notice.hidden = false;
  }

  function hideNotice() {
    if (notice) notice.hidden = true;
  }

  // ---------------------------------------------------------------------------
  // Route tracking
  async function onRouteChange() {
    const m = window.location.hash.match(ENTRY_ROUTE);
    if (!m) {
      current = null;
      hideNotice();
      return;
    }
    const key = `${m[1]}/${m[2]}`;
    if (current?.key === key) return;
    current = { key, info: undefined };
    hideNotice();

    try {
      const info = await historyForRoute(m[1], decodeURIComponent(m[2]));
      if (current?.key !== key) return; // user moved on
      current.info = info;
      if (info) showNotice(info);
    } catch (err) {
      console.warn("[entry-history] could not load page history", err);
    }
  }

  // ---------------------------------------------------------------------------
  // Decap asks with window.confirm(), which blocks, so the history can't be
  // fetched at that moment. It's normally already loaded (the lookup starts as
  // soon as the entry URL opens); if not, the prompt still gets the advice.
  function wrapConfirm() {
    const original = window.confirm.bind(window);
    window.confirm = function (message) {
      if (typeof message !== "string" || !BACKUP_PROMPT.test(message)) {
        return original(message);
      }
      const info = current?.info;
      const lines = [
        "This browser has unsaved changes from an earlier editing session on this page.",
        "",
      ];
      if (info) {
        lines.push(
          `The published page was last changed by ${info.name} on ${formatDate(info.date)} (${relative(info.date)}).`,
          ""
        );
      }
      lines.push(
        "OK: restore your unsaved changes. Choose this only if you lost work " +
          "and nobody has changed the page since. Otherwise publishing may undo " +
          "their changes.",
        "",
        "Cancel (safest): discard the unsaved changes and open the current version."
      );
      return original(lines.join("\n"));
    };
  }

  // ---------------------------------------------------------------------------
  window.EntryHistory = {
    async start(options) {
      if (getToken) return; // already started
      getToken = options.getToken;
      try {
        repoInfo = await loadConfig();
      } catch (err) {
        console.warn("[entry-history] disabled:", err);
        return;
      }
      wrapConfirm();
      window.addEventListener("hashchange", onRouteChange);
      onRouteChange();
    },
  };
})();
