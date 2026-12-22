(function () {
  if (!window.CMS) return;

  // =========================================================
  // API CONFIGURATION
  // =========================================================
  /*
  window.PesticideTableConfig = window.PesticideTableConfig || {
    apiBaseUrl: window.location.hostname === "localhost"
      ? "https://localhost:7144"
      : "https://webguidelines2.psep.cce.cornell.edu"
  };*/

  window.TreatmentEnvironment = "live";
  // options: "local", "live"

  window.TreatmentConfig = window.TreatmentConfig || {
    apiBaseUrl:
      window.TreatmentEnvironment === "live"
        ? "https://webguidelines2.psep.cce.cornell.edu"
        : "https://localhost:7145"
  };

  window.TreatmentApiUrl = window.TreatmentApiUrl || function (path) {
    const base = window.TreatmentConfig.apiBaseUrl.replace(/\/$/, "");
    const cleanPath = path.startsWith("/") ? path : "/" + path;
    return base + cleanPath;
  };

  console.log("Auth0 object:", window.auth0);

  // =========================================================
  // Auth0
  // =========================================================
  window.TreatmentAuthConfig = {
    domain: "newa-apps.auth0.com",
    clientId: "de7WU6GhM1OR5eDJ7YY4eb7q6LdK01SV",
    audience: "https://webguidelines2.psep.cce.cornell.edu/api",
    //redirectUri: "http://localhost:7144/admin/" //window.location.origin + window.location.pathname
    redirectUri: `${window.location.origin}/admin/`
  };

  window.TreatmentAuth = {
    client: null,
    user: null,
    initPromise: null,

    async init() {
      // If initialization has already started, reuse that same operation.
      if (this.initPromise) {
        return this.initPromise;
      }

      this.initPromise = (async () => {
        this.client = await auth0.createAuth0Client({
          domain: window.TreatmentAuthConfig.domain,
          clientId: window.TreatmentAuthConfig.clientId,
          authorizationParams: {
            audience: window.TreatmentAuthConfig.audience,
            redirect_uri: window.TreatmentAuthConfig.redirectUri
          },
          cacheLocation: "localstorage"
        });

        const params = new URLSearchParams(window.location.search);

        if (params.has("code") && params.has("state")) {
          const { appState } = await this.client.handleRedirectCallback();

          // Auth0 drops the #/... hash on the way back, so restore the page
          // the user was on (saved as appState.returnTo in login()). Only
          // same-origin targets are honoured; otherwise just strip ?code&state.
          let returnTo = window.location.pathname;
          try {
            const target = new URL(appState?.returnTo, window.location.href);
            if (target.origin === window.location.origin) {
              returnTo = target.pathname + target.search + target.hash;
            }
          } catch (_) {
            // Missing or malformed returnTo; fall back to the bare path.
          }

          window.history.replaceState({}, document.title, returnTo);
        }

        if (await this.client.isAuthenticated()) {
          this.user = await this.client.getUser();

          console.log("Logged in as:", this.user);
          console.log("Auth0 sub:", this.user?.sub);
          console.log("Email:", this.user?.email);
        }

        return this.client;
      })();

      try {
        return await this.initPromise;
      } catch (err) {
        // Allow another attempt if initialization genuinely failed.
        this.initPromise = null;
        throw err;
      }
    },

    async login() {
      await this.client.loginWithRedirect({
        appState: {
          returnTo: window.location.href
        },
        authorizationParams: {
          audience: window.TreatmentAuthConfig.audience,
          redirect_uri: window.TreatmentAuthConfig.redirectUri
        }
      });
    },

    async getTokenOrLogin() {
        // Always wait for the shared initialization operation to finish.
        await this.init();

        const isAuthenticated = await this.client.isAuthenticated();

      if (!isAuthenticated) {
        await this.login();
        return null;
      }

     try {
        return await this.client.getTokenSilently({
          authorizationParams: {
            audience: window.TreatmentAuthConfig.audience
          }
        });
      } catch (err) {
        const consentRequired =
          err?.error === "consent_required" ||
          err?.message === "Consent required";

        if (consentRequired) {
          console.warn(
            "[TreatmentAuth] Consent required. Redirecting to Auth0 for approval."
          );

          await this.client.loginWithRedirect({
            appState: {
              returnTo: window.location.href
            },
            authorizationParams: {
              audience: window.TreatmentAuthConfig.audience,
              redirect_uri: window.TreatmentAuthConfig.redirectUri,
              prompt: "consent"
            }
          });

          return null;
        }

        throw err;
      }
    },

    async authHeaders() {
      const token = await this.getTokenOrLogin();

      if (!token) {
        throw new Error("Login required.");
      }

      return {
        Authorization: `Bearer ${token}`
      };
    },

    /*
    async logout() {
      await this.client.logout({
        logoutParams: {
          returnTo: `${window.location.origin}/admin/`
        }
      });
    }
    */
    async logout() {
      /*
      if (!this.client) {
        await this.init();
      }
      */
      await this.init();

      await this.client.logout({
        logoutParams: {
          returnTo: `${window.location.origin}/admin/`
        }
      });
    }
  };

  window.TreatmentAuth.getDisplayName = function () {
      if (!this.user) {
          return "Unknown User";
      }

      return (
          this.user.name ||
          this.user.nickname ||
          this.user.email ||
          this.user.sub
      );
  };



  // =========================================================
  // MAIN PART
  // =========================================================
  const API_BASE_URL = window.TreatmentApiUrl("/api/Treatments/search");
  const GUIDELINE_OPTIONS_URL = window.TreatmentApiUrl("/api/Treatments/guideline-options");

  CMS.registerPreviewStyle("/assets/css/pesticide-table-editor.css");

  /*
  //Proven: Was working but was giving errors in Console.
  const shortcodeLinePattern =
    /^\s*\{\{(?:<|%)\s*pesticide-table\b[\s\S]*?(?:>|%)\}\}\s*$/m;
  */

  const shortcodeLinePattern =
    /^{{<\s*pesticide-table\b[^>]*>}}$/;
  

  let guidelineOptionsCache = null;
  let guidelineOptionsPromise = null;

  // Keyed by "guidelineId|pestId|siteId|siteTimingId|changedSince". Decap's preview pane
  // fully re-renders the markdown -> HTML tree on every keystroke, which
  // recreates the .pesticide-table-preview node from scratch (no
  // data-load-key). Without this cache we'd flash back to "Loading..." and
  // re-fetch on every single edit, which shrinks/regrows the preview and
  // is what was kicking the iframe's scroll position around.
  const pesticideTableRenderCache = new Map();

  async function fetchGuidelineOptions() {
    if (guidelineOptionsCache) {
      return guidelineOptionsCache;
    }

    if (guidelineOptionsPromise) {
      return guidelineOptionsPromise;
    }

    guidelineOptionsPromise = (async () => {
      console.log(
        "Fetching guideline options:",
        GUIDELINE_OPTIONS_URL
      );

      const authHeaders =
        await window.TreatmentAuth.authHeaders();

      const response = await fetch(GUIDELINE_OPTIONS_URL, {
        headers: {
          ...authHeaders
        }
      });

      if (!response.ok) {
        throw new Error(
          `Guideline options fetch failed: HTTP ${response.status}`
        );
      }

      guidelineOptionsCache = await response.json();

      console.log(
        "Guideline options JSON:",
        guidelineOptionsCache
      );

      return guidelineOptionsCache;
    })();

    try {
      return await guidelineOptionsPromise;
    } catch (err) {
      guidelineOptionsPromise = null;
      throw err;
    }
  }

  //Shared with pesticide-table-builder.js (the "Add Treatment for New Pest" pest picker) so it reuses this cache.
  window.TreatmentGuidelineOptions = fetchGuidelineOptions;

/*
  let guidelineOptionsCache = null;

  async function fetchGuidelineOptions() {
    if (guidelineOptionsCache) return guidelineOptionsCache;

    console.log("Fetching guideline options:", GUIDELINE_OPTIONS_URL);

    //const response = await fetch(GUIDELINE_OPTIONS_URL, { credentials: "omit" });

    const authHeaders = await window.TreatmentAuth.authHeaders();

    const response = await fetch(GUIDELINE_OPTIONS_URL, {
      headers: {
        ...authHeaders
      }
    });
    

    if (!response.ok) {
      throw new Error(`Guideline options fetch failed: HTTP ${response.status}`);
    }

    guidelineOptionsCache = await response.json();
    console.log("Guideline options JSON:", guidelineOptionsCache);

    return guidelineOptionsCache;
  }
*/
  

  function normalizeWidgetValue(value) {
    if (!value) return {};

    if (typeof value.toJS === "function") {
      return value.toJS();
    }

    return value;
  }

  function findGuideline(options, guidelineId) {
    return (options || []).find(
      g => String(g.guidelineId) === String(guidelineId)
    );
  }

  function makeOptionLabel(item, idField) {
    const id = item?.[idField] ?? "";
    const name = item?.name || "(No name)";
    return `${name} (${id})`;
  }

  // =========================================================
  // SEARCHABLE SELECT - a dropdown with a search box, used for the Pest list (can be hundreds long).
  // Props: options [{ value, label }], value, onChange(value), disabled, placeholder, searchPlaceholder
  // Search is "contains" on the label, and every typed word must match, so "looper",
  // "cabbage looper" and "595" (the id inside the parentheses) all work.
  // Keyboard: Up/Down to move, Enter to pick, Esc to close.
  // =========================================================
  const SearchableSelect = createClass({
    getInitialState() {
      return { open: false, query: "", activeIndex: 0 };
    },

    componentDidMount() {
      //Close when clicking anywhere outside the dropdown.
      this.handleDocumentMouseDown = e => {
        if (this.state.open && this.rootEl && !this.rootEl.contains(e.target)) {
          this.close(false);
        }
      };
      document.addEventListener("mousedown", this.handleDocumentMouseDown);
    },

    componentWillUnmount() {
      document.removeEventListener("mousedown", this.handleDocumentMouseDown);
    },

    getFiltered() {
      const options = this.props.options || [];
      const words = this.state.query.toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return options;

      return options.filter(o => {
        const label = String(o.label).toLowerCase();
        return words.every(w => label.includes(w));
      });
    },

    open() {
      if (this.props.disabled) return;
      const options = this.props.options || [];
      const selectedIndex = options.findIndex(o => String(o.value) === String(this.props.value));

      //Start on the current selection so it's highlighted and scrolled into view.
      this.setState({ open: true, query: "", activeIndex: Math.max(0, selectedIndex) }, () => {
        this.searchEl?.focus();
        this.scrollActiveIntoView();
      });
    },

    close(refocusButton) {
      this.setState({ open: false, query: "" });
      if (refocusButton) this.buttonEl?.focus();
    },

    toggle() {
      if (this.state.open) this.close(false);
      else this.open();
    },

    choose(option) {
      this.props.onChange(option ? String(option.value) : "");
      this.close(true);
    },

    scrollActiveIntoView() {
      this.listEl
        ?.querySelector(`[data-index="${this.state.activeIndex}"]`)
        ?.scrollIntoView({ block: "nearest" });
    },

    handleQueryChange(e) {
      this.setState({ query: e.target.value, activeIndex: 0 }, () => {
        if (this.listEl) this.listEl.scrollTop = 0;
      });
    },

    handleSearchKeyDown(e) {
      const filtered = this.getFiltered();

      if (e.key === "ArrowDown") {
        e.preventDefault();
        this.setState(
          { activeIndex: Math.min(filtered.length - 1, this.state.activeIndex + 1) },
          this.scrollActiveIntoView
        );
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.setState(
          { activeIndex: Math.max(0, this.state.activeIndex - 1) },
          this.scrollActiveIntoView
        );
      } else if (e.key === "Enter") {
        e.preventDefault();
        const option = filtered[this.state.activeIndex];
        if (option) this.choose(option);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      } else if (e.key === "Tab") {
        this.close(false);
      }
    },

    //Enter/Space already "click" the button; arrows open it too, like a native select.
    handleButtonKeyDown(e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.open();
      }
    },

    render() {
      const h = window.h || window.React.createElement;
      const options = this.props.options || [];
      const value = this.props.value || "";
      const disabled = !!this.props.disabled;
      const { open, query, activeIndex } = this.state;

      const selected = options.find(o => String(o.value) === String(value));
      const filtered = open ? this.getFiltered() : [];

      const buttonLabel = selected
        ? selected.label
        : (value ? `(${value})` : (this.props.placeholder || "-- Select --"));

      const children = [
        h("button", {
          key: "button",
          type: "button",
          ref: el => { this.buttonEl = el; },
          disabled,
          onClick: this.toggle,
          onKeyDown: this.handleButtonKeyDown,
          "aria-haspopup": "listbox",
          "aria-expanded": open ? "true" : "false",
          style: {
            width: "100%",
            padding: "8px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
            textAlign: "left",
            font: "inherit",
            color: selected ? "inherit" : "#555",
            background: disabled ? "#f3f3f3" : "#fff",
            border: "1px solid #c5c5c5",
            borderRadius: "4px",
            cursor: disabled ? "not-allowed" : "pointer",
            boxSizing: "border-box"
          }
        }, [
          h("span", {
            key: "label",
            style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }
          }, buttonLabel),
          h("span", {
            key: "arrow",
            "aria-hidden": "true",
            style: { fontSize: "10px", color: "#666", flexShrink: "0" }
          }, open ? "▲" : "▼")
        ])
      ];

      if (open) {
        children.push(
          h("div", {
            key: "panel",
            style: {
              position: "absolute",
              top: "calc(100% + 2px)",
              left: "0",
              right: "0",
              zIndex: "1000",
              background: "#fff",
              border: "1px solid #b5b5b5",
              borderRadius: "4px",
              boxShadow: "0 4px 14px rgba(0,0,0,0.15)"
            }
          }, [
            h("input", {
              key: "search",
              type: "text",
              ref: el => { this.searchEl = el; },
              value: query,
              onChange: this.handleQueryChange,
              onKeyDown: this.handleSearchKeyDown,
              placeholder: this.props.searchPlaceholder || "Type to search...",
              "aria-label": "Search",
              style: {
                width: "100%",
                padding: "8px",
                border: "none",
                borderBottom: "1px solid #ddd",
                outline: "none",
                font: "inherit",
                boxSizing: "border-box"
              }
            }),

            h("div", {
              key: "count",
              style: {
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "4px 8px",
                fontSize: "12px",
                color: "#666",
                borderBottom: "1px solid #eee"
              }
            }, [
              h("span", { key: "n" }, query
                ? `${filtered.length} of ${options.length} match`
                : `${options.length} total`),
              value
                ? h("button", {
                    key: "clear",
                    type: "button",
                    //mousedown (not click) so the pick happens before the outside-click check.
                    onMouseDown: e => { e.preventDefault(); this.choose(null); },
                    style: {
                      border: "none",
                      background: "none",
                      padding: "0",
                      color: "#005ea8",
                      textDecoration: "underline",
                      cursor: "pointer",
                      fontSize: "12px"
                    }
                  }, "Clear selection")
                : null
            ]),

            h("ul", {
              key: "list",
              role: "listbox",
              ref: el => { this.listEl = el; },
              style: {
                listStyle: "none",
                margin: "0",
                padding: "0",
                maxHeight: "280px",
                overflowY: "auto"
              }
            }, filtered.length
              ? filtered.map((o, i) => {
                  const isSelected = String(o.value) === String(value);
                  return h("li", {
                    key: o.value,
                    "data-index": i,
                    role: "option",
                    "aria-selected": isSelected ? "true" : "false",
                    onMouseDown: e => { e.preventDefault(); this.choose(o); },
                    onMouseEnter: () => {
                      if (this.state.activeIndex !== i) this.setState({ activeIndex: i });
                    },
                    style: {
                      padding: "6px 8px",
                      cursor: "pointer",
                      background: i === activeIndex ? "#e8f0fb" : "transparent",
                      fontWeight: isSelected ? "600" : "400"
                    }
                  }, o.label);
                })
              : [h("li", {
                  key: "none",
                  style: { padding: "8px", color: "#666", fontStyle: "italic" }
                }, "No matches")]
            )
          ])
        );
      }

      return h("div", {
        ref: el => { this.rootEl = el; },
        style: { position: "relative", flex: "1", minWidth: "0" }
      }, children);
    }
  });

  //Pest dropdown value for "All Pests". Stored in the shortcode as showAllPests="true" with pestId="".
  //The API (showAllPests=true) then returns every pest's treatments, and the table groups them by pest.
  //All Pests needs a Timing (the API does not enforce it), so the preview waits until one is picked.
  const ALL_PESTS_VALUE = "__all__";

  function isShowAllPests(value) {
    return String(value ?? "").toLowerCase() === "true";
  }

  const PesticideTableSelectorControl = createClass({
    getInitialState() {
      return {
        loading: true,
        error: "",
        options: []
      };
    },

    componentDidMount() {
      fetchGuidelineOptions()
        .then(options => {
          this.setState({
            loading: false,
            error: "",
            options: Array.isArray(options) ? options : []
          });
        })
        .catch(err => {
          console.error("Failed to load guideline options:", err);
          this.setState({
            loading: false,
            error: err?.message || String(err),
            options: []
          });
        });
    },

    updateValue(changes) {
      const current = normalizeWidgetValue(this.props.value);

      const next = {
        title: current.title || "",
        changedSince: current.changedSince || "",
        guidelineId: current.guidelineId || "",
        pestId: current.pestId || "",
        siteId: current.siteId || "",
        siteTimingId: current.siteTimingId || "",
        showAllPests: current.showAllPests || "",
        ...changes
      };

      this.props.onChange(next);
    },

    handleTitleChange(e) {
      this.updateValue({
        title: e.target.value
      });
    },

    handleChangedSinceChange(e) {
      this.updateValue({
        changedSince: e.target.value
      });
    },

    handleGuidelineChange(e) {
      const guidelineId = e.target.value;

      this.updateValue({
        guidelineId,
        pestId: "",
        siteId: "",
        siteTimingId: "",
        showAllPests: ""
      });
    },
    //Called by SearchableSelect with the picked pestId ("" when cleared, ALL_PESTS_VALUE for All Pests).
    handlePestChange(pestId) {
      if (pestId === ALL_PESTS_VALUE) {
        this.updateValue({
          pestId: "",
          showAllPests: "true"
        });
        return;
      }

      this.updateValue({
        pestId,
        showAllPests: ""
      });
    },

    //Timings belong to a site, so changing the site clears the timing.
    handleSiteChange(e) {
      this.updateValue({
        siteId: e.target.value,
        siteTimingId: ""
      });
    },

    //SiteTiming - Optional. Blank means "all timings".
    handleSiteTimingChange(e) {
      this.updateValue({
        siteTimingId: e.target.value
      });
    },

    render() {
      const h = window.h || window.React.createElement;
      const value = normalizeWidgetValue(this.props.value);

      const title = value.title || "";
      const changedSince = value.changedSince || "";

      const guidelineId = value.guidelineId || "";
      const pestId = value.pestId || "";
      const siteId = value.siteId || "";
      const siteTimingId = value.siteTimingId || "";
      const showAllPests = isShowAllPests(value.showAllPests);
      const missingTimingForAllPests = showAllPests && !siteTimingId;

      const selectedGuideline = findGuideline(this.state.options, guidelineId);
      const pestOptions = selectedGuideline?.pests || [];
      const siteOptions = selectedGuideline?.sites || [];

      const selectedSite = siteOptions.find(s => String(s.siteId) === String(siteId));
      const siteTimingOptions = [...(selectedSite?.siteTimings || [])].sort(
        (a, b) => Number(a?.timingOrder ?? 9999) - Number(b?.timingOrder ?? 9999)
      );

      const fieldStyle = {
        marginBottom: "12px"
      };

      const labelStyle = {
        display: "block",
        fontWeight: "600",
        marginBottom: "4px"
      };

      const selectStyle = {
        width: "100%",
        padding: "8px"
      };

      if (this.state.loading) {
        return h("div", null, "Loading guideline options...");
      }

      if (this.state.error) {
        return h("div", { style: { color: "#b00020" } }, [
          h("strong", { key: "title" }, "Could not load guideline options."),
          h("div", { key: "msg" }, this.state.error)
        ]);
      }

      
      return h("div", {
        style: {
          border: "1px solid #d6d6d6",
          borderRadius: "4px",
          padding: "16px",
          background: "#fff",
          marginBottom: "16px"
        }
      }, [

        // =====================================================
        // TABLE TITLE
        // =====================================================
        h("div", {
          key: "title",
          style: {
            marginBottom: "14px"
          }
        }, [
          h("label", {
            style: {
              display: "block",
              fontWeight: "600",
              marginBottom: "4px"
            }
          }, "Table Title"),

          h("input", {
            type: "text",
            value: title,
            onChange: this.handleTitleChange,
            placeholder: "Enter the table title",
            style: {
              width: "100%",
              padding: "8px",
              border: "1px solid #c5c5c5",
              borderRadius: "4px",
              background: "#fff",
              boxSizing: "border-box"
            }
          })
        ]),

        // =====================================================
        // GUIDELINE + SHOW CHANGES SINCE
        // =====================================================
        h("div", {
          key: "guidelineRow",
          style: {
            display: "flex",
            alignItems: "center",
            gap: "12px",
            marginBottom: "10px"
          }
        }, [

          h("label", {
            style: {
              width: "85px",
              flexShrink: "0",
              fontWeight: "600"
            }
          }, "Guideline"),

          h(
            "select",
            {
              value: guidelineId,
              onChange: this.handleGuidelineChange,
              style: {
                flex: "1 1 auto",
                minWidth: "180px",
                padding: "8px"
              }
            },
            [
              h("option", {
                key: "",
                value: ""
              }, "-- Select Guideline --"),

              ...this.state.options.map(g =>
                h(
                  "option",
                  {
                    key: g.guidelineId,
                    value: String(g.guidelineId)
                  },
                  `${g.name || g.shortName || "Unnamed Guideline"} (${g.guidelineId})`
                )
              )
            ]
          ),

          h("label", {
            style: {
              flexShrink: "0",
              fontWeight: "600",
              marginLeft: "4px"
            }
          }, "Show Changes Since"),

          h("input", {
            type: "date",
            value: changedSince,
            onChange: this.handleChangedSinceChange,
            style: {
              width: "155px",
              flexShrink: "0",
              padding: "8px",
              border: "1px solid #c5c5c5",
              borderRadius: "4px",
              background: "#fff",
              boxSizing: "border-box"
            }
          })
        ]),

        // =====================================================
        // SITE / CROP
        // =====================================================
        h("div", {
          key: "siteRow",
          style: {
            display: "flex",
            alignItems: "center",
            gap: "12px",
            marginBottom: "10px"
          }
        }, [

          h("label", {
            style: {
              width: "85px",
              flexShrink: "0",
              fontWeight: "600"
            }
          }, "Site / Crop"),

          h(
            "select",
            {
              value: siteId,
              onChange: this.handleSiteChange,
              disabled: !guidelineId,
              style: {
                flex: "1",
                minWidth: "0",
                padding: "8px"
              }
            },
            [
              h("option", {
                key: "",
                value: ""
              }, "-- Select Site / Crop --"),

              ...siteOptions.map(s =>
                h(
                  "option",
                  {
                    key: s.siteId,
                    value: String(s.siteId)
                  },
                  makeOptionLabel(s, "siteId")
                )
              )
            ]
          ),

          // =====================================================
          // TIMING (optional)
          // =====================================================
          h("label", {
            key: "siteTimingLabel",
            style: {
              flexShrink: "0",
              fontWeight: "600",
              marginLeft: "4px"
            }
          }, "Timing"),

          h(
            "select",
            {
              key: "siteTimingSelect",
              value: siteTimingId,
              onChange: this.handleSiteTimingChange,
              disabled: !siteId || !siteTimingOptions.length,
              "aria-invalid": missingTimingForAllPests ? "true" : "false",
              style: {
                width: "155px",
                flexShrink: "0",
                padding: "8px",
                ...(missingTimingForAllPests ? { outline: "2px solid #b00020" } : {})
              }
            },
            [
              h("option", {
                key: "",
                value: ""
              }, siteId && !siteTimingOptions.length
                ? "-- No Timings --"
                //All Pests requires a timing, so a blank timing is not "All Timings" there.
                : (showAllPests ? "-- Select Timing --" : "-- All Timings --")),

              ...siteTimingOptions.map(t =>
                h(
                  "option",
                  {
                    key: t.siteTimingId,
                    value: String(t.siteTimingId)
                  },
                  makeOptionLabel(t, "siteTimingId")
                )
              )
            ]
          )
        ]),

        // =====================================================
        // PEST
        // =====================================================
        h("div", {
          key: "pestRow",
          style: {
            display: "flex",
            alignItems: "center",
            gap: "12px"
          }
        }, [

          h("label", {
            style: {
              width: "85px",
              flexShrink: "0",
              fontWeight: "600"
            }
          }, "Pest"),

          //Searchable - a guideline can have hundreds of pests.
          h(SearchableSelect, {
            key: "pestSelect",
            value: showAllPests ? ALL_PESTS_VALUE : pestId,
            onChange: this.handlePestChange,
            disabled: !guidelineId,
            placeholder: "-- Select Pest --",
            searchPlaceholder: "Search by name or ID (e.g. looper, 595)",
            options: [
              //First so it is always easy to find; the table groups treatments under each pest's name.
              { value: ALL_PESTS_VALUE, label: "All Pests (grouped by pest)" },
              ...pestOptions.map(p => ({
                value: String(p.pestId),
                label: makeOptionLabel(p, "pestId")
              }))
            ]
          })
        ]),

        missingTimingForAllPests
          ? h("div", {
              key: "allPestsTimingWarning",
              role: "alert",
              style: {
                marginTop: "10px",
                padding: "8px 10px",
                border: "1px solid #e0a3ad",
                borderRadius: "4px",
                background: "#fdecee",
                color: "#b00020",
                fontSize: "13px"
              }
            }, "All Pests needs a Timing. Pick one above - the table will not load until you do.")
          : null
      ]);


    }
  });

  const ChangedSinceControl = createClass({
    handleChange(e) {
      this.props.onChange(e.target.value);
    },

    render() {
      const h = window.h || window.React.createElement;
      const value = this.props.value || "";

      const fieldStyle = {
        marginBottom: "12px"
      };

      const labelStyle = {
        display: "block",
        fontWeight: "600",
        marginBottom: "4px"
      };

      return h("div", {
        style: {
          border: "1px solid #d6d6d6",
          borderRadius: "4px",
          padding: "16px",
          background: "#fff"
        }
      }, [
        h("div", { key: "changedSince", style: fieldStyle }, [
          h("label", { style: labelStyle }, "Show Changes Since"),
          h("input", {
            type: "date",
            value: value,
            onChange: this.handleChange,
            style: {
              width: "180px",
              padding: "8px",
              border: "1px solid #c5c5c5",
              borderRadius: "4px",
              background: "#fff",
              boxSizing: "border-box"
            }
          })
        ])
      ]);
    }
  });

  const PesticideTableSelectorPreview = createClass({
  render() {
    const h = window.h || window.React.createElement;
    const value = normalizeWidgetValue(this.props.value);

    const guidelineId = value.guidelineId || "";
    const pestId = value.pestId || "";
    const siteId = value.siteId || "";
    const siteTimingId = value.siteTimingId || "";
    const pestText = isShowAllPests(value.showAllPests) ? "All" : (pestId || "-");

    return h(
      "div",
      null,
      `Guideline: ${guidelineId || "-"}, Pest: ${pestText}, Site: ${siteId || "-"}, Timing: ${siteTimingId || "-"}`
    );
  }
});

  const ChangedSincePreview = createClass({
    render() {
      const h = window.h || window.React.createElement;
      const value = this.props.value || "";

      return h(
        "span",
        null,
        value
          ? `Show changes since ${value}`
          : "No change date selected"
      );
    }
  });

  CMS.registerWidget(
    "pesticide_table_selector",
    PesticideTableSelectorControl,
    PesticideTableSelectorPreview
  );

  CMS.registerWidget(
    "changed_since_selector",
    ChangedSinceControl,
    ChangedSincePreview
  );

  /*
  CMS.registerWidget("pesticide_table_selector", PesticideTableSelectorControl);

  CMS.registerWidget("changed_since_selector", ChangedSinceControl);
  */
  CMS.registerEditorComponent({
    id: "pesticide-table",
    label: "Treatment Table (DB)",

    fields: [
      {
        name: "tableSelector",
        label: "Treatment Table Options",
        widget: "pesticide_table_selector",
        required: true
      }
    ],

    pattern: shortcodeLinePattern,

    fromBlock: (match) => {
      const block = match?.[0] || "";

      const getAttr = (name) => {
        const m = block.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"));
        return m ? m[1] : "";
      };

      return {
        tableSelector: {
          title: getAttr("title"),
          changedSince: getAttr("changedSince"),
          guidelineId: getAttr("guidelineId"),
          pestId: getAttr("pestId"),
          siteId: getAttr("siteId"),
          siteTimingId: getAttr("siteTimingId"),
          showAllPests: isShowAllPests(getAttr("showAllPests")) ? "true" : ""
        }
      };
    },

    toBlock: (data) => {
      const selector = normalizeWidgetValue(data.tableSelector);

      const t = String(selector.title || "").trim();
      const g = String(selector.guidelineId || "").trim();
      const p = String(selector.pestId || "").trim();
      const s = String(selector.siteId || "").trim();
      const st = String(selector.siteTimingId || "").trim();
      const d = String(selector.changedSince || "").trim();
      const all = isShowAllPests(selector.showAllPests);

      //siteTimingId is optional, so it is only written when one is selected.
      const timingAttr = st ? ` siteTimingId="${st}"` : "";
      //showAllPests is only written when "All Pests" is picked (pestId is then blank).
      const allPestsAttr = all ? ` showAllPests="true"` : "";

      return `{{< pesticide-table title="${escapeShortcodeAttribute(t)}" guidelineId="${g}" pestId="${all ? "" : p}" siteId="${s}"${timingAttr}${allPestsAttr} changedSince="${d}" >}}`;
    },

    toPreview: (data) => {
      console.log("pesticide-table toPreview data:", data);

      const selector = normalizeWidgetValue(data.tableSelector);

      const t = String(selector.title || "").trim();
      const g = String(selector.guidelineId || "").trim();
      const p = String(selector.pestId || "").trim();
      const s = String(selector.siteId || "").trim();
      const st = String(selector.siteTimingId || "").trim();
      const d = String(selector.changedSince || "").trim();
      const all = isShowAllPests(selector.showAllPests);

      //data-show-all-pests is also read by pesticide-table-builder.js (reload + grouping by pest).
      return `
        <div class="pesticide-table-preview"
            data-table-title="${escapeHtml(t)}"
            data-guideline-id="${escapeHtml(g)}"
            data-pest-id="${escapeHtml(all ? "" : p)}"
            data-site-id="${escapeHtml(s)}"
            data-site-timing-id="${escapeHtml(st)}"
            data-show-all-pests="${all ? "true" : ""}"
            data-changed-since="${escapeHtml(d)}">
          Loading pesticide table...
        </div>
      `;
    }
  });

  //"Page Break" button: writes Quarto's built-in {{< pagebreak >}} on its own line.
  //Starts a new page in the PDF and shows nothing on the website. Used in the
  //covers (covers/front-cover.qmd, covers/back-cover.qmd) to split the two printed sides.
  CMS.registerEditorComponent({
    id: "pagebreak",
    label: "Page Break",
    fields: [],
    pattern: /^{{<\s*pagebreak\s*>}}$/,
    fromBlock: () => ({}),
    toBlock: () => "{{< pagebreak >}}",
    toPreview: () => `
      <div style="margin:1.5em 0;border-top:2px dashed #999;text-align:center;line-height:0;">
        <span style="background:#fff;padding:0 8px;color:#777;font-size:12px;">Page break (PDF only)</span>
      </div>
    `
  });

  startPreviewHydrationLoop();

  function startPreviewHydrationLoop() {
    setInterval(async () => {
      const previewDoc = getPreviewDocument();
      if (!previewDoc) return;
      await hydrateAllPesticideTables(previewDoc);
    }, 800);
  }

  function getPreviewDocument() {
    const iframe =
      document.querySelector("iframe[class*='PreviewPaneFrame']") ||
      document.querySelector("iframe[title*='Preview']") ||
      document.querySelector("iframe");

    return iframe?.contentDocument || null;
  }

  // Order inside a .pesticide-table-preview node: editor bar, title, table wrapper.
  // The title goes right before the table so it sits under the editor bar, like the published page.
  function placeTreatmentTableTitle(node, titleHtml) {
    if (!titleHtml) return;
    const wrapper = node.querySelector(":scope > .pesticide-table-wrapper");
    if (wrapper) {
      wrapper.insertAdjacentHTML("beforebegin", titleHtml);
    } else {
      node.insertAdjacentHTML("afterbegin", titleHtml);
    }
  }

  async function hydrateAllPesticideTables(previewDoc) {

    const nodes = previewDoc.querySelectorAll(".pesticide-table-preview");
    //console.log("Pesticide preview nodes found:", nodes.length);
    if (!nodes.length) return;

    for (const node of nodes) {
      const tableTitle = node.getAttribute("data-table-title") || "";
      const guidelineId = node.getAttribute("data-guideline-id") || "";
      const pestId = node.getAttribute("data-pest-id") || "";
      const siteId = node.getAttribute("data-site-id") || "";
      const siteTimingId = node.getAttribute("data-site-timing-id") || "";
      const changedSince = node.getAttribute("data-changed-since") || "";
      const showAllPests = isShowAllPests(node.getAttribute("data-show-all-pests"));

      const loadKey = `${guidelineId}|${showAllPests ? "all" : pestId}|${siteId}|${siteTimingId}|${changedSince}`;

      // The title is not part of loadKey/the cache, so it is always rendered from the current value.
      const titleHtml = tableTitle
        ? `<div class="treatment-table-title">${escapeHtml(tableTitle)}</div>`
        : "";

      if (node.getAttribute("data-load-key") === loadKey) {
        if (node.getAttribute("data-rendered-title") !== tableTitle) {
          node.querySelector(":scope > .treatment-table-title")?.remove();
          placeTreatmentTableTitle(node, titleHtml);
          node.setAttribute("data-rendered-title", tableTitle);
        }
        continue;
      }

      //I might End up removing the this block.
      // Do not refresh the table while the user is actively editing it.
      if (node.querySelector(".is-editing")) {
        continue;
      }

      const cached = pesticideTableRenderCache.get(loadKey);

      if (cached) {
        // Restore instantly instead of re-fetching. This is what a plain
        // markdown/text edit hits every time: the preview pane rebuilt this
        // node from scratch, but the underlying table data hasn't changed.
        node.setAttribute("data-load-key", loadKey);
        node.__pesticideRows = cached.rows;
        node.__changedSince = changedSince;
        node.__pesticideJson = cached.json;
        node.innerHTML = cached.html;
        placeTreatmentTableTitle(node, titleHtml);
        node.setAttribute("data-rendered-title", tableTitle);
        window.PesticideTableBuilder.wireTableEvents(node);
        continue;
      }

      node.setAttribute("data-load-key", loadKey);

      //All Pests without a Timing would pull every treatment for the site, so wait for a Timing.
      //Not cached - picking a Timing changes the loadKey and loads the table.
      if (showAllPests && !siteTimingId) {
        node.innerHTML = `
          <div style="padding:10px 12px; border:1px solid #e0a3ad; border-radius:4px; background:#fdecee; color:#b00020;">
            <strong>All Pests needs a Timing.</strong> Pick a Timing in the Treatment Table options to load this table.
          </div>
        `;
        continue;
      }

      try {
        const url = new URL(API_BASE_URL);
        url.searchParams.set("guidelineId", guidelineId);

        if (showAllPests) {
          url.searchParams.set("showAllPests", "true");
        } else {
          url.searchParams.set("pestId", pestId);
        }

        url.searchParams.set("siteId", siteId);

        //Optional - only sent when a timing is selected.
        if (siteTimingId) {
          url.searchParams.set("siteTimingId", siteTimingId);
        }

        if (changedSince) {
          url.searchParams.set("changedSince", changedSince);
        }

        console.log("Fetching pesticide JSON:", url.toString());

        //const res = await fetch(url.toString(), { credentials: "omit" });
        
        const authHeaders = await window.TreatmentAuth.authHeaders();

        const res = await fetch(url.toString(), {
          headers: {
            ...authHeaders
          }
        });
        
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const json = await res.json();
        console.log("Pesticide JSON:", json);

        node.__pesticideRows = window.PesticideTableBuilder.buildRows(json);
        node.__changedSince = changedSince;
        node.__pesticideJson = json;

        const html = window.PesticideTableBuilder.renderTable(json, {
          changedSince: changedSince,
          groupByPest: showAllPests
        });
        node.innerHTML = html;
        placeTreatmentTableTitle(node, titleHtml);
        node.setAttribute("data-rendered-title", tableTitle);

        window.PesticideTableBuilder.wireTableEvents(node);

        pesticideTableRenderCache.set(loadKey, {
          html,
          json,
          rows: node.__pesticideRows
        });

        console.log("Pesticide table events wired");
      } catch (err) {
        console.error("Pesticide preview failed:", err);
        node.removeAttribute("data-load-key");

        node.innerHTML = `
          <div><strong>Preview failed.</strong></div>
          <div>GuidelineId: ${escapeHtml(guidelineId)}</div>
          <div>PestId: ${escapeHtml(pestId)}</div>
          <div>SiteId: ${escapeHtml(siteId)}</div>
          <div style="margin-top:0.5rem; color:#b00020;">
            ${escapeHtml(err?.message || String(err))}
          </div>
        `;
      }
    }
  }

  function escapeShortcodeAttribute(value) {
    return String(value ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"');
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
})();

