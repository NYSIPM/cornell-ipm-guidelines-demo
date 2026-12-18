// admin/editor-back-to-folder.js
//
// Makes the editor's "← Writing in <Guide> collection" back arrow return to the
// chapter folder the page is in (e.g. Tree Fruit > 12-pears) instead of the
// guide's top level.
//
// Why: Decap only returns to a subfolder for pages stored as <folder>/index.md.
// Our pages are <folder>/<page>.qmd, so Decap always goes back to the top.
//
// How: when the back arrow is clicked in the editor, work out the page's folder
// from the address bar and go to that folder's view
// (#/collections/<guide>/filter/<folder>) instead:
//   - existing or saved page: #/collections/<guide>/entries/<folder>/<page>
//   - new, unsaved page:      #/collections/<guide>/new?path=<folder>
// Left alone (Decap's normal behaviour): top-level pages, guides without
// subfolders, and pages opened from the Workflow screen (?ref=workflow).
//
// Relies on Decap's page addresses, not a supported setting. If a Decap update
// changes them, the arrow simply goes back to the top level again.
// To turn this off, remove this script from admin/index.html.

(function () {
  "use strict";

  const ENTRY_ROUTE = /^#\/collections\/([^/?]+)\/entries\/([^?]+)/;
  const NEW_ROUTE = /^#\/collections\/([^/?]+)\/new(?:\?(.*))?$/;

  // "#/collections/tree-fruit/filter/12-pears" for the page being edited, or
  // null to keep Decap's own back link.
  function folderViewForCurrentPage() {
    const hash = window.location.hash;
    if (/[?&]ref=workflow\b/.test(hash)) return null;

    let collection = null;
    let folder = "";

    const entry = hash.match(ENTRY_ROUTE);
    const created = hash.match(NEW_ROUTE);
    if (entry) {
      collection = entry[1];
      const parts = decodeURIComponent(entry[2]).replace(/\/+$/, "").split("/");
      folder = parts.slice(0, -1).join("/");
    } else if (created) {
      collection = created[1];
      folder = new URLSearchParams(created[2] || "").get("path") || "";
    } else {
      return null;
    }

    folder = folder.replace(/^\/+|\/+$/g, "");
    if (!folder) return null; // top-level page: Decap's link is already right
    return `#/collections/${collection}/filter/${folder}`;
  }

  // Decap's back link points at "#/collections/<guide>" (or a /filter/ view).
  function isEditorBackLink(link) {
    const href = link.getAttribute("href") || "";
    return /^#\/collections\/[^/?]+(\/filter\/.*)?$/.test(href);
  }

  // Capture phase on window runs before React sees the click, so Decap's own
  // navigation is skipped. Changing the hash still goes through Decap's router,
  // so its "unsaved changes" prompt still appears.
  window.addEventListener(
    "click",
    (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest && event.target.closest("a[href]");
      if (!link || !isEditorBackLink(link)) return;

      const target = folderViewForCurrentPage();
      if (!target) return;
      // Only the editor's back arrow: it points into the same guide.
      const linkCollection = (link.getAttribute("href").match(/^#\/collections\/([^/?]+)/) || [])[1];
      if (!target.startsWith(`#/collections/${linkCollection}/`)) return;

      event.preventDefault();
      event.stopPropagation();
      window.location.hash = target;
    },
    true
  );
})();
