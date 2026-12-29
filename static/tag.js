// Bit, the DeskFlow robot. Self-contained: it watches the page, app.js knows nothing about it.
(() => {
  // One drawing only. draw() places every part from a turn angle, so front to side is continuous.
  const eye = (side) => `<g class="eye ${side}"><ellipse class="open" rx="8" ry="10" fill="#f39c12"/>
<path class="arc" fill="none" stroke="#f39c12" stroke-width="4" stroke-linecap="round"/></g>`;
  const limb = (side) => `<g class="arm ${side}"><ellipse rx="8" ry="18" cy="14" fill="#d5d9df" stroke="#aeb4bd" stroke-width="1.5"/></g>`;
  const ear = (side) => `<g class="ear ${side}"><ellipse class="cup" ry="15" fill="#d5d9df" stroke="#aeb4bd" stroke-width="1.5"/><ellipse class="lamp" ry="6" fill="#f39c12"/></g>`;
  const ART = `<svg viewBox="0 0 160 200" aria-hidden="true">
<defs><linearGradient id="bit-shell" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fbfcfd"/><stop offset="1" stop-color="#cfd4da"/></linearGradient>
<radialGradient id="bit-jet"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#f39c12" stop-opacity="0"/></radialGradient></defs>
<ellipse class="shadow" cx="80" cy="195" rx="34" ry="4.5" fill="#000" opacity=".25"/>
<g class="bot">
<ellipse class="jet" cx="80" cy="172" rx="18" ry="12" fill="url(#bit-jet)"/>
<g class="behind"></g>
<g class="torso">
  <rect class="pack" y="112" height="34" rx="8" fill="#b9c0c9"/>
  <path class="body" fill="url(#bit-shell)" stroke="#aeb4bd" stroke-width="1.5"/>
  <ellipse class="core" cy="130" ry="8" fill="#f39c12"/>
</g>
<g class="head">
  <path class="stalk" fill="none" stroke="#9aa0a6" stroke-width="3" stroke-linecap="round"/><circle class="tip" r="6" fill="#f39c12"/>
  <ellipse class="skull" cx="80" cy="62" rx="46" ry="40" fill="url(#bit-shell)" stroke="#aeb4bd" stroke-width="1.5"/>
  <rect class="visor" y="42" height="42" fill="#15171a"/>
  ${eye("l")}${eye("r")}
</g>
<g class="ahead">${limb("l")}${limb("r")}${ear("l")}${ear("r")}</g>
<g class="ticket"><rect x="56" y="126" width="48" height="28" rx="5" fill="#fff" stroke="#f39c12" stroke-width="3"/><path d="M65 136h30M65 144h19" stroke="#8c8c8c" stroke-width="3.5" stroke-linecap="round"/></g>
</g>
<g class="zzz" fill="#8c8c8c" font-weight="700"><text x="128" y="44" font-size="20">z</text><text x="142" y="26" font-size="15">z</text></g>
<g class="party" fill="#f39c12"><circle cx="22" cy="40" r="5"/><circle cx="138" cy="30" r="4"/><circle cx="44" cy="10" r="3.5"/><circle cx="118" cy="8" r="5" fill="#3f6a92"/><circle cx="10" cy="120" r="3.5" fill="#3f6a92"/><circle cx="150" cy="96" r="4"/></g>
</svg>`;

  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    e.append(...kids);
    return e;
  };
  const signedIn = !document.body.classList.contains("signin");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pet = el("div", { class: "pet" });
  const bubble = el("div", { class: "bubble", role: "status" });
  const dog = el("button", { type: "button", class: "dog", "aria-label": "Bit, the DeskFlow robot. Press to chat." });
  dog.innerHTML = ART; // fixed artwork from this file, never data from the page
  bubble.hidden = true;
  pet.append(bubble, dog);
  const floor = el("div", { class: "floor", "aria-hidden": "true" });
  document.body.append(floor, pet);

  // ---------- moods and talking ----------
  let moodTimer, talkTimer, napTimer;
  const MOODS = ["happy", "fetch", "party-on", "asleep"];
  function mood(name, ms) {
    clearTimeout(moodTimer);
    pet.classList.remove(...MOODS);
    void pet.offsetWidth; // restart the animation if it is already running
    if (name) { stop(); pet.classList.add(name); }
    if (name && ms) moodTimer = setTimeout(() => pet.classList.remove(name), ms);
  }
  function say(text, ms = 5000) {
    clearTimeout(talkTimer);
    pet.classList.toggle("flip", pet.getBoundingClientRect().left > innerWidth - 260);
    bubble.textContent = text;
    bubble.hidden = false;
    talkTimer = setTimeout(() => (bubble.hidden = true), ms);
  }

  // ---------- flying about ----------
  let x = null, tx = 0, vx = 0, h = 0, th = 0, vh = 0, yaw = 0, vyaw = 0, spun = 0;
  let walkTimer, lastWord = 0, look = { x: 0, y: 0 };
  const lane = () => [8, Math.max(8, innerWidth - dog.offsetWidth - (signedIn ? 150 : 16))];
  const $ = (sel) => dog.querySelector(sel);
  const set = (node, attrs) => { for (const k in attrs) node.setAttribute(k, typeof attrs[k] === "number" ? attrs[k].toFixed(2) : attrs[k]); };
  const svg = $("svg"), bot = $(".bot"), head = $(".head"), behind = $(".behind"), ahead = $(".ahead"), body = $(".body"), visor = $(".visor");
  const eyes = [[$(".eye.l"), -0.38], [$(".eye.r"), 0.38]], sides = [[$(".arm.l"), $(".ear.l"), -Math.PI / 2], [$(".arm.r"), $(".ear.r"), Math.PI / 2]];
  const has = (name) => pet.classList.contains(name);

  // t: seconds. turn: 0 faces you, +-1.3 is a side profile, 2*PI is a full spin.
  function draw(t, turn) {
    const q = Math.atan2(Math.sin(turn), Math.cos(turn)); // wrapped to -PI..PI
    const lean = Math.max(-9, Math.min(9, vx * 0.11)), bob = still ? 0 : Math.sin(t * 2.1) * (has("asleep") ? 1.5 : 4);
    set(bot, { transform: `translate(0 ${bob.toFixed(2)}) rotate(${lean.toFixed(2)} 80 120)` });

    // body: a little narrower side on; the chest light and the back pack travel round it
    const w = 27 + 7 * Math.abs(Math.cos(q)), s = Math.sin(q);
    set(body, { d: `M${80 - w} 114Q${80 - w} 104 80 104T${80 + w} 114Q${80 + w * 0.9} 166 80 166T${80 - w} 114Z` });
    set($(".core"), { cx: 80 + s * w * 0.8, rx: 8 * Math.max(0, Math.cos(q)) });
    set($(".pack"), { x: 80 - s * (w - 2) - 9 * Math.abs(s), width: 18 * Math.abs(s) });

    // face: the part of the visor on the near half of the head
    const tilt = has("asleep") ? 7 : look.y * 3 * Math.max(0, Math.cos(q));
    set(head, { transform: `translate(0 ${(tilt - bob * 0.25).toFixed(2)})` });
    const from = Math.max(-Math.PI / 2, q - 0.95), to = Math.min(Math.PI / 2, q + 0.95);
    const x1 = 80 + 42 * Math.sin(from), x2 = to > from ? 80 + 42 * Math.sin(to) : x1;
    set(visor, { x: x1, width: x2 - x1, rx: Math.min(20, (x2 - x1) / 2) });

    const shut = has("asleep") || (!still && t % 4.6 < 0.14), glad = has("happy") || has("fetch") || has("party-on");
    for (const [node, at] of eyes) {
      const c = Math.cos(q + at), ex = 80 + 39 * Math.sin(q + at) + look.x * 3 * Math.max(0, c);
      set(node, { transform: `translate(${ex.toFixed(2)} ${(63 + look.y * 2).toFixed(2)}) scale(${Math.max(0, c).toFixed(3)} 1)`, display: c > 0.08 ? "" : "none" });
      set(node.querySelector(".open"), { display: shut || glad ? "none" : "", ry: has("listening") ? 12 : 10 });
      set(node.querySelector(".arc"), { d: shut ? "M-8 0Q0 6 8 0" : "M-8 4Q0 -9 8 4", display: shut || glad ? "" : "none" });
    }

    // ears and arms sit on the sides, and pass in front of or behind as he turns
    for (const [arm, earNode, at] of sides) {
      const depth = Math.cos(q + at), side = Math.sin(q + at), layer = depth > -0.02 ? ahead : behind;
      if (arm.parentNode !== layer) layer.append(arm, earNode);
      set(earNode, { transform: `translate(${(80 + 46 * side).toFixed(2)} ${(62 + tilt - bob * 0.25).toFixed(2)})` });
      set(earNode.querySelector(".cup"), { rx: 5 + 9 * Math.abs(depth) });
      set(earNode.querySelector(".lamp"), { rx: 6 * Math.max(0, depth) });
      const swing = Math.max(-38, Math.min(38, vx * 0.45)) + (still ? 0 : Math.sin(t * 2.1 + at) * 3) - (glad ? 45 * Math.sign(side || at) : side * 14);
      set(arm, { transform: `translate(${(80 + (w + 7) * side).toFixed(2)} 112) rotate(${swing.toFixed(2)})` });
    }

    // the antenna trails behind the movement
    const bend = Math.max(-16, Math.min(16, -vx * 0.18)) + (has("asleep") ? 14 : 0), top = has("asleep") ? 11 : 6;
    set($(".stalk"), { d: `M80 23Q80 16 ${(80 + bend).toFixed(2)} ${top + 4}` });
    set($(".tip"), { cx: 80 + bend, cy: top, r: has("listening") ? 7 + Math.sin(t * 9) : 6 });

    const up = (h * 160) / (svg.clientWidth || 92); // the shadow stays on the floor
    set($(".shadow"), { transform: `translate(0 ${up.toFixed(2)})`, rx: Math.max(14, 34 - up * 0.12 - bob), opacity: Math.max(0.08, 0.26 - up * 0.001) });
    set($(".jet"), { ry: 9 + Math.min(8, Math.abs(vx) * 0.05 + Math.max(0, vh) * 0.2) + (still ? 0 : Math.sin(t * 23) * 1.2) });
  }

  // A critically damped spring: it speeds up and settles gently, with no snap at either end.
  function spring(at, v, goal, k, max, dt) {
    v += (k * (goal - at) - 2 * Math.sqrt(k) * v) * dt;
    v = Math.max(-max, Math.min(max, v));
    return [at + v * dt, v];
  }
  let last = 0, party0 = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const t = now / 1000, dt = Math.min(0.05, t - (last || t));
    last = t;
    if (has("off")) return;
    if (busy()) tx = x; // hold still while someone is reading or pointing at him
    [x, vx] = spring(x, vx, tx, 1.6, 90, dt);
    [h, vh] = spring(h, vh, has("asleep") ? 0 : th + (has("party-on") ? 40 : 0), 3, 80, dt);
    // turn towards the way he is heading; at rest, face you and glance at the pointer
    const heading = Math.abs(vx) > 6 ? Math.max(-1.3, Math.min(1.3, vx / 40)) : look.x * 0.4;
    [yaw, vyaw] = spring(yaw, vyaw, heading, 14, 5, dt);
    if (has("party-on")) party0 ||= t; else party0 = 0;
    const p = party0 ? Math.min(1, (t - party0) / 1.8) : 0;
    spun = 2 * Math.PI * p * p * (3 - 2 * p);
    pet.style.transform = `translate(${x.toFixed(2)}px, ${(-h).toFixed(2)}px)`;
    draw(t, yaw + spun);
  }
  function place(to) {
    x = tx = to;
    vx = 0;
    pet.style.transform = `translate(${x}px, ${-h}px)`;
  }
  const stop = () => { tx = x; };
  const busy = () => !bubble.hidden || (panel && !panel.hidden) || pet.matches(":hover, :focus-within") ||
    document.querySelector(".drawer") || /^(TEXTAREA|INPUT|SELECT)$/.test(document.activeElement?.tagName) || MOODS.some((m) => pet.classList.contains(m));
  function wander(wait = 6000 + Math.random() * 6000) {
    clearTimeout(walkTimer);
    walkTimer = setTimeout(() => {
      wander();
      if (still || document.hidden || busy() || pet.classList.contains("off")) return;
      const [min, max] = lane();
      // sometimes just up or down, otherwise across as well
      if (Math.random() < 0.75) tx = Math.min(max, Math.max(min, x + (Math.random() < 0.5 ? -1 : 1) * (140 + Math.random() * 300)));
      th = Math.random() < 0.4 ? 0 : 20 + Math.random() * 90;
      if (Date.now() - lastWord > 40000) setTimeout(() => { if (Math.abs(vx) < 8) chatter(); }, 5000);
    }, wait);
  }

  // ---------- what Bit knows ----------
  let facts = null;
  async function load() {
    const get = async (url) => { const res = await fetch(url); if (!res.ok) throw new Error(); return res.json(); };
    // the project in the address, else everything this person can see
    const slug = location.pathname.match(/\/projects\/([a-z0-9-]+)/)?.[1];
    const q = slug ? "?desk=" + slug : "";
    const [me, rows] = await Promise.all([get("/deskflow/api/me" + q), get("/deskflow/api/requests" + q)]);
    facts = { me, rows, at: Date.now() };
    return facts;
  }
  const fresh = () => (facts && Date.now() - facts.at < 15000 ? facts : load());
  const closed = (r) => r.state === "closed";
  const today = () => new Date().toLocaleDateString("en-CA");
  const nice = (iso) => new Date(iso + "T00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const tw = (r) => `DF-${r.id} (${r.client})`;
  const late = (r) => r.state === "open" && r.sla.by < today();

  // the thinking is in brain.js; here we only fetch what it needs
  let brain = null;
  async function answer(question) {
    try {
      const data = await fresh();
      brain ||= BitBrain.create(await fetch("/deskflow/api/knowledge").then((res) => (res.ok ? res.json() : [])));
      const here = data.rows.find((r) => r.id === Number(location.hash.match(/\/(\d+)$/)?.[1]));
      return brain(question, { ...data, here, today: today() });
    } catch { return { text: "I could not reach the requests just now. Try again in a moment.", options: [] }; }
  }

  async function chatter() {
    lastWord = Date.now();
    try {
      const { rows } = await fresh();
      const open = rows.filter((r) => !closed(r));
      const past = open.filter(late).length;
      const lines = [open.length ? `${open.length} open ${open.length === 1 ? "request" : "requests"}.` : "All clear. Nothing open!",
        "Ask me when your request will be done.", "Type @ in a comment to tag someone."];
      if (past) lines.push(`${past} past SLA. Want the list? Ask me.`);
      say(lines[Math.floor(Math.random() * lines.length)]);
    } catch { /* quiet: small talk is not worth an error */ }
  }

  // ---------- chat ----------
  let panel = null, log, input;
  if (signedIn) {
    const open = el("button", { type: "button", class: "btn quiet chat-open", "aria-expanded": "false" }, "Ask Bit");
    log = el("div", { class: "chat-log", role: "log", "aria-live": "polite" });
    input = el("input", { type: "text", maxlength: "300", placeholder: "Ask about a request or a platform", "aria-label": "Ask Bit" });
    const hide = el("button", { type: "button", class: "plain" });
    const close = el("button", { type: "button", class: "plain", "aria-label": "Close chat" }, "✕");
    const chips = el("div", { class: "chips" }, ...["When will my request be done?", "What is our SLA?", "Is anything overdue?"].map((t) => {
      const c = el("button", { type: "button" }, t);
      c.addEventListener("click", () => ask(t));
      return c;
    }));
    const form = el("form", {}, input, el("button", { type: "submit", class: "btn" }, "Send"));
    panel = el("section", { class: "chat", "aria-label": "Chat with Bit" }, el("header", {}, el("b", {}, "Bit"), hide, close), log, chips, form);
    panel.hidden = true;
    document.body.append(panel, open);
    const add = (who, text) => { const p = el("p", { class: who }, text); log.append(p); log.scrollTop = log.scrollHeight; return p; };
    const hidden = (off) => {
      stop();
      pet.classList.toggle("off", off);
      floor.hidden = off;
      hide.textContent = off ? "Show Bit" : "Hide Bit";
      localStorage.setItem("tag-hidden", off ? "1" : "");
    };
    hidden(!!localStorage.getItem("tag-hidden"));
    hide.addEventListener("click", () => hidden(!pet.classList.contains("off")));
    const toggle = (show) => {
      panel.hidden = !show;
      open.setAttribute("aria-expanded", String(show));
      if (!show) return open.focus();
      bubble.hidden = true;
      stop();
      if (!log.childElementCount) add("tag", "Hello, I am Bit. Ask me when a request will be done, or anything about the ad platforms.");
      input.focus();
    };
    let asking = Promise.resolve(); // answers arrive in the order asked
    function show(bubble, said, links) {
      bubble.textContent = said;
      for (const link of links) {
        const a = el("a", { class: "go", href: link.href }, link.label);
        a.addEventListener("click", () => innerWidth < 901 && toggle(false));
        bubble.append(a);
      }
    }
    async function send({ label, mail }) {
      log.querySelector(".picks")?.remove(); // one tap, one email
      add("you", label);
      const reply = add("tag", "Sending\u2026");
      try {
        const res = await fetch("/deskflow/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(mail) });
        const data = await res.json();
        reply.textContent = res.ok ? `Done. I emailed ${mail.to}, and their reply will come to your inbox.` : data.error;
      } catch { reply.textContent = "The email did not go. Please try again."; }
      log.scrollTop = log.scrollHeight;
    }
    function ask(text) {
      add("you", text);
      const reply = add("tag", "Checking…");
      asking = asking.then(async () => {
        const { text: said, options, links = [] } = await answer(text);
        show(reply, said, links);
        log.querySelector(".picks")?.remove(); // only the latest question can be answered by tapping
        if (options.length) log.append(el("div", { class: "picks chips" }, ...options.map((o) => {
          const b = el("button", { type: "button" }, o.label);
          b.addEventListener("click", () => (o.mail ? send(o) : ask(o.send)));
          return b;
        })));
        log.scrollTop = log.scrollHeight;
      });
    }
    form.addEventListener("submit", (e) => { e.preventDefault(); const text = input.value.trim(); input.value = ""; if (text) ask(text); });
    open.addEventListener("click", () => toggle(panel.hidden));
    close.addEventListener("click", () => toggle(false));
    panel.addEventListener("keydown", (e) => e.key === "Escape" && toggle(false));
    dog.addEventListener("click", () => toggle(true));
  } else {
    dog.addEventListener("click", () => { mood("happy", 1400); say("Sign in and I will fetch your requests."); });
  }
  addEventListener("keydown", (e) => e.key === "Escape" && (bubble.hidden = true));
  addEventListener("resize", () => { const [min, max] = lane(); place(Math.min(max, Math.max(min, x))); });

  // eyes and head follow the pointer
  function nap() {
    clearTimeout(napTimer);
    if (pet.classList.contains("asleep")) pet.classList.remove("asleep");
    napTimer = setTimeout(() => { if (!busy()) mood("asleep"); }, 90000);
  }
  addEventListener("pointermove", (e) => {
    nap();
    const box = dog.getBoundingClientRect();
    const dx = e.clientX - (box.left + box.width / 2), dy = e.clientY - (box.top + box.height / 3);
    look = { x: Math.max(-1, Math.min(1, dx / 500)), y: Math.max(-1, Math.min(1, dy / 400)) };
  }, { passive: true });
  addEventListener("keydown", nap);

  // antenna alert while you write
  const writing = (e) => /^(TEXTAREA|INPUT)$/.test(e.target.tagName) && e.target.type !== "checkbox" && e.target.type !== "radio";
  addEventListener("focusin", (e) => writing(e) && pet.classList.add("listening"));
  addEventListener("focusout", () => pet.classList.remove("listening"));

  // good news: a party for Completed, a fetch for anything saved
  const party = () => { facts = null; mood("party-on", 2600); say("Good job! One less to chase.", 3000); };
  addEventListener("change", (e) => e.target.matches?.('select[aria-label^="Status"]') && e.target.value === "Completed" && party(), true);
  const toast = document.getElementById("toast");
  if (toast) new MutationObserver(() => {
    const text = toast.textContent;
    facts = null;
    if (/moved to Completed/.test(text)) party();
    else if (/saved|posted|moved|raised|created/i.test(text) && !pet.classList.contains("party-on")) mood("fetch", 2200);
  }).observe(toast, { childList: true, characterData: true, subtree: true });

  nap();
  place(signedIn ? 46 : Math.max(8, innerWidth - 180));
  if (!signedIn) { mood("happy", 2500); say("Hi, I am Bit. I keep track of your requests."); }
  if (still) draw(0, 0);
  else requestAnimationFrame(frame);
  wander();
})();
