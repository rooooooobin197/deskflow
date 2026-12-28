// What Bit understands. No page code here, so node can test it (test_brain.js).
globalThis.BitBrain = (() => {
  const set = (s) => new Set(s.split(" "));
  const STOP = set("a an and any are am as at be been bit by can could did do does dont for from between does get got had has have hello help hey hi how long take i if in is it its know me mine my need of on or our please some tell than that the their them then there this to us was we were what when where which who why will with would you your about");
  const STATUS = "when complete completed completion done finish finished ready status update progress eta deliver delivered pending happening".split(" ");
  const GENERIC = set("request requests ticket tickets task tasks work job raised issue");
  const SHORT = { wen: "when", whn: "when", u: "you", r: "are", tkt: "ticket", req: "request", plz: "please", pls: "please", fb: "facebook", insta: "instagram", gads: "google ads", li: "linkedin" };
  const PLATFORMS = [["Google Ads", /\b(google ads|adwords)\b/], ["Meta", /\b(meta|facebook|instagram)\b/], ["LinkedIn", /\blinkedin\b/], ["TikTok", /\btik ?tok\b/], ["Snapchat", /\bsnap(chat)?\b/], ["Amazon", /\bamazon\b/], ["Microsoft Ads", /\b(microsoft|bing)\b/], ["YouTube", /\byoutube\b/], ["DV360", /\bdv360\b/], ["The Trade Desk", /\b(trade desk|ttd)\b/], ["Pinterest", /\bpinterest\b/], ["Reddit", /\breddit\b/], ["X Ads", /\b(twitter|x ads)\b/]];
  const TYPE_WORDS = [[/\bbug\b|broken|error/, "Bug Fix"], [/set ?up|install/, "Setup"], [/report/, "Report"],
    [/\bdata\b|export/, "Data Request"], [/access|login/, "Access Request"], [/design|banner/, "Design"]];

  const norm = (s) => String(s || "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const words = (s) => norm(s).split(" ").filter(Boolean).flatMap((w) => (Object.hasOwn(SHORT, w) ? SHORT[w].split(" ") : [w]));
  const single = (w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w); // "clicks" and "click" are one word
  const content = (s) => words(s).filter((w) => !STOP.has(w)).map(single);
  function distance(a, b) { // Damerau: a swapped pair counts as one slip
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }
  const near = (a, b) => a === b || (a.length >= 4 && b.length >= 3 && Math.abs(a.length - b.length) <= 2 &&
    (distance(a, b) <= (a.length >= 8 ? 2 : 1) || (a.length >= 5 && b.startsWith(a))));
  const isStatus = (w) => !STOP.has(w) && !GENERIC.has(w) && STATUS.some((k) => w === k || (k.length >= 4 && near(w, k))) || w === "when";

  const closed = (r) => r.state === "closed";
  const nice = (iso) => new Date(iso + "T00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const tw = (r) => `DF-${r.id} (${r.client})`;
  const late = (r, today) => r.state === "open" && r.sla.by < today;

  function describe(r, me, today) {
    if (closed(r)) return `${tw(r)} is closed: ${r.status}.`;
    if (r.state === "waiting") return `${tw(r)} is waiting for more information. Reply in its comments so the team can carry on.`;
    if (r.state === "paused") return `${tw(r)} is ${r.status.toLowerCase()}, so I cannot give a date yet. Ask in its comments if you need one.`;
    const who = r.assignee ? me.names?.[r.assignee] || r.assignee.split("@")[0] : "nobody yet";
    if (late(r, today)) return `${tw(r)} is past its SLA date of ${nice(r.sla.by)}. Status: ${r.status}, with ${who}. Write @ and a name in its comments to ask for an update.`;
    const soon = r.due && r.due < r.sla.by ? ` The requested date is ${nice(r.due)}, which is earlier than the SLA, so do not count on it.` : "";
    return `${tw(r)} should be done by ${nice(r.sla.by)}. Our SLA for ${r.types} is ${r.sla.days}. Status: ${r.status}, with ${who}.${soon}`;
  }

  // ---- which request is meant ----
  function find(asked, rows) {
    const q = asked.filter((w) => w.length > 1 && !GENERIC.has(w) && !isStatus(w));
    const parts = rows.map((r) => [r, [[content(r.client), 3], [content(r.types), 2], [content(r.details), 0.5]]]);
    const seen = (w) => parts.filter(([, p]) => p.some(([ws]) => ws.some((t) => near(w, t)))).length;
    const rare = new Map(q.map((w) => [w, Math.log(1 + rows.length / (seen(w) || 1))]));
    return parts.map(([r, p]) => {
      let score = 0, exact = true, named = false;
      for (const w of q) {
        const hit = p.find(([ws]) => ws.includes(w)) || p.find(([ws]) => ws.some((t) => near(w, t)));
        if (!hit) continue;
        score += hit[1] * rare.get(w);
        // a platform or kind of work inside a title does not name a client
        if (hit[1] === 3 && ![...PLATFORMS, ...TYPE_WORDS].some(([x, y]) => (x.test ? x : y).test(w))) named = true;
        if (hit[1] > 0.5 && !hit[0].includes(w)) exact = false;
      }
      return { r, score: score * (closed(r) ? 0.6 : 1), exact, named };
    }).filter((x) => x.score >= 1.5).sort((a, b) => b.score - a.score);
  }

  // ---- what we know about the platforms ----
  function index(knowledge) {
    const phrases = knowledge.flatMap(([asks, text], n) => asks.split("|").map((p) => ({ n, say: p, text, words: [...new Set(content(p))] })));
    const df = new Map();
    for (const p of phrases) for (const w of p.words) df.set(w, (df.get(w) || 0) + 1);
    return { phrases, df };
  }
  function recall(asked, { phrases, df }) {
    const weight = (w) => Math.log(1 + phrases.length / (df.get(w) || 1));
    const sum = (ws) => ws.reduce((t, w) => t + weight(w), 0);
    const q = [...new Set(asked.map((w) => df.has(w) || w.length < 4 ? w : [...df.keys()].find((k) => near(w, k)) || w))];
    if (!q.length) return [];
    const best = new Map();
    for (const p of phrases) {
      const same = sum(p.words.filter((w) => q.includes(w)));
      if (!same) continue;
      const score = (same / sum(p.words)) * (0.4 + 0.6 * (same / sum(q)));
      if (score > (best.get(p.n)?.score || 0)) best.set(p.n, { ...p, score });
    }
    return [...best.values()].sort((a, b) => b.score - a.score);
  }

  const pickText = (t) => (Array.isArray(t) ? t[Math.floor(Math.random() * t.length)] : t);
  const option = (label, send = label) => ({ label, send });
  const pickRow = (r) => option(`DF-${r.id} ${r.client}`, `DF-${r.id}`);
  const asQuestion = (s) => s[0].toUpperCase() + s.slice(1);

  // Returns answer(question, ctx) and remembers what Bit last asked.
  function create(knowledge = []) {
    const known = index(knowledge);
    let pending = null; // {yes: "text to send"}, {describe: true} or {message: true}
    let lastAsked = "", about = null; // what to tell the team if they are asked to step in
    const CONTACT = /\b(contact|reach out to|get back to|call|ping|email|mail) (me|us)\b|\b(contact|ask|tell|email|mail|message|ping|inform) (the team|someone|them)\b|\b(talk|speak|chat) (to|with) (a |an |the )?(human|person|someone|team)\b|^contact\b/;

    function contactOptions(me, row, message) {
      const slug = row?.slug || me.desk?.slug || me.desks?.[0]?.slug;
      return (me.contacts?.[slug] || []).map((c) => ({ label: `Contact ${c.name} (${c.email})`, mail: { to: c.email, desk: slug, request: row?.id, question: message.slice(0, 300) } }));
    }

    return function answer(question, ctx) {
      const { me, rows, here, today } = ctx;
      const was = pending;
      pending = null;
      const q = norm(question), all = words(question);
      const reply = (text, options = [], next = null, links = []) => ((pending = next), { text, options, links });
      // one request: say when, link to it, and offer to bring in a person
      const show = (r) => {
        about = r;
        const offer = closed(r) ? [] : contactOptions(me, r, lastAsked || `When will DF-${r.id} be done?`);
        return reply(describe(r, me, today) + (offer.length ? "\n\nWant me to contact someone about this?" : ""), offer, null,
          [{ label: `Open DF-${r.id}`, href: `/deskflow/projects/${r.slug}#/r/${r.id}` }]);
      };
      const tell = (message, row) => {
        const offer = contactOptions(me, row, message);
        if (!offer.length) return reply("Open a project first, then ask me again.");
        return reply(`Who should I email? They will get: "${message}"${row ? ` about ${tw(row)}` : ""}, with your name.`, offer);
      };
      if (was?.yes && /^(yes|yeah|yep|yup|ya|sure|ok|okay|correct)$/.test(q)) return answer(was.yes, ctx);
      if (/^(no|nope|nah)$/.test(q) && was) return reply("Okay. Tell me in your own words: the client name, the type of work, or the platform.", [], { describe: true });
      const open = rows.filter((r) => !closed(r));
      const numbered = q.match(/\b(?:df|ticket|request|task) ?(\d+)\b/)?.[1] || question.match(/#(\d+)/)?.[1];
      if (was?.message) return tell(question.trim(), about);
      if (CONTACT.test(q)) {
        const row = rows.find((r) => r.id === Number(numbered)) || find(content(question), open).find((h) => h.named)?.r || about || here;
        // "contact me" alone says nothing, so pass on what they asked before
        const bare = content(question).every((w) => /^(contact|reach|out|back|call|ping|email|mail|ask|tell|message|inform|talk|speak|chat|human|person|someone|team|them|want)$/.test(w));
        const message = bare ? lastAsked : question.trim();
        return message ? tell(message, row) : reply("Sure. What should I tell them? Type your question.", [], { message: true });
      }
      if (!/^(df ?\d+|yes|no)$/.test(q)) { lastAsked = question.trim(); about = null; }
      const list = (rs) => rs.slice().sort((a, b) => a.sla.by.localeCompare(b.sla.by));

      const number = numbered;
      if (number) {
        const r = rows.find((row) => row.id === Number(number));
        return r ? show(r) : reply(`I cannot find DF-${number} among the requests you can see. What was it about?`, [], { describe: true });
      }
      if (/^(hi|hii+|hello|hey)( bit| there)?( how are you)?$|^how are you\b/.test(q)) return reply("Hello! Ask me about one of your requests, our SLAs, or any ad platform.");
      if (/^(thanks?|thank you|thx|ty|great|cool|nice|perfect)( bit| so much| a lot)?$/.test(q)) return reply("Any time.");
      if (/^(bye|goodbye|see you)\b/.test(q)) return reply("Bye! I will be hovering here.");
      if (/\bwho are you\b|\byour name\b|\bwhat can you do\b|^help$/.test(q)) return reply("I am Bit. I can find your requests and say when they are due, give SLAs, and answer questions on the ad platforms.");

      if (/\b(raise|create|submit|open|log) (a |an |new |my )*(request|ticket|task)\b/.test(q)) return reply("Press Create at the top of the page, fill in the form and submit. I can tell you the due date once it is in.");
      const mentions = PLATFORMS.filter(([, re]) => re.test(all.join(" ")));
      const asked = content(question).filter((w) => !near(w, "help"));
      const facts = recall(asked, known);
      const asksStatus = all.some(isStatus) || !!was?.describe;
      const aboutMine = /\b(my|our)\b.*\b(request|ticket|task)\w*\b|\b(request|ticket|task)\b/.test(q);
      const howTo = /^(so |and |ok )?(how|what|why|whats|explain|difference|should|can i|do i|is it)\b/.test(q) && !aboutMine;
      const know = (f) => reply(pickText(f.text));
      if (howTo && !/\bsla\b|how long|turnaround|overdue|status/.test(q) && facts[0]?.score >= 0.6) return know(facts[0]);

      if (/\boverdue\b|\blate\b|\bdelayed?\b|\bbreach/.test(q) && !/\bhow\b/.test(q)) {
        const past = open.filter((r) => late(r, today));
        return past.length ? reply(`${past.length} past SLA:\n` + past.slice(0, 6).map((r) => `${tw(r)}, was due ${nice(r.sla.by)}`).join("\n"), past.slice(0, 4).map(pickRow)) : reply("Nothing is past its SLA.");
      }
      const slas = me.desk?.sla || {};
      const type = Object.keys(slas).find((name) => q.includes(norm(name))) || TYPE_WORDS.find(([re, name]) => slas[name] && re.test(q))?.[1];
      if (/\bsla\b|\bturnaround\b|\btimeline\b/.test(q) || (/how (long|many days)/.test(q) && (type || aboutMine) && !mentions.length)) {
        if (type) return reply(`${type}: ${slas[type]} from the day it is raised.`);
        const lines = Object.entries(slas).map(([name, days]) => `${name}: ${days}`).join("\n");
        return reply(lines ? `${me.desk.name} SLAs:\n${lines}` : "Open a project first and I will tell you its SLAs.");
      }

      const found = find(asked, rows);
      // open work first; a closed request only counts when its client was named
      const hits = found.some((h) => !closed(h.r)) ? found.filter((h) => !closed(h.r)) : found.filter((h) => h.named);
      if (here && asksStatus && /\b(this|it)\b/.test(q) && !hits[0]?.named) return show(here);
      if (hits.length && (asksStatus || aboutMine || hits[0].named && asked.length <= 3 && !howTo && !mentions.length)) {
        const top = hits.filter((h) => h.score >= hits[0].score * 0.8);
        if (top.length === 1 && top[0].exact) return show(top[0].r);
        if (top.length === 1) return reply(`Did you mean ${tw(top[0].r)}?`, [option("Yes", `DF-${top[0].r.id}`), option("No")], { yes: `DF-${top[0].r.id}` });
        return reply(`I found ${top.length} that could be it. Did you mean one of these?`, top.slice(0, 4).map((h) => pickRow(h.r)), { describe: true });
      }
      if (asksStatus && !(facts[0]?.score >= 0.55 && !aboutMine)) {
        if (!open.length) return reply("All clear. Nothing open.");
        const vague = asked.every((w) => GENERIC.has(w) || isStatus(w));
        if (vague && !was?.describe) {
          if (open.length === 1) return show(open[0]);
          return reply(`${open.length} are open. Which one do you mean? Tap it, or tell me the client or type of work.`, list(open).slice(0, 4).map(pickRow), { describe: true });
        }
        return reply("I could not find a request matching that. What is the client name, or the type of work?", list(open).slice(0, 3).map(pickRow), was?.describe ? null : { describe: true });
      }

      const onlyPlatform = mentions.length && asked.every((w) => PLATFORMS.some(([, re]) => re.test(w)) || w === "ad");
      if (onlyPlatform) {
        const p = mentions[0][0];
        return reply(`What do you need on ${p}: tracking, campaign setup, or fixing performance?`, [option(`${p} tracking`), option(`${p} campaign setup`), option(`${p} not performing`)]);
      }
      if (facts[0]?.score >= 0.72) return know(facts[0]);
      if (facts[0]?.score >= 0.35) {
        const some = facts.filter((f) => f.score >= facts[0].score * 0.75).slice(0, 3);
        return reply("I am not fully sure what you mean. Did you mean one of these?", some.map((f) => option(asQuestion(f.say))), { yes: some[0].say });
      }
      return reply("I did not get that yet. Is it about one of your requests, our SLAs, or an ad platform?",
        [option("One of my requests", "when will my request be done"), option("Our SLAs", "what is our SLA"), option("An ad platform", "which platform help"), ...contactOptions(me, null, question.trim())]);
    };
  }
  return { create, near };
})();
