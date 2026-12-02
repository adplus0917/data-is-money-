// Landing for the emailed password-reset link (Dec 2 2026).
// The link carries a one-time token (?t=); only its hash is stored
// server-side. Setting the new password consumes the token, kills
// every other outstanding recovery for the account, and signs the
// customer in. Copy: the site's T dictionary (custReset* keys).
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const token = params.get("t") || "";
  let lang = params.get("lang") || localStorage.getItem("dp.lang") || ((navigator.language || "en").startsWith("es") ? "es" : "en");
  const t = () => T[lang] || T.en;
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i]").forEach(el => { const v = t()[el.dataset.i]; if (typeof v === "string") el.textContent = v; });
  $("toLogin").href = "/login?lang=" + lang;
  if (!token) { $("form").classList.add("hidden"); $("bad").textContent = t().custResetBad; $("bad").classList.remove("hidden"); return; }
  $("btn").onclick = async () => {
    $("err").textContent = "";
    try {
      const r = await fetch("/api/customers/recovery/reset-link", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: $("pw").value }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
      $("form").classList.add("hidden");
      $("done").textContent = t().custResetDone;
      $("done").classList.remove("hidden");
      setTimeout(() => { location.href = "/login?lang=" + lang; }, 1200);
    } catch (e) { $("err").textContent = e.message || t().custResetBad; }
  };
})();
