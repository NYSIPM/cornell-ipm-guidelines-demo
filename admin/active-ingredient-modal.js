/* =========================================================
   Add / Edit Active Ingredient modal (added 12-8-2026)

   Self-contained so it can be opened from anywhere in the CMS, not just the
   Treatment Table's Edit Control Technique modal. Only depends on
   window.TreatmentApiUrl / window.TreatmentAuth (admin/cms.js).

   Usage:
     //Create (optionally pre-fill the name)
     const ai = await window.ActiveIngredientModal.open({ initialName: "spinetoram" });

     //Edit an existing Active Ingredient
     const ai = await window.ActiveIngredientModal.open({ activeIngredient: existingAi });

     //ai is the saved Active Ingredient, or null if the user cancelled.
     //An optional onSaved(ai, mode) callback is also supported.

   Saving writes ONLY the Active Ingredient to the database. It never saves a
   pesticide - callers decide what to do with the returned AI.

   On success the shared AI cache (window.__activeIngredientOptions) is updated
   so every picker sees the new / edited AI without reloading.

   Endpoint: POST /api/Treatments/save-active-ingredient
     {
       "activeIngredientId": 0,            // 0 = create, otherwise update
       "name": "string",
       "eiq": "string",                    // the only user-editable EIQ; blank is sent as null
       "finalEiq": "string",               // finalEiq / farmWorkerEiq / consumerEiq / ecologicalEiq
       "farmWorkerEiq": "string",          //   come from another API: shown read-only and sent
       "consumerEiq": "string",            //   back unchanged (null on create)
       "ecologicalEiq": "string",
       "chemicalClassId": 0,               // kept as-is on edit; 0 on create (no class chosen)
       "activeIngredientInsecticide": { "irac": "", "iracDescription": "", "iracOrder": 0 } | null,
       "activeIngredientHerbicide":   { "groupNumber": "", "groupNumberDescription": "", "groupNumberOrder": 0 } | null,
       "activeIngredientFungicide":   { "frac": "", "fracDescription": "", "fracOrder": 0 } | null
     }
     A type sub-object is null when its checkbox is unchecked.
     Response: the saved Active Ingredient, { activeIngredientId }, or just the id.
               409 is shown as "already exists".
   ========================================================= */
