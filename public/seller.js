// ============================================================
// Seller Journey (/seller) — Dec 2 2026, Miguel's order.
// Roadmap: data-website-roadmap §3.2 + §5.1–§5.6.
// One signed-in SPA: Dashboard, Application, Data Details (5 steps,
// save-as-you-go), Agreement, Connect Tools, Extraction, Payout,
// My Paperwork. Auth is the customer cookie (dp_customer).
// All user data is rendered with textContent / DOM nodes — never
// innerHTML with unescaped data. Bilingual EN/ES following the
// login page's approach (?lang=, then dp.lang, then browser),
// with site copy for the brand tagline read from /i18n.js (T).
// ============================================================
(function () {
  "use strict";

  /* ---------------- i18n ---------------- */
  var params = new URLSearchParams(location.search);
  var lang = params.get("lang") || localStorage.getItem("dp.lang") || ((navigator.language || "en").indexOf("es") === 0 ? "es" : "en");
  if (lang !== "es") lang = "en";

  var S = {
    en: {
      tagFallback: "Your data is your legacy",
      dashboard: "Dashboard", referrals: "Referrals", paperwork: "My Paperwork", support: "Support", logout: "Log out",
      loading: "Loading your seller file…",
      signinT: "Sign in to your seller account",
      signinS: "This area is for signed-in sellers. Sign in with your DATA Patrimonio customer account and you will land on your pipeline dashboard.",
      signinBtn: "Sign in →",
      loadErr: "We couldn't load your seller file. Check your connection and try again.",
      retry: "Try again",
      stageNames: { application: "Application", data_details: "Data Details", agreement: "Agreement", connect: "Connect Tools", extraction: "Extraction", payout: "Payout" },
      stateDone: "Done", stateCurrent: "Current", stateBlocked: "Blocked", stateLocked: "Locked",
      lockedReason: "Complete the earlier stages to unlock this stage.",
      dashT: "Your seller dashboard",
      whereAmI: "Where am I", nextStep: "Your next step", waitingOn: "What DATA is waiting on",
      waitingYou: "Waiting on you: ",
      waitingData: "Waiting on DATA — our team is working on this stage. We email you from hola@dataismoney.ai when it moves.",
      waitingNone: "Nothing right now.",
      continueBtn: "Continue →", viewBtn: "View →", startBtn: "Start →",
      ddPercent: function (p) { return "Data Details is " + p + "% complete."; },
      reviewStarted: "Review has started. Our team is reviewing your Data Details — we email you from hola@dataismoney.ai when there is news.",
      save: "Save", saveContinue: "Save & continue →", back: "← Back", edit: "Edit",
      savedOk: "Saved.",
      appT: "Stage 1 — Application",
      appS: "Tell us about your company once. These answers carry through every later stage — you will not be asked for them again.",
      appSubmit: "Submit application →",
      ddT: "Stage 2 — Data Details",
      ddS: "Five steps, about 10 minutes. Every step saves as you go — leave and come back, and you resume exactly where you stopped.",
      ddSteps: ["Company", "Data sources", "Legal", "Listing", "Review & send"],
      ddStepDone: "Saved ✓",
      agrT: "Stage 3 — Agreement",
      agrS: "Read each document in full before accepting. You can copy or download a copy first. A copy of every accepted document lands in My Paperwork.",
      draftBanner: "DRAFT — pending final legal review. Not yet in effect.",
      agrPending: "Your agreement will appear here once it is issued.",
      copyBtn: "Copy text", downloadBtn: "Download (.txt)", copied: "Copied.",
      version: "Version", optionalDoc: "Optional", requiredDoc: "Required — this agreement unlocks Connect Tools",
      signerName: "Signer name", signerTitle: "Signer title",
      acceptBtn: "I have read and accept this document",
      acceptedBy: function (by, at, v) { return "Accepted by " + by + " on " + at + " (version " + v + ")."; },
      toConnect: "Continue to Connect Tools →",
      conT: "Stage 4 — Connect Tools",
      conS: "Connect each tool so DATA's team can extract the data you described. You confirm every connection live with our team — nothing is read before that call.",
      conLockedT: "Connect Tools is locked",
      conLockedS: "Connections open once the DATA Purchase Agreement is accepted. The Mutual NDA alone does not unlock this stage.",
      toAgreement: "Go to the Agreement →",
      connectBtn: "Request connection",
      connected: "Connected", notConnected: "Not connected", pendingTeam: "Connection requested",
      pendingTeamNote: "Connection requested — our team completes the secure connection with you. Nothing is read until you confirm on the call.",
      conReads: {
        "Google Calendar": "We read: calendar events you counted in Data Details.",
        "Gmail": "We read: the mailboxes you counted in Data Details.",
        "Google Drive": "We read: the files you counted in Data Details.",
        "Zoom": "We read: your Zoom cloud recordings."
      },
      conCount: function (a, b) { return a + " of " + b + " tools connected or requested."; },
      toExtraction: "Continue to Extraction →",
      extT: "Stage 5 — Extraction",
      extS: "DATA's team handles the export. This page shows what has been exported, what is being verified against your Data Details, and what happens next. Personal and sensitive information is removed or protected before anything is offered to buyers.",
      extEmpty: "Not started yet. Extraction begins after your tools are connected.",
      payT: "Stage 6 — Payout",
      payS: "Payment follows the quality gate: your reps and signed manifest, sample verification, then buyer approval — in that order.",
      payBankNote: "Banking and tax details are collected securely at this stage only. Our team will request these securely when your payout is ready — never enter them anywhere else.",
      amountEstimate: "Estimate", amountConfirmed: "Confirmed",
      toPaperwork: "View My Paperwork →",
      papT: "My Paperwork",
      papS: "Every document on your file: what you accepted, which version, and when.",
      papEmpty: "No documents yet. Accepted agreements and payout receipts will appear here.",
      docKind: "Type", docTitle: "Document", docVersion: "Version", docDate: "Date",
      toDashboard: "Back to Dashboard →",
      genericErr: "Something went wrong. Try again."
    },
    es: {
      tagFallback: "Tus datos son patrimonio",
      dashboard: "Panel", referrals: "Referidos", paperwork: "Mis documentos", support: "Soporte", logout: "Salir",
      loading: "Cargando tu expediente de vendedor…",
      signinT: "Entra a tu cuenta de vendedor",
      signinS: "Esta área es para vendedores que ya entraron. Entra con tu cuenta de cliente de DATA Patrimonio y llegarás a tu panel del proceso.",
      signinBtn: "Entrar →",
      loadErr: "No pudimos cargar tu expediente. Revisa tu conexión e intenta de nuevo.",
      retry: "Intentar de nuevo",
      stageNames: { application: "Solicitud", data_details: "Detalles de datos", agreement: "Acuerdo", connect: "Conectar herramientas", extraction: "Extracción", payout: "Pago" },
      stateDone: "Listo", stateCurrent: "Actual", stateBlocked: "Bloqueado", stateLocked: "Cerrado",
      lockedReason: "Completa las etapas anteriores para abrir esta etapa.",
      dashT: "Tu panel de vendedor",
      whereAmI: "Dónde estoy", nextStep: "Tu siguiente paso", waitingOn: "Qué está esperando DATA",
      waitingYou: "Esperando por ti: ",
      waitingData: "Esperando a DATA — nuestro equipo está trabajando en esta etapa. Te escribimos desde hola@dataismoney.ai cuando avance.",
      waitingNone: "Nada por ahora.",
      continueBtn: "Continuar →", viewBtn: "Ver →", startBtn: "Empezar →",
      ddPercent: function (p) { return "Detalles de datos está al " + p + "%."; },
      reviewStarted: "La revisión ya empezó. Nuestro equipo está revisando tus Detalles de datos — te escribimos desde hola@dataismoney.ai cuando haya novedades.",
      save: "Guardar", saveContinue: "Guardar y continuar →", back: "← Atrás", edit: "Editar",
      savedOk: "Guardado.",
      appT: "Etapa 1 — Solicitud",
      appS: "Cuéntanos de tu empresa una sola vez. Estas respuestas siguen contigo en cada etapa — no te las pediremos otra vez.",
      appSubmit: "Enviar solicitud →",
      ddT: "Etapa 2 — Detalles de datos",
      ddS: "Cinco pasos, unos 10 minutos. Cada paso se guarda al avanzar — sal y vuelve, y sigues exactamente donde ibas.",
      ddSteps: ["Empresa", "Fuentes de datos", "Legal", "Publicación", "Revisar y enviar"],
      ddStepDone: "Guardado ✓",
      agrT: "Etapa 3 — Acuerdo",
      agrS: "Lee cada documento completo antes de aceptar. Puedes copiarlo o descargarlo primero. Una copia de cada documento aceptado queda en Mis documentos.",
      draftBanner: "BORRADOR — pendiente de revisión legal final. Todavía no está en vigor.",
      agrPending: "Su acuerdo aparecerá aquí una vez que sea emitido.",
      copyBtn: "Copiar texto", downloadBtn: "Descargar (.txt)", copied: "Copiado.",
      version: "Versión", optionalDoc: "Opcional", requiredDoc: "Obligatorio — este acuerdo abre Conectar herramientas",
      signerName: "Nombre de quien firma", signerTitle: "Cargo de quien firma",
      acceptBtn: "Leí y acepto este documento",
      acceptedBy: function (by, at, v) { return "Aceptado por " + by + " el " + at + " (versión " + v + ")."; },
      toConnect: "Continuar a Conectar herramientas →",
      conT: "Etapa 4 — Conectar herramientas",
      conS: "Conecta cada herramienta para que el equipo de DATA extraiga los datos que describiste. Confirmas cada conexión en vivo con nuestro equipo — nada se lee antes de esa llamada.",
      conLockedT: "Conectar herramientas está cerrado",
      conLockedS: "Las conexiones se abren cuando se acepta el Acuerdo de Compra de DATA. La NDA mutua por sí sola no abre esta etapa.",
      toAgreement: "Ir al Acuerdo →",
      connectBtn: "Solicitar conexión",
      connected: "Conectado", notConnected: "Sin conectar", pendingTeam: "Conexión solicitada",
      pendingTeamNote: "Conexión solicitada — nuestro equipo completa la conexión segura contigo. Nada se lee hasta que lo confirmes en la llamada.",
      conReads: {
        "Google Calendar": "Leemos: los eventos de calendario que contaste en Detalles de datos.",
        "Gmail": "Leemos: los buzones que contaste en Detalles de datos.",
        "Google Drive": "Leemos: los archivos que contaste en Detalles de datos.",
        "Zoom": "Leemos: tus grabaciones en la nube de Zoom."
      },
      conCount: function (a, b) { return a + " de " + b + " herramientas conectadas o solicitadas."; },
      toExtraction: "Continuar a Extracción →",
      extT: "Etapa 5 — Extracción",
      extS: "El equipo de DATA se encarga de la exportación. Esta página muestra qué se exportó, qué se está verificando contra tus Detalles de datos y qué sigue. La información personal y sensible se quita o se protege antes de ofrecer nada a compradores.",
      extEmpty: "Todavía no empieza. La extracción empieza después de conectar tus herramientas.",
      payT: "Etapa 6 — Pago",
      payS: "El pago sigue la puerta de calidad: tus declaraciones y manifiesto firmado, verificación de la muestra y después aprobación del comprador — en ese orden.",
      payBankNote: "Los datos bancarios y fiscales se recogen de forma segura solo en esta etapa. Nuestro equipo te los pedirá de forma segura cuando tu pago esté listo — nunca los escribas en ningún otro lugar.",
      amountEstimate: "Estimado", amountConfirmed: "Confirmado",
      toPaperwork: "Ver Mis documentos →",
      papT: "Mis documentos",
      papS: "Cada documento de tu expediente: qué aceptaste, qué versión y cuándo.",
      papEmpty: "Sin documentos todavía. Los acuerdos aceptados y los comprobantes de pago aparecerán aquí.",
      docKind: "Tipo", docTitle: "Documento", docVersion: "Versión", docDate: "Fecha",
      toDashboard: "Volver al Panel →",
      genericErr: "Algo salió mal. Intenta de nuevo."
    }
  };
  var t = function () { return S[lang] || S.en; };

  /* ---------------- tiny DOM helpers (no innerHTML with data) ---------------- */
  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }
  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function btn(label, cls, onClick) {
    var b = h("button", "btn " + (cls || ""), label);
    b.type = "button";
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }
  function linkBtn(label, cls, href) {
    var a = h("a", "btn " + (cls || ""), label);
    a.href = href;
    return a;
  }
  function msg(el, text, ok) {
    el.textContent = text || "";
    el.className = ok ? "okmsg" : "err";
  }

  async function api(method, url, body) {
    var r = await fetch(url, {
      method: method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var e = new Error(j.error || ("HTTP " + r.status));
      e.status = r.status; e.reason = j.reason; e.payload = j;
      throw e;
    }
    return j;
  }

  /* ---------------- state ---------------- */
  var P = null;              // pipeline payload
  var AGREEMENT = null;      // /api/seller/agreement cache
  var DOCS = null;           // /api/seller/documents cache
  var ddStep = 1;
  var customTools = [];      // step-2 custom rows being edited

  var STAGE_ROUTES = { application: "#/application", data_details: "#/data-details", agreement: "#/agreement", connect: "#/connect", extraction: "#/extraction", payout: "#/payout" };
  var STAGE_ORDER = ["application", "data_details", "agreement", "connect", "extraction", "payout"];

  function stages() { return (P && P.stages) || []; }
  function stageByKey(key) {
    var list = stages();
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return null;
  }
  function stageLabel(st) {
    if (!st) return "";
    return st.label || (t().stageNames[st.key] || st.key);
  }
  function stateLabel(state) {
    return { done: t().stateDone, current: t().stateCurrent, blocked: t().stateBlocked, locked: t().stateLocked }[state] || state || "";
  }
  function currentStage() {
    var list = stages(), i;
    for (i = 0; i < list.length; i++) if (list[i].state === "current" || list[i].state === "blocked") return list[i];
    for (i = list.length - 1; i >= 0; i--) if (list[i].state === "done") return list[i];
    return list[0] || null;
  }
  function isAccepted(obj) {
    if (!obj) return false;
    if (obj.accepted) return true;
    if (obj.accepted_at || obj.acceptedAt) return true;
    return obj.state === "accepted" || obj.state === "signed" || obj.status === "accepted" || obj.status === "signed";
  }
  function purchaseAccepted() {
    if (!P || !P.agreement) return false;
    return isAccepted(P.agreement.purchase);
  }
  function ddData() { return (P && P.dataDetails) || { steps: {}, percent: 0, sent: false }; }
  function ddStepData(n) {
    var steps = ddData().steps || {};
    return steps[n] || steps[String(n)] || {};
  }
  function fmtDate(v) {
    if (!v) return "";
    var d = new Date(v);
    return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString(lang === "es" ? "es" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  }
  function fmtVal(v) {
    if (v == null || v === "") return "—";
    if (Array.isArray(v)) return v.join(", ") || "—";
    if (typeof v === "boolean") return v ? "Yes" : "No";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }

  /* ---------------- chrome: nav, pipeline bar ---------------- */
  function paintChrome() {
    document.documentElement.lang = lang;
    var tag = (window.T && T[lang] && T[lang].tag) || t().tagFallback;
    $("tagline").textContent = tag;
    $("langEn").setAttribute("aria-pressed", lang === "en" ? "true" : "false");
    $("langEs").setAttribute("aria-pressed", lang === "es" ? "true" : "false");
    var nav = $("mainNav");
    clear(nav);
    var items = [
      ["#/dashboard", t().dashboard, "dashboard"],
      ["/affiliate", t().referrals, "referrals"],
      ["#/paperwork", t().paperwork, "paperwork"],
      ["/#contacto", t().support, "support"]
    ];
    var route = currentRoute();
    items.forEach(function (it) {
      var a = h("a", null, it[1]);
      a.href = it[0];
      a.dataset.nav = it[2];
      if (route === it[2]) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    });
    var out = btn(t().logout, "", async function () {
      await api("POST", "/api/customers/logout").catch(function () {});
      location.href = "/login";
    });
    out.id = "logoutBtn";
    nav.appendChild(out);
    nav.classList.remove("hidden");

    // customer line + pipeline bar
    var cust = (P && P.customer) || {};
    $("custLine").textContent = cust.name ? (cust.name + (cust.email ? " · " + cust.email : "")) : (cust.email || "");
    var bar = clear($("pipelineBar"));
    stages().forEach(function (st) {
      var li = h("li", "state-" + (st.state || "locked"));
      var n = h("span", "n", st.n != null ? st.n : "");
      var lbl = h("span", "lbl", stageLabel(st));
      var stEl = h("span", "st", stateLabel(st.state));
      li.appendChild(n); li.appendChild(lbl); li.appendChild(stEl);
      if (st.reason) li.appendChild(h("span", "rsn", st.reason));
      else if (st.state === "locked") li.appendChild(h("span", "rsn", t().lockedReason));
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      var go = function () {
        if (st.state === "locked") {
          $("pipeMsg").textContent = stageLabel(st) + ": " + (st.reason || t().lockedReason);
          return;
        }
        location.hash = STAGE_ROUTES[st.key] || "#/dashboard";
      };
      li.addEventListener("click", go);
      li.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      bar.appendChild(li);
    });
    $("pipelineWrap").classList.remove("hidden");
  }

  function currentRoute() {
    var hash = (location.hash || "#/dashboard").replace(/^#\//, "");
    var seg = hash.split("/")[0] || "dashboard";
    if (seg === "data-details") { var q = hash.split("/")[1]; var n = parseInt(q, 10); if (n >= 1 && n <= 5) ddStep = n; return "data_details"; }
    if (seg === "paperwork") return "paperwork";
    if (STAGE_ROUTES[seg]) return seg;
    if (seg === "application" || seg === "agreement" || seg === "connect" || seg === "extraction" || seg === "payout") return seg;
    return "dashboard";
  }

  /* ---------------- form building helpers ---------------- */
  function field(labelText, control, hintText, full) {
    var wrap = h("div", "f" + (full ? " full" : ""));
    wrap.appendChild(h("label", null, labelText));
    wrap.appendChild(control);
    if (hintText) wrap.appendChild(h("p", "hint", hintText));
    return wrap;
  }
  function input(name, value, type, attrs) {
    var i = document.createElement("input");
    i.type = type || "text";
    i.name = name; i.dataset.name = name;
    if (value != null) i.value = value;
    if (attrs) Object.keys(attrs).forEach(function (k) { i.setAttribute(k, attrs[k]); });
    return i;
  }
  function textarea(name, value, attrs) {
    var ta = document.createElement("textarea");
    ta.name = name; ta.dataset.name = name;
    if (value != null) ta.value = value;
    if (attrs) Object.keys(attrs).forEach(function (k) { ta.setAttribute(k, attrs[k]); });
    return ta;
  }
  function select(name, value, options, includeBlank) {
    var s = document.createElement("select");
    s.name = name; s.dataset.name = name;
    if (includeBlank !== false) s.appendChild(new Option("", ""));
    options.forEach(function (o) {
      var label = Array.isArray(o) ? o[1] : o;
      var val = Array.isArray(o) ? o[0] : o;
      s.appendChild(new Option(label, val));
    });
    if (value != null) s.value = value;
    return s;
  }
  function checkGroup(name, options, selected) {
    var wrap = h("div", "checks");
    var sel = {};
    (selected || []).forEach(function (v) { sel[v] = true; });
    options.forEach(function (o) {
      var label = Array.isArray(o) ? o[1] : o;
      var val = Array.isArray(o) ? o[0] : o;
      var lab = h("label", "ck");
      var cb = document.createElement("input");
      cb.type = "checkbox"; cb.value = val; cb.dataset.group = name;
      if (sel[val]) cb.checked = true;
      lab.appendChild(cb);
      lab.appendChild(document.createTextNode(label));
      wrap.appendChild(lab);
    });
    return wrap;
  }
  function radioGroup(name, options, selected) {
    var wrap = h("div", "radios");
    options.forEach(function (o) {
      var label = Array.isArray(o) ? o[1] : o;
      var val = Array.isArray(o) ? o[0] : o;
      var lab = h("label", "radio");
      var r = document.createElement("input");
      r.type = "radio"; r.name = name; r.value = val; r.dataset.radio = name;
      if (String(selected) === String(val)) r.checked = true;
      lab.appendChild(r);
      lab.appendChild(document.createTextNode(label));
      wrap.appendChild(lab);
    });
    return wrap;
  }
  // Collect [data-name] controls + [data-group] checkboxes + radios in a root.
  function collect(root) {
    var out = {};
    root.querySelectorAll("[data-name]").forEach(function (el) {
      if (el.type === "checkbox") { out[el.dataset.name] = el.checked; return; }
      out[el.dataset.name] = el.value;
    });
    var groups = {};
    root.querySelectorAll("[data-group]").forEach(function (el) {
      var g = el.dataset.group;
      groups[g] = groups[g] || [];
      if (el.checked) groups[g].push(el.value);
    });
    Object.keys(groups).forEach(function (g) { out[g] = groups[g]; });
    var radios = {};
    root.querySelectorAll("[data-radio]").forEach(function (el) { if (el.checked) radios[el.dataset.radio] = el.value; });
    Object.keys(radios).forEach(function (g) { out[g] = radios[g]; });
    return out;
  }
  function actionsRow(primary, secondaries) {
    var row = h("div", "actions");
    (secondaries || []).forEach(function (b) { row.appendChild(b); });
    var sp = h("span", "spacer"); row.appendChild(sp);
    if (primary) row.appendChild(primary);
    return row;
  }
  function card(title, sub) {
    var c = h("section", "card");
    if (title) c.appendChild(h("h1", null, title));
    if (sub) c.appendChild(h("p", "sub", sub));
    return c;
  }
  function kv(parent, k, v) {
    var row = h("div", "kv");
    row.appendChild(h("span", null, k));
    row.appendChild(h("span", null, fmtVal(v)));
    parent.appendChild(row);
  }

  /* ---------------- View: Dashboard (roadmap §3.2 rule 5) ---------------- */
  function nextStepFor(st) {
    if (!st) return null;
    var route = STAGE_ROUTES[st.key];
    if (!route) return null;
    var label = (st.state === "done" ? t().viewBtn : st.state === "current" ? t().continueBtn : t().viewBtn) + " " + stageLabel(st);
    // Exactly one primary action on the dashboard.
    return linkBtn(label.replace(" →", "") + " →", "btn-primary", route);
  }
  function renderDashboard(view) {
    var cust = (P && P.customer) || {};
    var c = card(t().dashT, cust.name ? (cust.name + (cust.email ? " · " + cust.email : "")) : (cust.email || ""));
    var cur = currentStage();
    var grid = h("div", "answer-grid");
    // Q1: Where am I?
    var a1 = h("div", "answer");
    a1.appendChild(h("b", null, t().whereAmI));
    a1.appendChild(h("p", null, cur ? (stageLabel(cur) + " — " + stateLabel(cur.state)) : "—"));
    if (cur && cur.reason) a1.appendChild(h("p", "hint", cur.reason));
    var dd = ddData();
    var pct = h("p", "hint", t().ddPercent(dd.percent || 0));
    a1.appendChild(pct);
    var barWrap = h("div", "progress");
    var fill = document.createElement("i");
    fill.style.width = Math.max(0, Math.min(100, dd.percent || 0)) + "%";
    barWrap.appendChild(fill);
    a1.appendChild(barWrap);
    if (dd.sent) a1.appendChild(h("p", "hint", t().reviewStarted));
    grid.appendChild(a1);
    // Q2: What is my next step?
    var a2 = h("div", "answer");
    a2.appendChild(h("b", null, t().nextStep));
    a2.appendChild(h("p", null, cur ? stageLabel(cur) : "—"));
    grid.appendChild(a2);
    // Q3: What is DATA waiting on?
    var a3 = h("div", "answer");
    a3.appendChild(h("b", null, t().waitingOn));
    var waiting;
    if (!cur) waiting = t().waitingNone;
    else if (cur.state === "blocked") waiting = cur.reason || t().waitingData;
    else if (cur.key === "extraction" || cur.key === "payout") waiting = t().waitingData;
    else if (cur.state === "current" || cur.state === "blocked") waiting = t().waitingYou + stageLabel(cur) + (cur.reason ? " — " + cur.reason : "");
    else waiting = t().waitingNone;
    a3.appendChild(h("p", null, waiting));
    grid.appendChild(a3);
    c.appendChild(grid);

    // Stage cards
    var sg = h("div", "stage-grid");
    stages().forEach(function (st) {
      var isNav = st.state === "done" || st.state === "current" || st.state === "blocked";
      var el = h(isNav ? "button" : "div", "stage-card state-" + (st.state || "locked"));
      if (isNav) el.type = "button";
      el.appendChild(h("span", "st", (st.n != null ? st.n + " · " : "") + stateLabel(st.state)));
      el.appendChild(h("h3", null, stageLabel(st)));
      var desc = st.reason || (st.state === "locked" ? t().lockedReason : "");
      if (st.key === "data_details") desc = (desc ? desc + " " : "") + t().ddPercent(dd.percent || 0);
      if (desc) el.appendChild(h("p", null, desc));
      if (isNav) el.addEventListener("click", function () { location.hash = STAGE_ROUTES[st.key]; });
      sg.appendChild(el);
    });
    c.appendChild(sg);

    var primary = nextStepFor(cur);
    c.appendChild(actionsRow(primary, []));
    view.appendChild(c);
  }

  /* ---------------- View: Application (roadmap §5.1) ---------------- */
  var APP_FIELDS = [
    ["legal_name", "Legal company name", "text"],
    ["description", "One-sentence description — buyers never see your company name, only this description.", "textarea"],
    ["contact_name", "Contact person", "text"],
    ["contact_title", "Contact title", "text"],
    ["email", "Email", "email"],
    ["phone", "Phone", "tel"],
    ["headquarters", "Headquarters", "text"],
    ["website", "Website", "url"],
    ["industry", "Industry (closest match)", "select-industry"],
    ["team_size", "Team / workforce size", "text"],
    ["data_since", "Year the data operation began", "text"],
    ["funding", "Funding", "text"],
    ["revenue_stage", "Revenue stage", "text"],
    ["trading_status", "Trading status", "text"],
    ["heard_from", "How did you hear about DATA?", "text"]
  ];
  function industryOptions() {
    var out = [];
    try {
      var list = (window.O && O.industry) || [];
      list.forEach(function (o) { out.push([o[0], lang === "es" ? o[2] : o[1]]); });
    } catch (e) { /* fall through with free text */ }
    return out;
  }
  function renderApplication(view) {
    var c = card(t().appT, t().appS);
    var form = h("div", "fields");
    var app = (P && P.application) || {};
    // Prefill fallback from the customer dashboard summary (screening record).
    var dash = P && P._dashSummary;
    var prefill = {};
    if (dash) {
      if (dash.submission) {
        prefill.legal_name = dash.submission.company_name || "";
        prefill.contact_name = dash.submission.owner_name || "";
        prefill.email = dash.submission.email || "";
        prefill.phone = dash.submission.phone || "";
      }
      if (dash.lead) {
        prefill.legal_name = prefill.legal_name || dash.lead.company_name || "";
        prefill.email = prefill.email || dash.lead.email || "";
      }
      if (dash.customer) { prefill.contact_name = prefill.contact_name || dash.customer.name || ""; prefill.email = prefill.email || dash.customer.email || ""; }
    }
    APP_FIELDS.forEach(function (f) {
      var key = f[0], label = f[1], kind = f[2];
      var val = app[key] != null ? app[key] : (prefill[key] || "");
      var ctrl;
      if (kind === "textarea") ctrl = textarea(key, val, { maxlength: "500" });
      else if (kind === "select-industry") {
        var opts = industryOptions();
        ctrl = opts.length ? select(key, val, opts) : input(key, val);
      } else ctrl = input(key, val, kind === "text" ? "text" : kind);
      form.appendChild(field(label, ctrl, null, kind === "textarea"));
    });
    c.appendChild(form);
    var err = h("p", "err"); c.appendChild(err);
    var ok = h("p", ""); c.appendChild(ok);
    var submit = btn(t().appSubmit, "btn-primary", async function () {
      submit.disabled = true;
      err.textContent = ""; ok.textContent = "";
      try {
        var res = await api("POST", "/api/seller/application", collect(form));
        if (res.pipeline) P = res.pipeline;
        paintChrome();
        location.hash = "#/data-details";
      } catch (e) { msg(err, e.message || t().genericErr); submit.disabled = false; }
    });
    c.appendChild(actionsRow(submit, [linkBtn(t().back.replace("← ", "← ") + " " + t().dashboard, "btn-ghost", "#/dashboard")]));
    view.appendChild(c);
  }

  /* ---------------- View: Data Details (roadmap §5.2) ---------------- */
  var DEPARTMENTS = ["Engineering", "Product", "Design", "Sales", "Marketing", "Finance", "Legal", "HR", "Operations", "Customer support", "IT", "Research", "Clinical", "Other"];
  var HOW_OBTAINED = ["Exact", "Best estimate", "Not sure"];
  var YES_NO = ["No", "Yes"];
  var FILE_KINDS = ["CAD", "3D models", "Design files", "Documents", "Spreadsheets", "Images", "Scans", "Audio", "Video", "Other"];
  var TOOL_DEFS = [
    { key: "gmail", label: "Gmail", countLabel: "Number of emails (across ALL mailboxes)", note: "Count every mailbox: an email in three mailboxes counts three times." },
    { key: "calendar", label: "Google Calendar", countLabel: "Number of events" },
    { key: "drive", label: "Google Drive", countLabel: "Number of files (or total size)", drive: true },
    { key: "zoom", label: "Zoom", countLabel: "Number of cloud recordings" },
    { key: "calls", label: "Call Recordings", countLabel: "Number of recordings", calls: true }
  ];

  function savedTools(step2) {
    if (!step2) return {};
    if (step2.tools && typeof step2.tools === "object") return step2.tools;
    var out = {};
    TOOL_DEFS.forEach(function (d) { if (step2[d.key]) out[d.key] = step2[d.key]; });
    return out;
  }
  function toolFieldset(def, saved, prefix) {
    var fs = document.createElement("fieldset");
    var lg = document.createElement("legend");
    lg.textContent = def.label;
    fs.appendChild(lg);
    if (def.note) fs.appendChild(h("p", "hint", def.note));
    var grid = h("div", "fields");
    grid.dataset.tool = def.key;
    grid.dataset.prefix = prefix || "";
    var p = prefix || def.key;
    grid.appendChild(field(def.countLabel, input(p + "__count", saved.count, "number", { min: "0" })));
    grid.appendChild(field("Counted on (date)", input(p + "__counted_on", saved.counted_on, "date")));
    grid.appendChild(field("How was this count obtained?", select(p + "__how_obtained", saved.how_obtained, HOW_OBTAINED)));
    grid.appendChild(field("Dates covered — from", input(p + "__dates_from", saved.dates_from, "date")));
    grid.appendChild(field("Dates covered — to", input(p + "__dates_to", saved.dates_to, "date")));
    var stillWrap = h("div", "f");
    stillWrap.appendChild(h("span", "lbl", "Still in use?"));
    var stillLab = h("label", "ck");
    var still = document.createElement("input");
    still.type = "checkbox"; still.dataset.name = p + "__still_in_use";
    if (saved.still_in_use) still.checked = true;
    stillLab.appendChild(still);
    stillLab.appendChild(document.createTextNode("Still in use (no end date)"));
    stillWrap.appendChild(stillLab);
    grid.appendChild(stillWrap);
    grid.appendChild(field("Anything left out?", select(p + "__anything_left_out", saved.anything_left_out, YES_NO)));
    if (def.drive) {
      var kindsWrap = h("div", "f full");
      kindsWrap.appendChild(h("span", "lbl", "File kinds"));
      kindsWrap.appendChild(checkGroup(p + "__file_kinds", FILE_KINDS, saved.file_kinds));
      grid.appendChild(kindsWrap);
      grid.appendChild(field("What do the files cover?", textarea(p + "__files_cover", saved.files_cover), null, true));
    }
    if (def.calls) {
      grid.appendChild(field("Total hours (optional)", input(p + "__hours", saved.hours, "number", { min: "0", step: "any" })));
      grid.appendChild(field("Languages (optional)", input(p + "__languages", saved.languages)));
      grid.appendChild(field("Separate speaker channels? (optional)", select(p + "__separate_channels", saved.separate_channels, YES_NO.concat(["Not sure"]))));
      grid.appendChild(field("Does consent cover reuse? (optional)", select(p + "__consent_covers_reuse", saved.consent_covers_reuse, YES_NO.concat(["Not sure"]))));
      grid.appendChild(field("Transcripts kept? (optional)", select(p + "__transcripts_kept", saved.transcripts_kept, YES_NO.concat(["Not sure"]))));
    }
    fs.appendChild(grid);
    return fs;
  }
  function collectToolGrid(grid) {
    var out = {};
    var prefix = grid.dataset.prefix || grid.dataset.tool;
    var raw = collect(grid);
    Object.keys(raw).forEach(function (k) {
      if (k.indexOf(prefix + "__") === 0) out[k.slice(prefix.length + 2)] = raw[k];
    });
    return out;
  }

  function renderDataDetails(view) {
    var c = card(t().ddT, t().ddS);
    var dd = ddData();
    var pctLine = h("p", "sub", t().ddPercent(dd.percent || 0) + (dd.sent ? " " + t().reviewStarted : ""));
    c.appendChild(pctLine);
    var layout = h("div", "dd");
    var nav = h("ol", "dd-nav");
    t().ddSteps.forEach(function (label, i) {
      var li = document.createElement("li");
      var b = btn((i + 1) + ". " + label, "", function () { location.hash = "#/data-details/" + (i + 1); });
      if (ddStep === i + 1) b.setAttribute("aria-current", "step");
      var saved = ddStepData(i + 1);
      if (saved && Object.keys(saved).length) {
        var done = h("span", "done", t().ddStepDone);
        b.appendChild(document.createElement("br"));
        b.appendChild(done);
      }
      li.appendChild(b);
      nav.appendChild(li);
    });
    layout.appendChild(nav);
    var body = h("div", "");
    layout.appendChild(body);
    c.appendChild(layout);
    view.appendChild(c);

    var err = h("p", "err"); body.appendChild(err);
    var ok = h("p", ""); body.appendChild(ok);
    var formRoot = h("div", "");
    body.insertBefore(formRoot, err);

    function saveStep(n, data) {
      return api("POST", "/api/seller/data-details", { step: n, data: data }).then(function (res) {
        if (res && res.pipeline) { P = res.pipeline; paintChrome(); }
        return res;
      });
    }
    function navRow(primaryLabel, onPrimary, extraSecondary) {
      var secs = [];
      if (ddStep > 1) secs.push(btn(t().back, "btn-ghost", function () { location.hash = "#/data-details/" + (ddStep - 1); }));
      (extraSecondary || []).forEach(function (b) { secs.push(b); });
      var primary = btn(primaryLabel, "btn-primary", onPrimary);
      formRoot.appendChild(actionsRow(primary, secs));
      return primary;
    }

    /* ----- Step 1: Company ----- */
    if (ddStep === 1) {
      var s1 = ddStepData(1);
      var app = (P && P.application) || {};
      var grid = h("div", "fields");
      var desc = textarea("description", s1.description != null ? s1.description : (app.description || ""), { maxlength: "180" });
      var counter = h("p", "counter", (desc.value || "").length + " / 180");
      desc.addEventListener("input", function () { counter.textContent = desc.value.length + " / 180"; });
      var descWrap = field("One-sentence description (max 180 characters)", desc, "Buyers never see your company name — only this description.", true);
      descWrap.appendChild(counter);
      grid.appendChild(descWrap);
      grid.appendChild(field("Headquarters", input("headquarters", s1.headquarters != null ? s1.headquarters : (app.headquarters || ""))));
      grid.appendChild(field("Countries most customers are in", input("customer_countries", s1.customer_countries)));
      var deptWrap = h("div", "f full");
      deptWrap.appendChild(h("span", "lbl", "Departments in the data"));
      deptWrap.appendChild(checkGroup("departments", DEPARTMENTS, s1.departments));
      deptWrap.appendChild(h("p", "hint", "Buyers filter by these departments."));
      grid.appendChild(deptWrap);
      grid.appendChild(field("Languages", input("languages", s1.languages)));
      grid.appendChild(field("Funding", input("funding", s1.funding != null ? s1.funding : (app.funding || ""))));
      grid.appendChild(field("Revenue (optional)", input("revenue_optional", s1.revenue_optional), "Only DATA sees this. Buyers never see it."));
      formRoot.appendChild(grid);
      navRow(t().saveContinue, async function () {
        try { await saveStep(1, collect(grid)); msg(ok, t().savedOk, true); location.hash = "#/data-details/2"; }
        catch (e) { msg(err, e.message || t().genericErr); }
      });
    }

    /* ----- Step 2: Data sources ----- */
    if (ddStep === 2) {
      var s2 = ddStepData(2);
      var tools = savedTools(s2);
      formRoot.appendChild(h("p", "hint", "DATA confirms every number during extraction — give your best count for each tool you use."));
      var grids = [];
      TOOL_DEFS.forEach(function (def) {
        var fs = toolFieldset(def, tools[def.key] || {}, def.key);
        formRoot.appendChild(fs);
        grids.push(fs.querySelector("[data-tool]"));
      });
      customTools = Array.isArray(s2.custom_tools) ? s2.custom_tools.slice() : (Array.isArray(tools.custom) ? tools.custom.slice() : []);
      var customWrap = h("div", "");
      formRoot.appendChild(customWrap);
      function readCustomsFromDom() {
        var out = [];
        customWrap.querySelectorAll("[data-tool]").forEach(function (g, idx) {
          var entry = collectToolGrid(g);
          var nameInput = customWrap.querySelector('[data-name="custom_name_' + idx + '"]');
          entry.tool = nameInput ? nameInput.value : "";
          out.push(entry);
        });
        return out.length ? out : customTools;
      }
      function paintCustom() {
        clear(customWrap);
        customTools.forEach(function (ct, idx) {
          var def = { key: "custom" + idx, label: ct.tool || "Custom tool" };
          var nameGrid = h("div", "fields");
          nameGrid.appendChild(field("Tool name", input("custom_name_" + idx, ct.tool || "")));
          customWrap.appendChild(nameGrid);
          var fs = toolFieldset(def, ct, "custom" + idx);
          customWrap.appendChild(fs);
          var rm = btn("Remove this tool", "btn-ghost small", function () {
            // capture current values before removing
            customTools = readCustomsFromDom().filter(function (_, i) { return i !== idx; });
            paintCustom();
          });
          customWrap.appendChild(rm);
        });
      }
      paintCustom();
      var addBtn = btn("+ Add another tool", "btn-ghost", function () {
        customTools = readCustomsFromDom();
        customTools.push({ tool: "" });
        paintCustom();
      });
      formRoot.appendChild(addBtn);
      navRow(t().saveContinue, async function () {
        var outTools = {};
        grids.forEach(function (g) { outTools[g.dataset.tool] = collectToolGrid(g); });
        var customs = [];
        customWrap.querySelectorAll("[data-tool]").forEach(function (g, idx) {
          var entry = collectToolGrid(g);
          var nameInput = customWrap.querySelector('[data-name="custom_name_' + idx + '"]');
          entry.tool = nameInput ? nameInput.value : (customTools[idx] && customTools[idx].tool) || "";
          customs.push(entry);
        });
        try { await saveStep(2, { tools: outTools, custom_tools: customs }); msg(ok, t().savedOk, true); location.hash = "#/data-details/3"; }
        catch (e) { msg(err, e.message || t().genericErr); }
      });
    }

    /* ----- Step 3: Legal ----- */
    if (ddStep === 3) {
      var s3 = ddStepData(3);
      var app3 = (P && P.application) || {};
      var g3 = h("div", "fields");
      g3.appendChild(field("Registered legal name", input("legal_name", s3.legal_name != null ? s3.legal_name : (app3.legal_name || ""))));
      g3.appendChild(field("Who signs — name", input("signer_name", s3.signer_name)));
      g3.appendChild(field("Who signs — title", input("signer_title", s3.signer_title)));
      g3.appendChild(field("Do you have the rights to sell a copy of this data outright, with full rights?", select("rights_to_sell", s3.rights_to_sell, YES_NO.concat(["Not sure"]))));
      g3.appendChild(field("Personal or sensitive data present?", select("personal_data", s3.personal_data, ["No", "Personal information", "Sensitive or regulated", "Not sure"])));
      g3.appendChild(field("Have you sold or licensed data before?", select("sold_before", s3.sold_before, ["No, never", "Yes"]), "Never-sold data is worth more — we state that neutrally to buyers."));
      g3.appendChild(field("Any restrictions on sharing?", select("restrictions", s3.restrictions, YES_NO.concat(["Not sure"]))));
      formRoot.appendChild(g3);
      formRoot.appendChild(h("p", "hint", "These answers feed the purchase agreement automatically."));
      navRow(t().saveContinue, async function () {
        try { await saveStep(3, collect(g3)); msg(ok, t().savedOk, true); location.hash = "#/data-details/4"; }
        catch (e) { msg(err, e.message || t().genericErr); }
      });
    }

    /* ----- Step 4: Listing ----- */
    if (ddStep === 4) {
      var s4 = ddStepData(4);
      var s1b = ddStepData(1);
      var descText = s4.description || s1b.description || ((P && P.application) || {}).description || "";
      formRoot.appendChild(h("h2", null, "Anonymous listing preview"));
      formRoot.appendChild(h("p", "sub", "This is exactly what a buyer sees. Your company name stays private — only the description is shown."));
      var prev = h("div", "preview");
      prev.appendChild(h("p", "who", "Anonymous seller"));
      prev.appendChild(h("p", null, descText || "—"));
      formRoot.appendChild(prev);
      var optWrap = h("div", "f");
      optWrap.appendChild(h("span", "lbl", "Listing opt-in"));
      optWrap.appendChild(radioGroup("listing_opt_in", [["yes", "Yes, find me buyers faster"], ["no", "No, keep my data private"]], s4.listing_opt_in || ""));
      optWrap.appendChild(h("p", "hint", "No data is shared without approval."));
      formRoot.appendChild(optWrap);
      navRow(t().saveContinue, async function () {
        var data = collect(optWrap);
        data.description = descText;
        try { await saveStep(4, data); msg(ok, t().savedOk, true); location.hash = "#/data-details/5"; }
        catch (e) { msg(err, e.message || t().genericErr); }
      });
    }

    /* ----- Step 5: Review & send ----- */
    if (ddStep === 5) {
      if (dd.sent) {
        formRoot.appendChild(h("div", "accepted", t().reviewStarted));
        formRoot.appendChild(actionsRow(linkBtn(lang === "es" ? "Continuar al Acuerdo →" : "Continue to Agreement →", "btn-primary", "#/agreement"), [btn(t().back, "btn-ghost", function () { location.hash = "#/data-details/4"; })]));
      } else {
        var sections = [
          [1, "Step 1 · Company", ["description", "headquarters", "customer_countries", "departments", "languages", "funding", "revenue_optional"]],
          [3, "Step 3 · Legal", ["legal_name", "signer_name", "signer_title", "rights_to_sell", "personal_data", "sold_before", "restrictions"]],
          [4, "Step 4 · Listing", ["listing_opt_in"]]
        ];
        // Step 1, 3, 4 read-back
        sections.forEach(function (sec) {
          var block = h("div", "review-block");
          var head = h("div", "kv");
          head.appendChild(h("span", null, sec[1]));
          var eb = btn(t().edit, "btn-ghost small", function () { location.hash = "#/data-details/" + sec[0]; });
          head.appendChild(eb);
          block.appendChild(head);
          var data = ddStepData(sec[0]);
          sec[2].forEach(function (k) { kv(block, k.replace(/_/g, " "), data[k]); });
          formRoot.appendChild(block);
        });
        // Step 2 read-back (per tool)
        var b2 = h("div", "review-block");
        var head2 = h("div", "kv");
        head2.appendChild(h("span", null, "Step 2 · Data sources"));
        head2.appendChild(btn(t().edit, "btn-ghost small", function () { location.hash = "#/data-details/2"; }));
        b2.appendChild(head2);
        var t2 = savedTools(ddStepData(2));
        TOOL_DEFS.forEach(function (def) {
          var td = t2[def.key] || {};
          kv(b2, def.label + " — count", td.count);
          kv(b2, def.label + " — dates", (td.dates_from || "—") + " → " + (td.still_in_use ? "still in use" : (td.dates_to || "—")));
        });
        (ddStepData(2).custom_tools || []).forEach(function (ct) { kv(b2, (ct.tool || "Custom tool") + " — count", ct.count); });
        formRoot.appendChild(b2);
        // Step 4 preview read-back
        var b4 = h("div", "review-block");
        b4.appendChild(h("h3", null, "Listing preview (description only)"));
        b4.appendChild(h("p", null, ddStepData(1).description || ddStepData(4).description || "—"));
        formRoot.appendChild(b4);

        var send = btn("Send to DATA →", "btn-primary", async function () {
          send.disabled = true;
          try {
            await api("POST", "/api/seller/data-details/send", {});
            var res = await api("GET", "/api/seller/pipeline").catch(function () { return null; });
            if (res) P = res;
            paintChrome();
            render();
          } catch (e) { msg(err, e.message || t().genericErr); send.disabled = false; }
        });
        formRoot.appendChild(actionsRow(send, [btn(t().back, "btn-ghost", function () { location.hash = "#/data-details/4"; })]));
      }
    }
  }

  /* ---------------- View: Agreement (roadmap §5.3) ---------------- */
  function downloadText(filename, text) {
    var blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 500);
  }
  async function loadAgreement() {
    if (!AGREEMENT) AGREEMENT = await api("GET", "/api/seller/agreement");
    return AGREEMENT;
  }
  async function renderAgreement(view) {
    var c = card(t().agrT, t().agrS);
    view.appendChild(c);
    var err = h("p", "err"); c.appendChild(err);
    var data;
    try { data = await loadAgreement(); }
    catch (e) { msg(err, e.message || t().genericErr); return; }
    var docs = data.documents || [];
    var legal = ddStepData(3);
    var purchaseDoc = docs.filter(function (d) { return d.key === "purchase"; })[0];
    var purchaseDone = purchaseDoc ? isAccepted(purchaseDoc) : purchaseAccepted();
    var primaryUsed = false;

    docs.forEach(function (doc) {
      var box = h("div", "card");
      box.style.marginTop = "16px";
      var titleRow = h("div", "kv");
      titleRow.appendChild(h("span", null, doc.key === "nda" ? t().optionalDoc : t().requiredDoc));
      titleRow.appendChild(h("span", null, t().version + ": " + (doc.version || "—")));
      box.appendChild(h("h2", null, doc.title || doc.key));
      box.appendChild(titleRow);
      // D1: non-final paper is not shown and cannot be accepted —
      // the step shows the pending message until a final text is issued.
      if (doc.pending || !doc.final) {
        var acceptedP = doc.accepted || (isAccepted(doc) ? doc : null);
        if (acceptedP && (acceptedP.by || acceptedP.at)) {
          box.appendChild(h("div", "accepted", t().acceptedBy(acceptedP.by || "—", fmtDate(acceptedP.at) || acceptedP.at || "—", acceptedP.version || doc.version || "—")));
        } else {
          box.appendChild(h("p", "hint", t().agrPending));
        }
        c.appendChild(box);
        return;
      }
      // DRAFT banner — always prominent (contract requirement).
      box.appendChild(h("div", "draft-banner", t().draftBanner));
      if (doc.draft) box.appendChild(h("p", "hint", t().draftBanner));
      var pre = h("div", "doc-text", doc.text || "");
      box.appendChild(pre);
      var row = h("div", "actions");
      row.appendChild(btn(t().copyBtn, "btn-ghost small", async function () {
        try { await navigator.clipboard.writeText(doc.text || ""); msg(err, t().copied, true); err.className = "okmsg"; }
        catch (e2) { msg(err, t().genericErr); }
      }));
      row.appendChild(btn(t().downloadBtn, "btn-ghost small", function () {
        downloadText((doc.key || "agreement") + "-" + (doc.version || "draft") + ".txt", doc.text || "");
      }));
      box.appendChild(row);

      var accepted = doc.accepted || (isAccepted(doc) ? doc : null);
      if (accepted && (accepted.by || accepted.at)) {
        box.appendChild(h("div", "accepted", t().acceptedBy(accepted.by || "—", fmtDate(accepted.at) || accepted.at || "—", accepted.version || doc.version || "—")));
      } else {
        var f = h("div", "fields");
        var nameI = input("signer_name_" + doc.key, legal.signer_name || "");
        var titleI = input("signer_title_" + doc.key, legal.signer_title || "");
        f.appendChild(field(t().signerName, nameI));
        f.appendChild(field(t().signerTitle, titleI));
        box.appendChild(f);
        var docErr = h("p", "err"); box.appendChild(docErr);
        var isPrimary = doc.key === "purchase" && !primaryUsed;
        if (isPrimary) primaryUsed = true;
        var accept = btn(t().acceptBtn, isPrimary ? "btn-primary" : "btn-ghost", async function () {
          accept.disabled = true;
          try {
            await api("POST", "/api/seller/agreement/accept", { key: doc.key, signer_name: nameI.value, signer_title: titleI.value });
            AGREEMENT = null; DOCS = null;
            var res = await api("GET", "/api/seller/pipeline").catch(function () { return null; });
            if (res) P = res;
            paintChrome(); render();
          } catch (e3) { msg(docErr, e3.message || t().genericErr); accept.disabled = false; }
        });
        box.appendChild(actionsRow(isPrimary ? accept : null, isPrimary ? [] : [accept]));
        if (isPrimary) {
          // actionsRow already appended via box above is avoided: accept placed below
        }
      }
      c.appendChild(box);
    });
    if (purchaseDone) {
      c.appendChild(actionsRow(linkBtn(t().toConnect, "btn-primary", "#/connect"), []));
    } else if (!primaryUsed) {
      c.appendChild(h("p", "hint", t().requiredDoc + "."));
    }
  }

  /* ---------------- View: Connect Tools (roadmap §5.4) ---------------- */
  var CONNECT_TOOLS = ["Google Calendar", "Gmail", "Google Drive", "Zoom"];
  function connectionFor(tool) {
    var list = (P && P.connections) || [];
    for (var i = 0; i < list.length; i++) if (list[i].tool === tool) return list[i];
    return { tool: tool, state: "not_connected" };
  }
  function renderConnect(view) {
    var c = card(t().conT, t().conS);
    view.appendChild(c);
    var err = h("p", "err"); c.appendChild(err);
    if (!purchaseAccepted()) {
      var lock = h("div", "preview");
      lock.appendChild(h("h2", null, t().conLockedT));
      lock.appendChild(h("p", "sub", t().conLockedS));
      c.appendChild(lock);
      c.appendChild(actionsRow(linkBtn(t().toAgreement, "btn-primary", "#/agreement"), []));
      return;
    }
    var doneCount = 0;
    var grid = h("div", "tool-grid");
    CONNECT_TOOLS.forEach(function (tool) {
      var conn = connectionFor(tool);
      var state = conn.state || "not_connected";
      var cardEl = h("div", "tool-card");
      cardEl.appendChild(h("h3", null, tool));
      var badgeCls = state === "connected" ? "badge ok" : (state === "pending_team" ? "badge pending" : "badge");
      var badgeText = state === "connected" ? t().connected : (state === "pending_team" ? t().pendingTeam : t().notConnected);
      cardEl.appendChild(h("span", badgeCls, badgeText));
      cardEl.appendChild(h("p", null, t().conReads[tool] || ""));
      if (state === "pending_team") {
        doneCount++;
        cardEl.appendChild(h("p", "hint", t().pendingTeamNote));
      } else if (state === "connected") {
        doneCount++;
      } else {
        var cb = btn(t().connectBtn, "btn-ghost small", async function () {
          cb.disabled = true; err.textContent = "";
          try {
            var res = await api("POST", "/api/seller/connect", { tool: tool });
            if (res && res.connections && P) P.connections = res.connections;
            var res2 = await api("GET", "/api/seller/pipeline").catch(function () { return null; });
            if (res2) P = res2;
            paintChrome(); render();
          } catch (e) {
            if (e.status === 403) msg(err, (e.reason || e.message || t().conLockedS));
            else msg(err, e.message || t().genericErr);
            cb.disabled = false;
          }
        });
        cardEl.appendChild(cb);
      }
      grid.appendChild(cardEl);
    });
    c.appendChild(h("p", "sub", t().conCount(doneCount, CONNECT_TOOLS.length)));
    c.appendChild(grid);
    c.appendChild(actionsRow(linkBtn(t().toExtraction, "btn-primary", "#/extraction"), []));
  }

  /* ---------------- View: Extraction (roadmap §5.5) ---------------- */
  function renderStatusFields(parent, obj, keys) {
    var shown = {};
    keys.forEach(function (pair) {
      var k = pair[0], label = pair[1];
      if (obj[k] == null || obj[k] === "") return;
      shown[k] = true;
      if (Array.isArray(obj[k])) {
        var row = h("div", "review-block");
        row.appendChild(h("h3", null, label));
        var ul = document.createElement("ul");
        obj[k].forEach(function (item) {
          var li = document.createElement("li");
          li.textContent = typeof item === "object" ? JSON.stringify(item) : String(item);
          ul.appendChild(li);
        });
        row.appendChild(ul);
        parent.appendChild(row);
      } else kv(parent, label, obj[k]);
    });
    Object.keys(obj).forEach(function (k) {
      if (shown[k]) return;
      var v = obj[k];
      if (v == null || typeof v === "object") return;
      kv(parent, k.replace(/_/g, " "), v);
    });
  }
  function renderExtraction(view) {
    var c = card(t().extT, t().extS);
    view.appendChild(c);
    var ext = P && P.extraction;
    if (!ext || (typeof ext === "object" && !ext.status && !ext.exported)) {
      c.appendChild(h("div", "preview", t().extEmpty));
    } else if (typeof ext === "string") {
      c.appendChild(h("p", null, ext));
    } else {
      renderStatusFields(c, ext, [
        ["status", "Status"], ["exported", "Exported so far"],
        ["verification_note", "Verification"], ["verification", "Verification"],
        ["sample_result", "Sample verification result"],
        ["next_step", "Next step"], ["expected_window", "Expected window"]
      ]);
    }
    c.appendChild(actionsRow(linkBtn("Continue to Payout →", "btn-primary", "#/payout"), []));
  }

  /* ---------------- View: Payout (roadmap §5.6) ---------------- */
  function renderPayout(view) {
    var c = card(t().payT, t().payS);
    view.appendChild(c);
    var pay = P && P.payout;
    if (!pay || typeof pay !== "object") {
      c.appendChild(h("div", "preview", t().extEmpty.replace("Extraction begins", "Payout begins").replace("La extracción empieza", "El pago empieza")));
    } else {
      if (pay.gates) renderStatusFields(c, { gates: pay.gates }, [["gates", "Quality-gate results"]]);
      if (pay.gate_results) renderStatusFields(c, { gate_results: pay.gate_results }, [["gate_results", "Quality-gate results"]]);
      kv(c, "Buyer approval", pay.buyer_approval);
      var amountState = pay.amount_state || "";
      var amountLabel = /confirm/i.test(amountState) ? t().amountConfirmed : t().amountEstimate;
      if (pay.amount != null) kv(c, "Amount (" + amountLabel + ")", pay.amount);
      else if (amountState) kv(c, "Amount state", amountLabel);
      kv(c, "Payment method on file", pay.payment_method || pay.payment_method_state);
      kv(c, "Expected payment window", pay.expected_window);
      if (pay.receipt) kv(c, "Receipt", pay.receipt);
      if (pay.status) kv(c, "Status", pay.status);
      if (pay.next_step) kv(c, "Next step", pay.next_step);
    }
    var note = h("div", "preview");
    note.appendChild(h("p", null, t().payBankNote));
    c.appendChild(note);
    c.appendChild(actionsRow(linkBtn(t().toPaperwork, "btn-primary", "#/paperwork"), []));
  }

  /* ---------------- View: My Paperwork (roadmap §3.2 rule 9) ---------------- */
  async function renderPaperwork(view) {
    var c = card(t().papT, t().papS);
    view.appendChild(c);
    var err = h("p", "err"); c.appendChild(err);
    var docs = DOCS;
    if (!docs) {
      try {
        var res = await api("GET", "/api/seller/documents");
        docs = res.documents || [];
        DOCS = docs;
      } catch (e) {
        docs = (P && P.documents) || [];
        if (!docs.length) msg(err, e.message || t().genericErr);
      }
    }
    if (!docs.length) {
      c.appendChild(h("div", "preview", t().papEmpty));
    } else {
      var table = document.createElement("table");
      table.className = "docs";
      var thead = document.createElement("thead");
      var tr = document.createElement("tr");
      [t().docKind, t().docTitle, t().docVersion, t().docDate, ""].forEach(function (label) {
        var th = document.createElement("th"); th.textContent = label; tr.appendChild(th);
      });
      thead.appendChild(tr); table.appendChild(thead);
      var tbody = document.createElement("tbody");
      docs.forEach(function (doc) {
        var row = document.createElement("tr");
        [doc.kind || "", doc.title || "", doc.version || "", fmtDate(doc.created_at) || doc.created_at || ""].forEach(function (v) {
          var td = document.createElement("td"); td.textContent = String(v); row.appendChild(td);
        });
        var tdAct = document.createElement("td");
        var key = doc.key || (/nda/i.test(doc.kind || doc.title || "") ? "nda" : (/purchase/i.test(doc.kind || doc.title || "") ? "purchase" : null));
        if (key) {
          tdAct.appendChild(btn(t().downloadBtn, "btn-ghost small", async function () {
            try {
              var ag = await loadAgreement();
              var found = (ag.documents || []).filter(function (d) { return d.key === key; })[0];
              if (found) downloadText(key + "-" + (found.version || doc.version || "draft") + ".txt", found.text || "");
              else msg(err, t().genericErr);
            } catch (e2) { msg(err, e2.message || t().genericErr); }
          }));
        } else if (doc.url || doc.download_url) {
          var a = h("a", null, t().downloadBtn);
          a.href = doc.url || doc.download_url;
          tdAct.appendChild(a);
        } else {
          tdAct.appendChild(h("span", "muted", t().version + " " + (doc.version || "—")));
        }
        row.appendChild(tdAct);
        tbody.appendChild(row);
      });
      table.appendChild(tbody);
      var scroll = h("div", "");
      scroll.style.overflowX = "auto";
      scroll.appendChild(table);
      c.appendChild(scroll);
    }
    c.appendChild(actionsRow(linkBtn(t().toDashboard, "btn-primary", "#/dashboard"), []));
  }

  /* ---------------- sign-in prompt + router ---------------- */
  function renderSignin(view) {
    $("mainNav").classList.add("hidden");
    $("pipelineWrap").classList.add("hidden");
    var c = card(t().signinT, t().signinS);
    c.appendChild(actionsRow(linkBtn(t().signinBtn, "btn-primary", "/login"), []));
    view.appendChild(c);
  }
  function renderLoadError(view) {
    var c = card(t().loadErr, "");
    c.appendChild(actionsRow(btn(t().retry, "btn-primary", function () { boot(); }), [linkBtn(t().signinBtn, "btn-ghost", "/login")]));
    view.appendChild(c);
  }
  function render() {
    var view = clear($("view"));
    if (!P) { renderSignin(view); return; }
    paintChrome();
    var route = currentRoute();
    if (route === "dashboard") renderDashboard(view);
    else if (route === "application") renderApplication(view);
    else if (route === "data_details") renderDataDetails(view);
    else if (route === "agreement") renderAgreement(view);
    else if (route === "connect") renderConnect(view);
    else if (route === "extraction") renderExtraction(view);
    else if (route === "payout") renderPayout(view);
    else if (route === "paperwork") renderPaperwork(view);
    else renderDashboard(view);
    window.scrollTo(0, 0);
  }

  async function boot() {
    var view = clear($("view"));
    view.appendChild(h("p", "muted", t().loading));
    var me;
    try { me = await api("GET", "/api/customers/me"); }
    catch (e) { P = null; renderLoadError(view); return; }
    if (!me || !me.signedIn) { P = null; render(); return; }
    try {
      P = await api("GET", "/api/seller/pipeline");
    } catch (e) {
      P = null; renderLoadError(clear($("view"))); return;
    }
    // Best-effort prefill source for the Application form.
    try { P._dashSummary = await api("GET", "/api/customers/dashboard"); } catch (e2) { P._dashSummary = null; }
    render();
  }

  /* ---------------- init ---------------- */
  $("langEn").addEventListener("click", function () { lang = "en"; localStorage.setItem("dp.lang", "en"); AGREEMENT = null; render(); });
  $("langEs").addEventListener("click", function () { lang = "es"; localStorage.setItem("dp.lang", "es"); AGREEMENT = null; render(); });
  var oldLogout = $("logoutBtn");
  if (oldLogout) oldLogout.addEventListener("click", async function () {
    await api("POST", "/api/customers/logout").catch(function () {});
    location.href = "/login";
  });
  window.addEventListener("hashchange", function () { if (P) render(); });
  boot();
})();
