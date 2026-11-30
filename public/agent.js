/* ============================================================
   DATA Patrimonio — built-in smart agent widget (Nov 30 2026).
   The same agent core ships inside every site we build: visitors
   ask questions AND give commands ("value my data", "talk to a
   person") and the agent answers or acts via POST /api/agent/chat.
   Actions returned by the server are executed here (open the
   screening, open WhatsApp, jump to contact). If the smart agent
   is unavailable (no model key), the server answers from the
   curated knowledge base and this widget says so plainly.
   Bilingual EN/ES, following the site's stored language (dp.lang).
   ============================================================ */
(() => {
  const root = document.getElementById("agentRoot");
  if (!root) return;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const lang = () => { try { return localStorage.getItem("dp.lang") === "es" ? "es" : "en"; } catch (e) { return "en"; } };
  const S = {
    en: { open: "Ask the DATA agent", title: "DATA agent", hello: "Hi! I'm the DATA Patrimonio agent. Ask me how selling your data works — or tell me what to do: \"value my data\", \"talk to a person\".", ph: "Ask or tell me what to do…", send: "Send", offline: "Smart agent unavailable right now — I'm answering from our help library instead.", busy: "Thinking…" },
    es: { open: "Pregunta al agente DATA", title: "Agente DATA", hello: "¡Hola! Soy el agente de DATA Patrimonio. Pregúntame cómo funciona vender tus datos — o dime qué hacer: «valúa mis datos», «hablar con una persona».", ph: "Pregunta o dime qué hacer…", send: "Enviar", offline: "El agente inteligente no está disponible ahora — te respondo desde nuestra biblioteca de ayuda.", busy: "Pensando…" },
  };
  let open = false, busy = false, sessionId = null, available = null;
  const msgs = [];

  fetch("/api/agent/status").then(r => r.json()).then(j => { available = !!j.agentAvailable; if (open) render(); }).catch(() => { available = false; });

  function runAction(a) {
    if (!a || !a.type) return;
    if (a.type === "open_screen" || a.type === "open_url") { window.open(a.url || "/screen", a.type === "open_url" ? "_blank" : "_self"); return; }
    if (a.type === "show_contact") { const el = document.getElementById("contacto"); if (el) el.scrollIntoView({ block: "start", behavior: "smooth" }); }
  }

  async function send(text) {
    const l = S[lang()];
    msgs.push({ role: "visitor", text });
    busy = true; render();
    try {
      const r = await fetch("/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text, sessionId, lang: lang(), history: msgs.slice(-7, -1).map(m => ({ role: m.role === "visitor" ? "user" : "assistant", text: m.text })) }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "error");
      sessionId = j.sessionId;
      if (typeof j.agentAvailable === "boolean") available = j.agentAvailable;
      msgs.push({ role: "bot", text: j.reply, actions: j.actions || [] });
    } catch (e) {
      msgs.push({ role: "bot", text: l.offline });
    }
    busy = false; render();
    const inp = document.getElementById("agentIn"); if (inp) inp.focus();
  }

  function render() {
    const l = S[lang()];
    if (!open) { root.innerHTML = `<button type="button" class="agentbtn" id="agentOpen"><span aria-hidden="true">✦</span><span class="agent-tx">${l.open}</span></button>`; return; }
    const body = msgs.map(m => `<div class="chatmsg ${m.role === "visitor" ? "me" : "bot"}">${esc(m.text)}${(m.actions || []).map(a => `<button type="button" class="agentact" data-act="${esc(JSON.stringify(a))}">${esc((a.label && a.label[lang()]) || a.type)}</button>`).join("")}</div>`).join("");
    root.innerHTML = `<div class="chatpanel agentpanel" role="dialog" aria-label="${esc(l.title)}">
      <div class="chathead"><b>${l.title}</b><button type="button" class="chatx" id="agentClose" aria-label="Close">✕</button></div>
      ${available === false ? `<div class="agentnote" role="status">${l.offline}</div>` : ""}
      <div class="chatmsgs" id="agentMsgs">${body}${busy ? `<div class="chatmsg bot">${l.busy}</div>` : ""}</div>
      <form class="chatform" id="agentForm"><input id="agentIn" placeholder="${esc(l.ph)}" maxlength="1000" autocomplete="off" ${busy ? "disabled" : ""}><button class="btn go" type="submit" style="min-height:48px" ${busy ? "disabled" : ""}>${l.send}</button></form>
    </div>`;
    const cm = document.getElementById("agentMsgs"); if (cm) cm.scrollTop = cm.scrollHeight;
  }

  root.addEventListener("click", e => {
    if (e.target.closest("#agentOpen")) { open = true; if (!msgs.length) msgs.push({ role: "bot", text: S[lang()].hello }); render(); const i = document.getElementById("agentIn"); if (i) i.focus(); return; }
    if (e.target.closest("#agentClose")) { open = false; render(); return; }
    const act = e.target.closest("[data-act]");
    if (act) { try { runAction(JSON.parse(act.dataset.act)); } catch (err) {} }
  });
  root.addEventListener("submit", e => {
    if (e.target.id !== "agentForm") return;
    e.preventDefault();
    const inp = document.getElementById("agentIn");
    const text = (inp && inp.value || "").trim();
    if (text && !busy) send(text);
  });

  render();
})();