(function () {
    const MODAL_ID = "active-ingredient-modal";

    const config = {
        saveEndpoint: "/api/Treatments/save-active-ingredient"
    };

    //Calculated by another API - displayed only, never edited here
    const CALCULATED_EIQ_FIELDS = [
        { field: "finalEiq", label: "Final EIQ" },
        { field: "farmWorkerEiq", label: "Farm Worker EIQ" },
        { field: "consumerEiq", label: "Consumer EIQ" },
        { field: "ecologicalEiq", label: "Ecological EIQ" }
    ];

    //Pesticide type sub tables. Each checkbox maps to one sub-object on the AI.
    const TYPES = [
        {
            type: "insecticide",
            label: "Insecticide",
            key: "activeIngredientInsecticide",
            code: "irac", description: "iracDescription", order: "iracOrder",
            codeLabel: "IRAC Group"
        },
        {
            type: "fungicide",
            label: "Fungicide",
            key: "activeIngredientFungicide",
            code: "frac", description: "fracDescription", order: "fracOrder",
            codeLabel: "FRAC Group"
        },
        {
            type: "herbicide",
            label: "Herbicide",
            key: "activeIngredientHerbicide",
            code: "groupNumber", description: "groupNumberDescription", order: "groupNumberOrder",
            codeLabel: "Herbicide Group No."
        }
    ];

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function normalizeName(name) {
        return String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
    }

    //Existing values can carry stray whitespace / line breaks (e.g. "34.33\r\n")
    function cleanValue(value) {
        return value == null ? "" : String(value).trim();
    }

    //Exact (case/space-insensitive) match against the shared AI cache, if it has been loaded.
    //excludeId lets an AI being edited keep its own name.
    function findExistingByName(name, excludeId = 0) {
        const target = normalizeName(name);
        if (!target) return null;
        return (window.__activeIngredientOptions || [])
            .find(ai =>
                normalizeName(ai.name) === target &&
                Number(ai.activeIngredientId) !== Number(excludeId)
            ) || null;
    }

    //{ resolve, onSaved, previousFocus, mode, original }
    let state = null;

    function ensureModal() {
        let modal = document.getElementById(MODAL_ID);
        if (modal) return modal;

        modal = document.createElement("div");
        modal.id = MODAL_ID;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.setAttribute("aria-labelledby", "ai-modal-title");
        //Sits above the other builder modals (z-index 9999)
        modal.style.cssText = `
            display:none;
            position:fixed;
            inset:0;
            background:rgba(0,0,0,0.45);
            z-index:10050;
            align-items:center;
            justify-content:center;
        `;

        modal.innerHTML = `
            <form class="ai-modal-form" novalidate
                style="background:#fff; width:min(640px, 92vw); max-height:85vh; overflow:auto; border-radius:8px; padding:16px; box-shadow:0 10px 30px rgba(0,0,0,0.25);">

                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                    <h3 id="ai-modal-title" style="margin:0;">Add New Active Ingredient</h3>
                    <button type="button" class="ptb-btn-neutral ai-modal-cancel-btn">Close</button>
                </div>

                <div class="ai-modal-id" style="font-size:13px; color:#666; margin-bottom:8px;"></div>

                <div class="ai-modal-error" role="alert"
                    style="display:none; margin-bottom:10px; padding:8px; border-radius:4px; background:#fcefea; color:#b00020; font-size:13px;"></div>

                <div style="display:grid; grid-template-columns:1fr 140px; gap:10px; margin-bottom:12px;">
                    <div>
                        <label style="display:block; font-weight:600; font-size:13px;">
                            Name <span style="color:#b00020;" title="Required">*</span>
                        </label>
                        <input type="text" data-ai-field="name" autocomplete="off" style="width:100%; padding:6px;">
                        <div style="font-size:11px; color:#666; margin-top:4px;">
                            Use the common chemical name (e.g. "spinetoram"), not a trade name.
                        </div>
                    </div>
                    <div>
                        <label style="display:block; font-weight:600; font-size:13px;">EIQ</label>
                        <input type="text" inputmode="decimal" data-ai-field="eiq" style="width:100%; padding:6px;">
                    </div>
                </div>

                <div class="ai-modal-calculated"
                    style="display:none; border:1px solid #ddd; border-radius:6px; padding:10px; background:#fafafa; margin-bottom:12px;">
                    <div style="font-weight:600; font-size:13px;">Calculated EIQ</div>
                    <div style="font-size:11px; color:#666; margin-bottom:6px;">Updated by another service; not editable here.</div>
                    <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:8px;">
                        ${CALCULATED_EIQ_FIELDS.map(({ field, label }) => `
                            <div>
                                <div style="font-size:11px; color:#666;">${label}</div>
                                <div data-ai-calculated="${field}" style="font-size:13px;"></div>
                            </div>
                        `).join("")}
                    </div>
                </div>

                <div style="border:1px solid #ddd; border-radius:6px; padding:10px; background:#fafafa;">
                    <div style="font-weight:600; font-size:13px;">Pesticide Type &amp; Resistance Group</div>
                    <div style="font-size:11px; color:#666; margin-bottom:8px;">
                        Check all that apply. Order controls sorting; leave it blank to use the group's leading number.
                    </div>
                    ${TYPES.map(renderTypeRow).join("")}
                </div>

                <div class="ai-modal-note" style="font-size:12px; color:#666; margin-top:12px;"></div>

                <div style="margin-top:12px; display:flex; gap:8px;">
                    <button type="submit" class="ptb-btn-primary ai-modal-save-btn">Save Active Ingredient</button>
                    <button type="button" class="ptb-btn-neutral ai-modal-cancel-btn">Cancel</button>
                </div>
            </form>
        `;

        document.body.appendChild(modal);

        modal.querySelector(".ai-modal-form").addEventListener("submit", function (e) {
            e.preventDefault();
            save(modal);
        });

        modal.addEventListener("click", function (e) {
            if (e.target.closest(".ai-modal-cancel-btn")) close(null);
        });

        modal.addEventListener("change", function (e) {
            const toggle = e.target.closest("[data-ai-type]");
            if (toggle) syncTypeRow(modal, toggle.dataset.aiType);
        });

        modal.addEventListener("input", function (e) {
            if (e.target.matches("[data-ai-field]")) {
                e.target.style.outline = "";
                showError(modal, "");
            }
        });

        modal.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                e.stopPropagation();
                close(null);
            }
        });

        return modal;
    }

    function renderTypeRow(t) {
        return `
            <div style="border-top:1px solid #e5e5e5; padding:6px 0;">
                <label style="font-size:13px; font-weight:600;">
                    <input type="checkbox" data-ai-type="${t.type}"> ${t.label}
                </label>
                <div data-ai-type-fields="${t.type}"
                    style="display:none; grid-template-columns:110px 1fr 70px; gap:8px; margin:6px 0 2px 22px;">
                    <div>
                        <label style="display:block; font-size:11px;">${t.codeLabel}</label>
                        <input type="text" data-ai-field="${t.code}" style="width:100%; padding:4px;">
                    </div>
                    <div>
                        <label style="display:block; font-size:11px;">Description</label>
                        <input type="text" data-ai-field="${t.description}" style="width:100%; padding:4px;">
                    </div>
                    <div>
                        <label style="display:block; font-size:11px;">Order</label>
                        <input type="number" step="1" data-ai-field="${t.order}" placeholder="auto" style="width:100%; padding:4px;">
                    </div>
                </div>
            </div>
        `;
    }

    function syncTypeRow(modal, type) {
        const checked = !!modal.querySelector(`[data-ai-type="${type}"]`)?.checked;
        const fields = modal.querySelector(`[data-ai-type-fields="${type}"]`);
        if (fields) fields.style.display = checked ? "grid" : "none";
    }

    function showError(modal, message) {
        const box = modal.querySelector(".ai-modal-error");
        box.textContent = message;
        box.style.display = message ? "block" : "none";
    }

    function setField(modal, field, value) {
        const input = modal.querySelector(`[data-ai-field="${field}"]`);
        if (input) input.value = cleanValue(value);
    }

    function fillForm(modal, ai, initialName) {
        const isEdit = state.mode === "edit";

        modal.querySelector("#ai-modal-title").textContent =
            isEdit ? "Edit Active Ingredient" : "Add New Active Ingredient";

        modal.querySelector(".ai-modal-id").innerHTML = isEdit
            ? `<strong>ActiveIngredientId:</strong> ${escapeHtml(ai.activeIngredientId)}`
            : "";

        modal.querySelector(".ai-modal-note").textContent = isEdit
            ? "Saving updates this active ingredient in the database right away, everywhere it is used. It does not save the pesticide you are editing."
            : "Saving adds this active ingredient to the database right away. It does not save the pesticide you are editing.";

        modal.querySelectorAll("[data-ai-field]").forEach(input => {
            input.value = "";
            input.style.outline = "";
        });

        setField(modal, "name", isEdit ? ai.name : initialName);
        setField(modal, "eiq", isEdit ? ai.eiq : "");

        //Calculated EIQs: only meaningful for an existing AI
        modal.querySelector(".ai-modal-calculated").style.display = isEdit ? "block" : "none";
        CALCULATED_EIQ_FIELDS.forEach(({ field }) => {
            modal.querySelector(`[data-ai-calculated="${field}"]`).textContent =
                (isEdit && cleanValue(ai[field])) || "—";
        });

        TYPES.forEach(t => {
            const sub = isEdit ? ai[t.key] : null;
            modal.querySelector(`[data-ai-type="${t.type}"]`).checked = !!sub;
            if (sub) {
                setField(modal, t.code, sub[t.code]);
                setField(modal, t.description, sub[t.description]);
                setField(modal, t.order, sub[t.order]);
            }
            syncTypeRow(modal, t.type);
        });

        modal.querySelector(".ai-modal-save-btn").disabled = false;
        showError(modal, "");
    }

    //Order falls back to the group's leading number ("4A" -> 4, "M3" -> 0)
    function resolveOrder(orderText, code) {
        if (orderText !== "") return parseInt(orderText, 10);
        const leading = /^\s*(\d+)/.exec(code);
        return leading ? parseInt(leading[1], 10) : 0;
    }

    function readForm(modal) {
        const value = field => modal.querySelector(`[data-ai-field="${field}"]`)?.value?.trim() ?? "";
        const original = state.original;

        const payload = {
            activeIngredientId: Number(original?.activeIngredientId) || 0,
            name: value("name").replace(/\s+/g, " "),
            eiq: value("eiq") || null
        };

        //Pass calculated EIQs back untouched so saving doesn't wipe them
        CALCULATED_EIQ_FIELDS.forEach(({ field }) => {
            payload[field] = original?.[field] ?? null;
        });

        payload.chemicalClassId = Number(original?.chemicalClassId) || 0;

        TYPES.forEach(t => {
            if (!modal.querySelector(`[data-ai-type="${t.type}"]`)?.checked) {
                payload[t.key] = null;
                return;
            }
            const code = value(t.code);
            payload[t.key] = {
                [t.code]: code,
                [t.description]: value(t.description),
                [t.order]: resolveOrder(value(t.order), code)
            };
        });

        return payload;
    }

    function validate(modal, payload) {
        const fail = (field, message) => {
            const input = modal.querySelector(`[data-ai-field="${field}"]`);
            if (input) {
                input.style.outline = "2px solid #b00020";
                input.focus();
            }
            return message;
        };

        if (!payload.name) return fail("name", "Name is required.");

        const existing = findExistingByName(payload.name, payload.activeIngredientId);
        if (existing) {
            return fail("name",
                `An active ingredient named "${existing.name}" already exists (AI: ${existing.activeIngredientId}).` +
                (state.mode === "create" ? " Close this and select it from the list instead." : ""));
        }

        //Only check EIQ if the user changed it, so a bad legacy value doesn't block an unrelated edit
        const eiqUnchanged = state.mode === "edit" && payload.eiq === (cleanValue(state.original?.eiq) || null);
        if (payload.eiq && !eiqUnchanged && !Number.isFinite(Number(payload.eiq))) {
            return fail("eiq", "EIQ must be a number (or left blank).");
        }

        for (const t of TYPES) {
            const sub = payload[t.key];
            if (sub && !Number.isInteger(sub[t.order])) {
                return fail(t.order, `${t.label} Order must be a whole number (or left blank).`);
            }
        }

        return "";
    }

    function readSavedId(saved) {
        if (typeof saved === "number") return saved;
        return Number(saved?.activeIngredientId) || 0;
    }

    async function save(modal) {
        if (!state) return;

        const payload = readForm(modal);
        const problem = validate(modal, payload);
        if (problem) {
            showError(modal, problem);
            return;
        }

        const saveBtn = modal.querySelector(".ai-modal-save-btn");
        saveBtn.disabled = true;
        showError(modal, "");

        try {
            const authHeaders = await window.TreatmentAuth.authHeaders();
            const response = await fetch(window.TreatmentApiUrl(config.saveEndpoint), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders
                },
                body: JSON.stringify(payload)
            });

            const text = await response.text();

            if (!response.ok) {
                console.error("Save active ingredient failed:", response.status, text);
                showError(modal, response.status === 409
                    ? `An active ingredient named "${payload.name}" already exists.`
                    : `Failed to save active ingredient (HTTP ${response.status}). Check console for details.`);
                return;
            }

            let saved = null;
            try { saved = text ? JSON.parse(text) : null; } catch (_) { saved = null; }

            const id = readSavedId(saved) || payload.activeIngredientId;
            if (!id) {
                console.error("Save active ingredient returned no id:", text);
                showError(modal, "The server did not return an id for the new active ingredient. Check console for details.");
                return;
            }

            //Prefer server values (they carry new sub-table ids), but only non-null ones,
            //so a sparse response can't blank out what was just saved.
            const fromServer = {};
            if (saved && typeof saved === "object") {
                Object.keys(saved).forEach(key => {
                    if (saved[key] != null) fromServer[key] = saved[key];
                });
            }

            const ai = {
                ...(state.original || {}),
                ...payload,
                ...fromServer,
                activeIngredientId: id
            };

            //An unchecked type must stay removed even if the server echoed the old sub-object
            TYPES.forEach(t => {
                if (payload[t.key] === null) ai[t.key] = null;
            });

            updateCache(ai);
            close(ai);
        } catch (err) {
            console.error(err);
            showError(modal, "Failed to save active ingredient. Check console for details.");
        } finally {
            saveBtn.disabled = false;
        }
    }

    function updateCache(ai) {
        const cache = window.__activeIngredientOptions;
        if (!Array.isArray(cache)) return;

        const index = cache.findIndex(x => Number(x.activeIngredientId) === Number(ai.activeIngredientId));
        if (index >= 0) {
            cache[index] = { ...cache[index], ...ai };
        } else {
            cache.push(ai);
        }
    }

    function close(result) {
        const modal = document.getElementById(MODAL_ID);
        if (modal) modal.style.display = "none";

        const current = state;
        state = null;
        if (!current) return;

        if (result && typeof current.onSaved === "function") {
            try { current.onSaved(result, current.mode); } catch (err) { console.error(err); }
        }
        current.resolve(result);
        current.previousFocus?.focus?.();
    }

    function open(options = {}) {
        //Only one at a time; a second open cancels the first.
        if (state) close(null);

        const modal = ensureModal();
        const original = options.activeIngredient || null;

        return new Promise(resolve => {
            state = {
                resolve,
                onSaved: options.onSaved,
                previousFocus: document.activeElement,
                mode: original ? "edit" : "create",
                original
            };

            fillForm(modal, original, options.initialName);

            modal.style.display = "flex";
            const nameInput = modal.querySelector('[data-ai-field="name"]');
            nameInput.focus();
            nameInput.select();
        });
    }

    window.ActiveIngredientModal = {
        open,
        close: () => close(null),
        findExistingByName,
        config
    };
})();
