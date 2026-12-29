"use strict";
// All user text goes into the page as text nodes (never innerHTML).
const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter((c) => c !== false && c != null));
  return el;
}

const ICONS = {
  board: "M4 4h4v16H4zM10 4h4v11h-4zM16 4h4v7h-4z",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  mine: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20c1-4 4-5 7-5s6 1 7 5",
  plus: "M12 5v14M5 12h14",
  history: "M12 7v5l3 2M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4",
  time: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c.8-4 3.5-5 6-5s5.2 1 6 5M16 5a3 3 0 0 1 0 6M18 15c2 .6 2.6 2.4 3 5",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  Urgent: "M6 11l6-6 6 6M6 18l6-6 6 6",
  Important: "M5 9h14M5 15h14",
  "Nice to Have": "M6 9l6 6 6-6",
};
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.appendChild(document.createElementNS(ns, "path")).setAttribute("d", ICONS[name]);
  return svg;
}

// the Auth light/dark choice is shared: same site, same saved setting
const theme = (value) => (document.documentElement.dataset.theme = value);
theme(localStorage.getItem("deskflow-theme") === "light" ? "light" : "dark");
$("theme").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("deskflow-theme", next);
  theme(next);
});

let me, desk; // desk: the project in the address, null on the All projects and Control centre pages
const ROOT = "/deskflow";
const projectUrl = (slug, hash = "") => `${ROOT}/projects/${slug}${hash}`;
const here = () => location.pathname.slice(ROOT.length).replace(/\/$/, "") || "/";
const proper = (text) => text.split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
// full name where Auth has given one, else the first part of the address
const who = (email) => (email ? me?.names?.[email.toLowerCase()] || proper(email.split("@")[0]) : "");
const today = () => new Date().toLocaleDateString("en-CA");
const fmtDay = (iso) => new Date(iso + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
function ago(t) {
  const s = Date.now() / 1000 - t;
  const [n, unit] = s < 3600 ? [Math.floor(s / 60), "minute"] : s < 86400 ? [Math.floor(s / 3600), "hour"] : [Math.floor(s / 86400), "day"];
  if (s < 60) return "just now";
  if (s > 86400 * 14) return fmtDay(new Date(t * 1000).toLocaleDateString("en-CA"));
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
const when = (t) => h("time", { title: fmtTime(t) }, ago(t));
const fmtTime = (t) => new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// r.state is what the desk says the status means: open, waiting, paused or closed
const closed = (r) => r.state === "closed";
// overdue follows the team's SLA, not the requested date; the clock waits while we wait
const paused = (r) => r.state === "waiting" || r.state === "paused";
const overdue = (r) => !closed(r) && !paused(r) && r.sla.by < today();
const slug = (text) => text.toLowerCase().replaceAll(" ", "-");
// the first three priorities and the usual statuses have their own colours; renamed ones take their kind's
const priorityNames = ["Urgent", "Important", "Nice to Have"];
const statusClass = (name, kind) => `${slug(name)} k-${kind}`;
const badge = (r) => h("span", { class: "badge " + statusClass(r.status, r.state) }, r.status);
const key = (r) => "DF-" + r.id;
const priority = (p, label, config = desk?.config) => {
  const at = config ? config.priorities.findIndex((x) => x.name === p) : priorityNames.indexOf(p);
  const look = priorityNames[Math.max(0, Math.min(2, at))];
  return h("span", { class: "priority " + slug(look), title: p }, icon(look), label ? p : h("span", { class: "sr" }, p));
};
const dueText = (r, sla = "SLA ") => h("span", { class: overdue(r) ? "overdue" : "due" }, (overdue(r) ? "Overdue " : paused(r) ? "Paused, " : sla) + fmtDay(r.sla.by));
// for places already labelled SLA
const slaDate = (r) => dueText(r, "");
function avatar(name) {
  if (!name) return h("span", { class: "avatar none", title: "Unassigned" }, "?");
  const tone = [...name].reduce((n, c) => n + c.charCodeAt(0), 0) % 5;
  return h("span", { class: "avatar av" + tone, title: who(name), "aria-hidden": "true" }, (who(name).includes(" ") ? who(name).split(" ").slice(0, 2).map((w) => w[0]).join("") : who(name).slice(0, 2)).toUpperCase());
}
const empty = (title, text, action) => h("div", { class: "empty" }, h("strong", {}, title), h("p", {}, text), action);
const newButton = () => h("a", { class: "btn", href: "#/new" }, "Create request");
const projects = () => h("a", { href: ROOT + "/projects" }, "Projects");
const head = (title, sub, trail = desk && h("a", { href: projectUrl(desk.slug) }, desk.name)) =>
  h("div", { class: "pagehead" }, h("p", { class: "crumbs" }, projects(), trail ? [" / ", trail] : null), h("h1", {}, title), sub ? h("p", {}, sub) : null);

async function api(path, body) {
  const res = await fetch(ROOT + path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) location.reload(); // shows sign-in at this same address
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 5000);
}

// where the list currently lives ("all", "mine"), so a row opens beside it
let base = "all", selected = 0;
// whoever already has a request stays listed, even if they no longer take new ones
const assignees = (now) => [["", "Unassigned"], ...[...new Set([...desk.assignable, now].filter(Boolean))].map((m) => [m, who(m)])];
const spent = (minutes) => [Math.floor(minutes / 60) && Math.floor(minutes / 60) + "h", minutes % 60 && (minutes % 60) + "m"].filter(Boolean).join(" ") || "0h";
const statuses = () => desk.config.statuses.map((s) => [s.name, s.name]);
const mine_ = (path) => `${path}${path.includes("?") ? "&" : "?"}desk=${desk.slug}`;
function picker(r, label, name, options) {
  return h("select", { "aria-label": `${label} of DF-${r.id}`, onchange: async (e) => {
    try {
      await api(`/api/requests/${r.id}/update`, { [name]: e.target.value });
      await render();
      toast(`DF-${r.id} saved.`);
    } catch (err) { toast(err.message); }
  } }, options.map(([value, text]) => h("option", { value, selected: r[name] === value }, text)));
}

function table(rows, emptyText = "Change the search or the filters.") {
  if (!rows.length) return empty("No requests", emptyText);
  const status = (r) => {
    if (!desk.team) return badge(r);
    const el = picker(r, "Status", "status", statuses());
    el.className = "status " + statusClass(r.status, r.state);
    return el;
  };
  return h("div", { class: "grid" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Work", "Priority", "Assignee", "Status", "Updated", "SLA"].map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", {}, rows.map((r) => h("tr", { class: r.id === selected ? "selected" : "" },
      h("td", { class: "wide" }, h("a", { href: `#/${base}/${r.id}` }, h("span", { class: "key" }, key(r)), r.client, " ", h("span", { class: "sub" }, r.types)), r.reply ? h("span", { class: "flag" }, "New reply") : null),
      h("td", {}, priority(r.priority, true)),
      h("td", {}, h("span", { class: "person" }, avatar(r.assignee), desk.team ? picker(r, "Assignee", "assignee", assignees(r.assignee)) : who(r.assignee) || "Unassigned")),
      h("td", {}, status(r)),
      h("td", { class: "nowrap" }, when(r.updated)),
      h("td", { class: "nowrap" }, slaDate(r)))))));
}

async function move(id, status) {
  try {
    await api(`/api/requests/${id}/update`, { status });
    await render();
    toast(`DF-${id} moved to ${status}.`);
  } catch (err) { toast(err.message); }
}

function card(r) {
  return h("a", { class: "card", href: "#/board/" + r.id, draggable: "true", ondragstart: (e) => e.dataTransfer.setData("text/df", r.id) },
    h("span", { class: "title" }, r.client),
    h("span", { class: "sub" }, r.types),
    r.reply ? h("span", { class: "flag" }, "New reply") : null,
    h("span", { class: "foot" }, h("span", { class: "ref" }, h("span", { class: "key" }, key(r)), dueText(r)), priority(r.priority), avatar(r.assignee)));
}

// filters survive moving between views
const filter = { q: "", assignee: "", status: "Open", priority: "", only: "" };
const tests = { mine: (r) => r.assignee === me.email, overdue, unassigned: (r) => !r.assignee };
const matches = (r) =>
  (!filter.q || `DF-${r.id} ${r.client} ${r.types} ${r.platforms} ${r.name} ${r.details} ${Object.values(r.data).join(" ")}`.toLowerCase().includes(filter.q.toLowerCase())) &&
  (!filter.assignee || (filter.assignee === "none" ? !r.assignee : r.assignee === filter.assignee)) &&
  (!filter.priority || r.priority === filter.priority) &&
  (!filter.only || (!closed(r) && tests[filter.only](r)));
const statusMatches = (r) => !filter.status || (filter.status === "Open" ? !closed(r) : r.status === filter.status);

function select(label, field, options, redraw) {
  return h("select", { "aria-label": label, onchange: (e) => { filter[field] = e.target.value; redraw(); } },
    options.map(([value, text]) => h("option", { value, selected: filter[field] === value }, text)));
}

function faces(redraw) {
  const box = h("div", { class: "faces", role: "group", "aria-label": "Filter by assignee" });
  const draw = () => box.replaceChildren(...["none", ...desk.members].map((m) =>
    h("button", { type: "button", title: m === "none" ? "Unassigned" : who(m), "aria-label": m === "none" ? "Unassigned" : who(m), "aria-pressed": String(filter.assignee === m),
      onclick: () => { filter.assignee = filter.assignee === m ? "" : m; draw(); redraw(); } }, avatar(m === "none" ? "" : m))));
  draw();
  return box;
}

function filters(withStatus, redraw, rows) {
  const quick = h("div", { class: "quick", role: "group", "aria-label": "Quick filters" });
  const draw = () => quick.replaceChildren(...[["mine", "Only my issues"], ["overdue", "Overdue"]].map(([id, label]) =>
    h("button", { type: "button", "aria-pressed": String(filter.only === id), onclick: () => { filter.only = filter.only === id ? "" : id; draw(); redraw(); } },
      label, h("span", { class: "count" }, String(rows.filter((r) => !closed(r) && tests[id](r)).length || "")))));
  draw();
  return h("div", { class: "filters" },
    h("input", { type: "search", value: filter.q, "aria-label": "Search", placeholder: "Search", oninput: (e) => { filter.q = e.target.value; redraw(); } }),
    faces(redraw),
    select("Priority", "priority", [["", "Priority: all"], ...desk.config.priorities.map((p) => [p.name, p.name])], redraw),
    withStatus && select("Status", "status", [["Open", "Status: open"], ["", "Status: all"], ...statuses()], redraw),
    quick);
}

async function board() {
  const rows = await api(mine_("/api/requests"));
  const body = h("div", { class: "board" });
  // every live status, plus the first way of finishing
  const done = desk.config.statuses.find((x) => x.kind === "closed").name;
  const columns = [...desk.config.statuses.filter((x) => x.kind !== "closed").map((x) => x.name), done];
  const redraw = () => {
    body.replaceChildren(...columns.map((status) => {
      let items = rows.filter((r) => r.status === status && matches(r));
      const total = items.length;
      if (status === done) items = items.slice(0, 8);
      else items.sort((a, b) => a.sla.by.localeCompare(b.sla.by));
      const column = h("section", { class: "column",
        ondragover: (e) => { if (e.dataTransfer.types.includes("text/df")) { e.preventDefault(); column.classList.add("over"); } },
        ondragleave: () => column.classList.remove("over"),
        ondrop: (e) => {
          e.preventDefault();
          column.classList.remove("over");
          const id = Number(e.dataTransfer.getData("text/df"));
          if (id && rows.find((r) => r.id === id)?.status !== status) move(id, status);
        } },
        h("h2", {}, h("i", { class: "dot " + statusClass(status, desk.config.statuses.find((x) => x.name === status).kind), "aria-hidden": "true" }), status, h("span", {}, String(total))),
        items.length ? items.map(card) : h("p", { class: "nothing" }, "Nothing here"),
        total > items.length ? h("a", { class: "more", href: "#/all", onclick: () => (filter.status = status) }, `See all ${total}`) : null);
      return column;
    }));
  };
  redraw();
  return [head("Board"), filters(false, redraw, rows), body];
}

async function all() {
  const rows = await api(mine_("/api/requests"));
  const body = h("div", {});
  const redraw = () => body.replaceChildren(table(rows.filter((r) => matches(r) && statusMatches(r))));
  redraw();
  return [head("List"), filters(true, redraw, rows), body];
}

async function mine() {
  const rows = await api(mine_("/api/requests?mine=1"));
  if (!rows.length) return [head("My requests"), empty("You have no requests yet", "Raise one and follow its progress here.", newButton())];
  const open = rows.filter((r) => !closed(r)), done = rows.filter(closed);
  const waiting = open.filter((r) => r.state === "waiting").length;
  return [head("My requests"),
    waiting ? h("p", { class: "notice" }, `${waiting} of your requests need more information. Open it and reply in the comments.`) : null,
    h("h2", {}, `Open (${open.length})`), table(open, "Nothing is waiting."),
    done.length ? [h("h2", {}, `Closed (${done.length})`), table(done)] : null];
}

function field(label, name, { required, type = "text", hint, area, value, max } = {}) {
  const id = "f-" + name;
  const attrs = { id, name, required, maxlength: max, value, "aria-describedby": hint ? id + "-hint" : null };
  return h("div", { class: "field" },
    h("label", { for: id }, label, required ? "" : h("span", { class: "optional" }, " optional")),
    hint ? h("p", { class: "hint", id: id + "-hint" }, hint) : null,
    area ? h("textarea", { ...attrs, rows: area }) : h("input", { ...attrs, type }));
}

function choices(label, name, options, type, required, other = true, note = {}) {
  return h("fieldset", { class: "field" }, h("legend", {}, label, required ? "" : h("span", { class: "optional" }, " optional")),
    h("div", { class: "choices" }, options.map((o) => h("label", {}, h("input", { type, name, value: o }), h("span", {}, o, note[o] ? h("small", {}, note[o]) : null)))),
    other ? h("input", { class: "other", type: "text", name: name + "-other", "aria-label": label + ": other", placeholder: "Other", maxlength: 60 }) : null);
}

async function create() {
  const c = desk.config;
  if (!desk.access) return [head("Create request"), empty("You do not have access", "Ask an admin to add you to this project.")];
  if (desk.archived) return [head("Create request"), empty("This project is archived", "It no longer takes new requests.")];
  const error = h("p", { class: "error", role: "alert" });
  const submit = h("button", { class: "btn", type: "submit" }, "Submit request");
  const section = (title, ...kids) => h("section", { class: "group" }, h("h2", {}, title), kids);
  const custom = (f) => {
    if (f.type === "choice" || f.type === "multi") return choices(f.label, f.id, f.options, f.type === "choice" ? "radio" : "checkbox", f.required);
    return field(f.label, f.id, { required: f.required, hint: f.hint || null, type: f.type === "date" ? "date" : "text", area: f.type === "area" ? 4 : 0, max: f.type === "area" ? 5000 : 150 });
  };
  const form = h("form", { class: "intake", onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const data = { desk: desk.slug };
    for (const [name, value] of fd) if (!name.endsWith("-other")) data[name] = value;
    const many = [["types", true], ...c.fields.filter((f) => f.type === "choice" || f.type === "multi").map((f) => [f.id, f.type === "multi"])];
    for (const [name, multi] of many) {
      const other = (fd.get(name + "-other") || "").trim();
      const picked = [...fd.getAll(name).filter(Boolean), ...(other ? [other] : [])];
      data[name] = multi ? picked : picked.slice(-1); // a typed "Other" wins for single choice
    }
    submit.disabled = true;
    try {
      const { id } = await api("/api/requests", data);
      toast("Request submitted.");
      location.hash = "#/r/" + id;
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
    }
  } },
    section("About you", field("Your full name", "name", { required: true, max: 100, value: me.names[me.email] })),
    section("The request",
      field(c.titleLabel, "client", { required: true, max: 150, hint: c.titleHint || null }),
      choices(c.typeLabel, "types", c.types.map((t) => t.name), "checkbox", true, false, desk.sla),
      c.fields.map(custom),
      c.assignable?.length ? h("fieldset", { class: "field" }, h("legend", {}, "Assign to"),
        h("div", { class: "choices" }, desk.assignable.map((m) => h("label", {}, h("input", { type: "radio", name: "assignee", value: m, required: true, checked: m === (c.assignee || desk.assignable[0]) }), h("span", {}, who(m)))))) : null),
    section("Timing",
      c.due === "off" ? null : field("When do you need this by?", "due", { required: c.due === "required", type: "date", hint: "A real deadline, not a wish." }),
      h("fieldset", { class: "field" }, h("legend", {}, "Your priority assessment"),
        h("div", { class: "options" }, c.priorities.map((p) => h("label", {}, h("input", { type: "radio", name: "priority", value: p.name, required: true }), priority(p.name), h("span", {}, h("b", {}, p.name), p.hint ? ": " + p.hint : "")))))),
    error, submit);
  return [head("Create request", "Everything not marked optional is needed."), form];
}

// only http(s) addresses become links; @names are highlighted
const linkify = (text) => text.split(/(https?:\/\/[^\s]+|(?<![\w.@])@[\w.-]*\w(?:@[\w.-]*\w)?)/).map((part, i) =>
  i % 2 === 0 ? part : part.startsWith("@") ? h("span", { class: "mention" }, "@" + who(part.slice(1).includes("@") ? part.slice(1) : part.slice(1) + "@example.com")) : h("a", { href: part, target: "_blank", rel: "noopener noreferrer" }, part));

// typing "@" offers colleagues; picking one writes their name into the box
function mentionBox(box) {
  const list = h("div", { class: "suggest" });
  const update = () => {
    const typed = box.value.slice(0, box.selectionStart).match(/(^|\s)@([\w.-]*)$/);
    const found = typed ? me.people.filter((p) => p !== me.email && (p.startsWith(typed[2].toLowerCase()) || who(p).toLowerCase().startsWith(typed[2].toLowerCase()))).slice(0, 5) : [];
    list.replaceChildren(...found.map((p) => h("button", { type: "button", onclick: () => {
      const start = box.selectionStart - typed[2].length;
      box.setRangeText(p.split("@")[0] + " ", start, box.selectionStart, "end");
      list.replaceChildren();
      box.focus();
    } }, avatar(p), who(p))));
  };
  box.addEventListener("input", update);
  return list;
}

// the eye: who is following, and whether you are
let watchOpen = 0;
function watchButton(r, watchers, change) {
  const watching = watchers.includes(me.email);
  const set = (email, on) => change("watch", { email, on }, on ? "Watching." : "Stopped watching.");
  const others = desk.team ? me.people.filter((p) => !watchers.includes(p) && p !== me.email) : [];
  const box = h("details", { class: "watch", open: watchOpen === r.id, ontoggle: (e) => (watchOpen = e.target.open ? r.id : 0) },
    h("summary", { class: "iconbtn", title: "Watchers", "aria-label": `Watchers: ${watchers.length}` }, icon("eye"), String(watchers.length)),
    h("div", { class: "menu" },
      watchers.length ? h("ul", {}, watchers.map((w) => h("li", {}, avatar(w), h("span", {}, who(w)),
        desk.team && w !== me.email ? h("button", { type: "button", class: "plain", "aria-label": "Remove " + who(w), onclick: () => set(w, false) }, "✕") : null)))
        : h("p", {}, "Nobody is watching yet."),
      others.length ? h("select", { "aria-label": "Add a watcher", onchange: (e) => e.target.value && set(e.target.value, true) },
        h("option", { value: "" }, "Add watcher…"), others.map((p) => h("option", { value: p }, who(p)))) : null,
      h("button", { type: "button", class: "toggle", id: "watch-me", onclick: () => set(me.email, !watching) },
        icon("eye"), watching ? "Stop watching" : "Start watching", h("kbd", {}, "W"))));
  return box;
}

let tab = "All";
function timeBox(r, entries, change) {
  const input = (label, attrs) => h("input", { "aria-label": label, ...attrs });
  const amount = input("Time spent", { type: "text", required: true, maxlength: 12, placeholder: "1h 30m" });
  const date = input("Date worked", { type: "date", required: true, value: today(), max: today() });
  const note = input("What was done", { type: "text", maxlength: 200, placeholder: "What was done (optional)", class: "full" });
  return h("section", { class: "details timelog" }, h("h2", {}, "Time spent", h("b", {}, spent(entries.reduce((n, t) => n + t.minutes, 0)))),
    entries.length ? h("ul", {}, entries.map((t) => h("li", {}, avatar(t.email), h("p", {}, h("b", {}, spent(t.minutes)), ` ${who(t.email)}, ${fmtDay(t.day)}`, t.note ? h("small", {}, t.note) : null),
      t.email === me.email || desk.lead ? h("button", { type: "button", class: "plain danger", "aria-label": "Remove this time entry",
        onclick: () => confirm(`Remove ${spent(t.minutes)} logged by ${who(t.email)}?`) && change("time", { remove: t.id }, "Time removed.") }, "✕") : null))) : null,
    h("details", { class: "logtime" }, h("summary", {}, "Log time"),
      h("form", { onsubmit: (e) => { e.preventDefault(); change("time", { spent: amount.value, day: date.value, note: note.value }, "Time logged."); } },
        amount, date, note, h("button", { class: "btn quiet", type: "submit" }, "Save time"))));
}

// hours for the chosen dates, added up by person, client and type of work
let period;
async function timePage() {
  if (!desk.team) return [head("Time"), empty("Team only", "Time spent is visible to the project team.")];
  period ??= { from: today().slice(0, 8) + "01", to: today() };
  const rows = await api(mine_(`/api/time?from=${period.from}&to=${period.to}`));
  const clientField = desk.config.fields.find((f) => /^client/i.test(f.label));
  const sums = (title, name) => {
    const totals = new Map();
    for (const t of rows) totals.set(name(t), (totals.get(name(t)) || 0) + t.minutes);
    return h("section", { class: "group" }, h("h2", {}, title), h("table", {}, h("tbody", {},
      [...totals].sort((a, b) => b[1] - a[1]).map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", { class: "nowrap" }, spent(v)))))));
  };
  const date = (key, label) => h("label", { class: "labelled" }, label, h("input", { type: "date", value: period[key], onchange: (e) => { if (e.target.value) { period[key] = e.target.value; render(); } } }));
  return [head("Time", `${spent(rows.reduce((n, t) => n + t.minutes, 0))} logged between these dates.`), h("div", { class: "filters" }, date("from", "From"), date("to", "To")),
    rows.length ? h("div", { class: "sums" }, sums("By person", (t) => who(t.email)),
      sums(clientField?.label || desk.config.titleLabel, (t) => (clientField && t.data[clientField.id]) || t.client),
      sums(desk.config.typeLabel, (t) => t.types)) : empty("No time logged", "Open a request and use Time spent to add hours."),
    rows.length ? h("div", { class: "grid" }, h("table", {}, h("thead", {}, h("tr", {}, ["Date", "Person", "Request", "Time", "Note"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, rows.map((t) => h("tr", {}, h("td", { class: "nowrap" }, fmtDay(t.day)), h("td", { class: "nowrap" }, who(t.email)),
        h("td", { class: "wide" }, h("a", { href: "#/r/" + t.request }, h("span", { class: "key" }, "DF-" + t.request), t.client)), h("td", { class: "nowrap" }, spent(t.minutes)), h("td", {}, t.note)))))) : null];
}

async function view(id, inPanel) {
  const { request: r, comments, watchers, time, desk: of } = await api("/api/requests/" + id);
  if (of.slug !== desk.slug) { location.replace(projectUrl(of.slug, "#/r/" + id)); return []; }
  const change = async (path, data, message) => {
    try {
      await api(`/api/requests/${id}/${path}`, data);
      await render();
      toast(message);
    } catch (err) { toast(err.message); }
  };
  const control = (label, name, options) => h("select", { "aria-label": label, onchange: (e) => change("update", { [name]: e.target.value }, "Saved.") },
    options.map(([value, text]) => h("option", { value, selected: r[name] === value }, text)));
  const person = (email, name) => h("span", { class: "person" }, avatar(email), name);
  const rows = [
    ["Assignee", h("span", { class: "person" }, avatar(r.assignee), desk.team ? control("Assignee", "assignee", assignees(r.assignee)) : who(r.assignee) || "Unassigned")],
    ["Reporter", person(r.email || r.name, r.name)],
    ["Priority", desk.team ? control("Priority", "priority", desk.config.priorities.map((p) => [p.name, p.name])) : priority(r.priority, true)],
    ["Requested date", desk.team ? h("input", { type: "date", "aria-label": "Due date", value: r.due, onchange: (e) => e.target.value && change("update", { due: e.target.value }, "Saved.") }) : r.due ? fmtDay(r.due) : "not set"],
    ["SLA date", h("span", {}, overdue(r) || paused(r) ? dueText(r) : fmtDay(r.sla.by), " ", h("span", { class: "sub" }, r.sla.days))],
    [desk.config.typeLabel, r.types],
    ...desk.config.fields.filter((f) => f.type !== "area").map((f) => {
      const value = r[f.id] ?? r.data[f.id];
      return [f.label, value && f.type === "date" ? fmtDay(value) : value];
    })];
  const status = desk.team ? control("Status", "status", statuses()) : badge(r);
  if (desk.team) status.className = "status " + statusClass(r.status, r.state);
  const tools = h("div", { class: "tools" }, status, watchButton(r, watchers, change),
    h("button", { type: "button", class: "iconbtn", title: "Copy link", "aria-label": "Copy link to DF-" + r.id, onclick: async () => {
      await navigator.clipboard.writeText(location.origin + projectUrl(desk.slug, "#/r/" + r.id));
      toast("Link copied.");
    } }, icon("link")));
  const details = h("section", { class: "details" }, h("h2", {}, "Details"), h("dl", {}, rows.filter(([, v]) => v).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])));
  const clock = desk.team ? timeBox(r, time, change) : null;
  const stamps = h("p", { class: "stamps" }, "Created ", when(r.created), h("br"), "Updated ", when(r.updated));

  const box = h("textarea", { id: "reply", rows: 1, required: true, maxlength: 5000, "aria-label": "Add a comment",
    placeholder: r.status === "Need More Info" && !desk.team ? "The team needs more information. Reply here" : "Add a comment or press M. Type @ to tag",
    onkeydown: (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.target.form.requestSubmit(); } });
  const internal = h("input", { type: "checkbox" });
  const reply = h("form", { class: "composer", onsubmit: (e) => { e.preventDefault(); change("comment", { body: box.value, internal: internal.checked }, !me.mail && box.value.includes("@") ? "Comment posted. No email was sent: email is not set up yet." : "Comment posted."); } },
    mentionBox(box), box,
    h("div", { class: "send" },
      desk.team ? h("label", {}, internal, "Internal note") : h("span", {}),
      h("button", { class: "btn", type: "submit" }, "Save")));

  const activity = h("ol", { class: "activity" });
  const tabs = h("div", { class: "tabs", role: "group", "aria-label": "Show activity" });
  const draw = () => {
    tabs.replaceChildren(...["All", "Comments", "History"].map((t) => h("button", { type: "button", "aria-pressed": String(tab === t), onclick: () => { tab = t; draw(); } }, t)));
    const shown = comments.filter((c) => tab === "All" || (tab === "History") === (c.kind === "event"));
    activity.replaceChildren(...shown.map((c) => c.kind === "event"
      ? h("li", { class: "event" }, avatar(c.author), h("p", {}, h("b", {}, who(c.author)), ` ${c.body} `, when(c.at)))
      : h("li", { class: c.kind }, avatar(c.author), h("div", {},
          h("p", { class: "by" }, h("b", {}, who(c.author)), when(c.at), c.kind === "internal" ? h("span", { class: "flag" }, "Internal") : null),
          h("p", { class: "text" }, linkify(c.body))))),
      shown.length ? "" : h("li", { class: "event" }, "Nothing yet."));
  };
  draw();

  const story = desk.config.fields.filter((f) => f.type === "area").map((f) => [f.label, r[f.id] ?? r.data[f.id]]);
  const main = h("div", { class: "issue-main" },
    story.filter(([, v]) => v).map(([k, v]) => h("section", { class: "story" }, h("h2", {}, k), h("p", {}, linkify(v)))),
    h("div", { class: "activity-head" }, h("h2", {}, "Activity"), tabs),
    activity, reply);
  const crumbs = h("p", { class: "crumbs" }, projects(), " / ", h("a", { href: projectUrl(desk.slug) }, desk.name), " / ", h("a", { href: "#/r/" + r.id }, key(r)));
  const title = h("h1", {}, r.client);

  if (inPanel) {
    return [h("div", { class: "panel-head" }, crumbs, h("a", { class: "close", href: "#/" + (base === "board" ? "" : base), "aria-label": "Close panel" }, "✕")),
      title, tools, main, details, clock, stamps];
  }
  return [h("div", { class: "detail" }, h("div", { class: "issue-head" }, crumbs, title), main, h("div", { class: "side" }, tools, details, clock, stamps))];
}

// ---------- history and people ----------
const log = { q: "", kind: "" };
const KINDS = { event: "Change", comment: "Comment", internal: "Internal note", admin: "People" };
const stamp = (t) => new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const sheet = (heads, rows) => h("div", { class: "grid" }, h("table", {},
  h("thead", {}, h("tr", {}, heads.map((t) => h("th", { scope: "col" }, t)))), h("tbody", {}, rows)));

async function historyPage() {
  const items = await api(desk ? mine_("/api/history") : "/api/history");
  const out = h("div", {});
  const draw = () => {
    const q = log.q.toLowerCase();
    const shown = items.filter((i) => (!log.kind || i.kind === log.kind) &&
      `${who(i.author)} ${i.client || ""} df-${i.request} ${i.body}`.toLowerCase().includes(q));
    out.replaceChildren(shown.length ? sheet(["When", "Who", desk ? "Request" : "Project / request", "What happened", "Type"], shown.map((i) => h("tr", {},
      h("td", { class: "nowrap" }, stamp(i.at)),
      h("td", {}, h("span", { class: "person" }, avatar(i.author), who(i.author))),
      h("td", {}, i.request ? h("a", { href: projectUrl(i.slug, "#/r/" + i.request) }, h("span", { class: "key" }, "DF-" + i.request), ` ${i.client || ""}`) : i.project || ""),
      h("td", { class: "said" }, i.body),
      h("td", { class: "nowrap" }, KINDS[i.kind] || i.kind))))
      : empty("Nothing to show", "Try a different search or type."));
  };
  draw();
  const team = desk ? desk.team : me.admin;
  const kinds = Object.entries(KINDS).filter(([k]) => (k !== "internal" || team) && (k !== "admin" || me.admin));
  return [head(desk ? "History" : "Activity", team ? "Every change and comment, newest first." : "What happened on your requests, newest first."),
    h("div", { class: "filters" },
      h("input", { type: "search", placeholder: "Search person, client, DF number", "aria-label": "Search history", value: log.q, oninput: (e) => { log.q = e.target.value; draw(); } }),
      h("select", { "aria-label": "Type", onchange: (e) => { log.kind = e.target.value; draw(); } },
        [["", "All types"], ...kinds].map(([value, text]) => h("option", { value, selected: log.kind === value }, text)))),
    out];
}

// an address field where only the part before the domain is typed; a pasted full address works too
const AT = "@example.com";
function addressBox(label, attrs) {
  const input = h("input", { type: "text", autocomplete: "off", autocapitalize: "none", spellcheck: "false", "aria-label": `${label}, the part before ${AT}`, ...attrs,
    oninput: () => { if (input.value.trim().toLowerCase().endsWith(AT)) input.value = input.value.trim().slice(0, -AT.length); } });
  const full = () => { const v = input.value.trim(); return !v || v.includes("@") ? v : v + AT; };
  return [h("label", { class: "address" }, input, h("span", {}, AT)), full];
}

let openPerson = ""; // whose project list is unfolded
async function peoplePage() {
  if (!me.admin) return [head("People"), empty("Admins only", "Ask an admin if you need a role changed.")];
  const people = await api("/api/people");
  const live = me.desks.filter((d) => !d.archived);
  const grant = (email, slug, access) => api(`/api/desks/${slug}/members`, { email, role: access });
  const save = async (email, role, add, slug) => {
    try {
      const isNew = add && !people.some((p) => p.email === email.trim().toLowerCase() && p.seen);
      await api("/api/people", { email, role, add });
      if (slug && role === "user") await grant(email, slug, "requester");
      await render();
      toast(!add ? "Role saved." : me.mail && isNew && (slug || role === "admin") ? "Person added. Welcome email on its way." : "Person saved.");
    } catch (err) { toast(err.message); }
  };
  const remove = async (p) => {
    if (!confirm(`Remove ${p.name}? Their requests and comments stay. To stop them signing in, choose Blocked instead.`)) return;
    try {
      await api("/api/people/remove", { email: p.email });
      await render();
      toast("Person removed.");
    } catch (err) { toast(err.message); }
  };
  const roles = [["user", "Standard"], ["admin", "Admin"], ["blocked", "Blocked"]];
  const access = (p) => {
    if (p.role === "admin") return "All projects";
    if (p.role === "blocked") return "None";
    const held = live.filter((d) => p.desks[d.slug]).map((d) => d.name);
    return h("details", { class: "access", open: openPerson === p.email, ontoggle: (e) => (openPerson = e.target.open ? p.email : openPerson === p.email ? "" : openPerson) },
      h("summary", {}, held.join(", ") || "No access"),
      live.map((d) => h("label", {}, d.name, h("select", { "aria-label": `${p.name}: access to ${d.name}`, onchange: async (e) => {
        try {
          await grant(p.email, d.slug, e.target.value);
          await render();
          toast("Access saved.");
        } catch (err) { toast(err.message); }
      } }, [["none", "No access"], ...ACCESS].map(([v, t]) => h("option", { value: v, selected: (p.desks[d.slug] || "none") === v }, t))))));
  };
  const [emailBox, email] = addressBox("Email to add", { required: true, placeholder: "name" });
  const role = h("select", { "aria-label": "Role for the new person" }, roles.map(([value, text]) => h("option", { value }, text)));
  const project = h("select", { "aria-label": "Project to give access to" }, h("option", { value: "" }, "No project yet"), live.map((d) => h("option", { value: d.slug }, "Access to " + d.name)));
  return [head("Control centre", "People see only the projects you give them. Admins see everything. Blocked people cannot open DeskFlow."), centreTabs("people"),
    h("form", { class: "filters", onsubmit: (e) => { e.preventDefault(); save(email(), role.value, true, project.value); } }, emailBox, role, project, h("button", { class: "btn", type: "submit" }, "Add person")),
    sheet(["Name", "Email", "Role", "Projects", "Raised", "Open with them", "Last seen", "Remove"], people.map((p) => h("tr", {},
      h("td", {}, h("span", { class: "person" }, avatar(p.email), p.name)),
      h("td", {}, p.email),
      h("td", {}, p.fixed ? "Admin (owner)" : h("select", { "aria-label": "Role of " + p.name, onchange: (e) => save(p.email, e.target.value) },
        roles.map(([value, text]) => h("option", { value, selected: p.role === value }, text)))),
      h("td", {}, access(p)), h("td", {}, p.raised), h("td", {}, p.open),
      h("td", { class: "nowrap" }, p.seen ? stamp(p.seen) : "Not yet"),
      h("td", {}, p.fixed || p.email === me.email ? "" : h("button", { type: "button", class: "plain danger", "aria-label": "Remove " + p.name, onclick: () => remove(p) }, "Remove")))))];
}

// ---------- all projects and the control centre ----------
const centreTabs = (current) => h("nav", { class: "tabs", "aria-label": "Control centre" },
  [["", "Projects"], ["people", "People"], ["activity", "Activity"]].map(([id, label]) =>
    h("a", { href: `${ROOT}/admin#/${id}`, "aria-current": current === id ? "page" : null }, label)));
const initialsOf = (name) => (name.match(/\b\w/g) || []).slice(0, 2).join("").toUpperCase();

async function projectsPage() {
  const rows = me.desks.map((d) => h("tr", {},
    h("td", { class: "wide" }, h("a", { href: projectUrl(d.slug) }, h("span", { class: "mark", "aria-hidden": "true" }, initialsOf(d.name)), d.name, " ", h("span", { class: "sub" }, d.about))),
    h("td", {}, d.archived ? h("span", { class: "sub" }, "Archived") : d.team || !d.open ? d.open : `${d.open} yours`),
    h("td", { class: "overdue" }, d.overdue || ""),
    h("td", {}, d.role === "lead" ? "Lead" : d.role && d.team ? "Team member" : d.team ? "Admin" : "Requester")));
  return [head("All projects", "Pick a team to raise a request or follow yours.", null),
    rows.length ? h("div", { class: "projects" }, sheet(["Project", "Open", "Overdue", "Your role"], rows)) : empty("No projects yet", "Ask an admin to give you access to the team you want to send requests to.")];
}

async function centrePage() {
  if (!me.admin) return [head("Control centre", null, null), empty("Admins only", "Ask an admin for access.")];
  const act = async (path, data, message) => {
    try { await api(path, data); await render(); toast(message); } catch (err) { toast(err.message); }
  };
  const name = h("input", { type: "text", required: true, maxlength: 60, placeholder: "Project name, e.g. Design Team", "aria-label": "Project name" });
  const about = h("input", { type: "text", maxlength: 200, placeholder: "What it is for (optional)", "aria-label": "Description" });
  const [leadBox, lead] = addressBox("Lead's email", { placeholder: "Lead (optional)" });
  const add = h("form", { class: "filters", onsubmit: async (e) => {
    e.preventDefault();
    try {
      const { slug: made } = await api("/api/desks", { name: name.value, about: about.value, lead: lead() });
      location.href = projectUrl(made, "#/settings");
    } catch (err) { toast(err.message); }
  } }, name, about, leadBox, h("button", { class: "btn", type: "submit" }, "Create project"));
  const total = (k) => me.desks.reduce((n, d) => n + d[k], 0);
  return [head("Control centre", `${me.desks.filter((d) => !d.archived).length} projects · ${total("open")} open · ${total("overdue")} overdue`, null), centreTabs(""), add,
    sheet(["Project", "Lead", "Team", "Open", "Overdue", "All time", "Manage"], me.desks.map((d) => h("tr", {},
      h("td", {}, h("a", { href: projectUrl(d.slug) }, d.name), d.archived ? h("span", { class: "flag" }, "Archived") : null),
      h("td", {}, d.leads.join(", ") || "None yet"), h("td", {}, d.members), h("td", {}, d.open),
      h("td", { class: d.overdue ? "overdue" : "" }, d.overdue), h("td", {}, d.total),
      h("td", { class: "nowrap" }, h("a", { href: projectUrl(d.slug, "#/settings") }, "Settings"), " ",
        h("button", { type: "button", class: "plain" + (d.archived ? "" : " danger"), onclick: () => {
          if (d.archived || confirm(`Archive ${d.name}? It stops taking requests. Nothing is deleted.`)) act(`/api/desks/${d.slug}/archive`, { archived: !d.archived }, d.archived ? "Project restored." : "Project archived.");
        } }, d.archived ? "Restore" : "Archive")))))];
}

// ---------- a project's settings ----------
const ACCESS = [["requester", "Requester"], ["member", "Team member"], ["lead", "Lead"]];
let draft = null; // edits survive redraws until saved or you leave the page
let settingsTab = "People";
const slaText = (t) => (t.hours ? t.hours + "h" : t.days[0] === t.days[1] ? String(t.days[0]) : t.days.join("-"));
function readSla(text) {
  const m = String(text).trim().match(/^(\d+)\s*(?:(h)|-\s*(\d+))?$/i);
  if (!m) return {};
  return m[2] ? { hours: Number(m[1]) } : { days: [Number(m[1]), Number(m[3] || m[1])] };
}
const KIND_NAMES = [["open", "Open (SLA running)"], ["waiting", "Waiting on requester"], ["paused", "Paused"], ["closed", "Closed"]];
const FIELD_NAMES = [["text", "Short text"], ["area", "Long text"], ["date", "Date"], ["choice", "Pick one"], ["multi", "Pick several"]];
const DUE_NAMES = [["required", "Required"], ["optional", "Optional"], ["off", "Do not ask"]];

function startDraft() {
  const c = structuredClone(desk.config);
  for (const list of [c.types, c.statuses, c.priorities]) for (const item of list) item.was = item.name;
  for (const t of c.types) t.sla = slaText(t);
  for (const f of c.fields) f.text = f.options.join("\n");
  return { slug: desk.slug, name: desk.name, about: desk.about, config: c };
}

async function settingsPage() {
  if (!desk.lead) return [head("Settings"), empty("Leads and admins only", "Ask this project's lead to change it.")];
  if (draft?.slug !== desk.slug) draft = startDraft();
  const c = draft.config;
  const text = (object, key, label, attrs) => h("input", { type: "text", value: object[key] || "", "aria-label": label, placeholder: label, oninput: (e) => (object[key] = e.target.value), ...attrs });
  const pick = (object, key, label, options, after) => h("select", { "aria-label": label, onchange: (e) => { object[key] = e.target.value; after?.(); } },
    options.map(([value, shown]) => h("option", { value, selected: object[key] === value }, shown)));
  const labelled = (label, control) => h("label", { class: "labelled" }, label, control);
  // one editable list: rows can be added, moved and removed
  const editor = (title, hint, list, row, blank) => {
    const box = h("div", { class: "rows" });
    const draw = () => box.replaceChildren(...list.map((item, i) => {
      const swap = (j) => { [list[i], list[j]] = [list[j], list[i]]; draw(); };
      return h("div", { class: "row" }, row(item, draw),
        h("span", { class: "rowtools" },
          h("button", { type: "button", class: "plain", "aria-label": "Move up", disabled: i === 0, onclick: () => swap(i - 1) }, "↑"),
          h("button", { type: "button", class: "plain", "aria-label": "Move down", disabled: i === list.length - 1, onclick: () => swap(i + 1) }, "↓"),
          h("button", { type: "button", class: "plain danger", "aria-label": "Remove", onclick: () => { list.splice(i, 1); draw(); } }, "✕")));
    }), h("button", { type: "button", class: "add", onclick: () => { list.push(blank()); draw(); } }, "+ Add"));
    draw();
    return h("section", { class: "group" }, h("h2", {}, title), h("p", { class: "hint" }, hint), box);
  };

  const error = h("p", { class: "error", role: "alert" });
  const save = async () => {
    const renames = {};
    for (const group of ["types", "statuses", "priorities"]) {
      renames[group] = Object.fromEntries(c[group].filter((x) => x.was && x.was !== x.name.trim()).map((x) => [x.was, x.name.trim()]));
    }
    const config = { ...c, types: c.types.map((t) => ({ name: t.name, ...readSla(t.sla) })),
      fields: c.fields.map((f) => ({ ...f, options: (f.text || "").split("\n").map((o) => o.trim()).filter(Boolean) })) };
    try {
      await api(`/api/desks/${desk.slug}`, { name: draft.name, about: draft.about, config, renames });
      draft = null;
      await render();
      toast("Settings saved.");
    } catch (err) { error.textContent = err.message; error.scrollIntoView({ block: "nearest" }); }
  };

  // team changes apply straight away
  const member = async (email, role) => {
    try {
      await api(`/api/desks/${desk.slug}/members`, { email, role });
      await render();
      toast(role === "none" ? "Access removed." : "Access saved.");
    } catch (err) { toast(err.message); }
  };
  const [newEmailBox, newEmail] = addressBox("Email to add", { required: true, placeholder: "name" });
  const newRole = h("select", { "aria-label": "Role" }, ACCESS.map(([v, t]) => h("option", { value: v }, t)));
  const team = h("section", { class: "group" }, h("h2", {}, "People with access"),
    h("p", { class: "hint" }, "Only these people (and admins) can see this project. Requesters raise requests and follow their own. Team members see and work every request. Leads can also change these settings. Changes save straight away."),
    h("form", { class: "filters", onsubmit: (e) => { e.preventDefault(); member(newEmail(), newRole.value); } }, newEmailBox, newRole, h("button", { class: "btn", type: "submit" }, "Give access")),
    Object.entries(desk.roles).map(([email, role]) => h("div", { class: "row" }, h("span", { class: "person grow" }, avatar(email), who(email), h("small", {}, email)),
      h("select", { "aria-label": "Role of " + who(email), onchange: (e) => member(email, e.target.value) },
        ACCESS.map(([v, t]) => h("option", { value: v, selected: role === v }, t))),
      h("button", { type: "button", class: "plain danger", onclick: () => confirm(`Remove ${who(email)} from ${desk.name}?`) && member(email, "none") }, "Remove"))));

  // who new requests can go to
  const takes = h("section", { class: "group" }, h("h2", {}, "Who takes requests"),
    h("p", { class: "hint" }, "Tick the people a request can be given to. The requester then picks one of them on the form. Tick nobody to leave new requests unassigned."));
  const drawTakes = () => {
    takes.querySelectorAll(".pickers").forEach((x) => x.remove());
    c.assignable ||= [];
    if (!c.assignable.includes(c.assignee)) c.assignee = c.assignable[0] || "";
    takes.append(h("div", { class: "pickers" },
      h("div", { class: "choices" }, desk.members.map((m) => h("label", {}, h("input", { type: "checkbox", checked: c.assignable.includes(m), onchange: (e) => {
        c.assignable = e.target.checked ? [...c.assignable, m] : c.assignable.filter((x) => x !== m);
        drawTakes();
      } }), h("span", {}, who(m))))),
      desk.members.length ? "" : h("p", { class: "nothing" }, "Add team members on the People tab first."),
      c.assignable.length ? labelled("Already picked on the form", pick(c, "assignee", "Already picked on the form", c.assignable.map((m) => [m, who(m)]))) : ""));
  };
  drawTakes();

  const pages = {
    People: [team],
    "Request form": [takes,
      editor("Request form", "Your own questions, shown after the title and type.", c.fields, (f, draw) => [
        text(f, "label", "Question", { maxlength: 120, class: "grow" }),
        pick(f, "type", "Answer type", FIELD_NAMES, draw),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!f.required, onchange: (e) => (f.required = e.target.checked) }), "Required"),
        f.type === "choice" || f.type === "multi" ? h("textarea", { rows: 4, "aria-label": "Choices, one per line", placeholder: "Choices, one per line", oninput: (e) => (f.text = e.target.value) }, f.text || "") : null,
        text(f, "hint", "Help text (optional)", { maxlength: 300, class: "full" })], () => ({ label: "", type: "text", required: false, hint: "", text: "" }))],
    "Request types": [editor("Request types and SLA", "SLA in working days, like 3 or 7-14, or working hours like 4h.", c.types, (t) => [
        text(t, "name", "Type", { maxlength: 60, class: "grow" }), text(t, "sla", "SLA", { maxlength: 9, class: "short" })], () => ({ name: "", sla: "3" }))],
    Workflow: [editor("Statuses", "The first is where new requests start. The board shows them in this order.", c.statuses, (x) => [
        text(x, "name", "Status", { maxlength: 60, class: "grow" }), pick(x, "kind", "What it means", KIND_NAMES)], () => ({ name: "", kind: "open" })),
      editor("Priorities", "Most urgent first.", c.priorities, (p) => [
        text(p, "name", "Priority", { maxlength: 60 }), text(p, "hint", "When to use it", { maxlength: 120, class: "grow" })], () => ({ name: "", hint: "" }))],
    Project: [h("section", { class: "group" }, h("h2", {}, "Project"),
        labelled("Name", text(draft, "name", "Project name", { maxlength: 60 })),
        labelled("Description", text(draft, "about", "What this team does", { maxlength: 200 })),
        labelled("Label for the request title", text(c, "titleLabel", "e.g. Client name", { maxlength: 60 })),
        labelled("Help under the title", text(c, "titleHint", "Optional", { maxlength: 300 })),
        labelled("Label for request types", text(c, "typeLabel", "e.g. Request type", { maxlength: 60 })),
        labelled("Needed-by date", pick(c, "due", "Needed-by date", DUE_NAMES)))],
  };
  const tabs = h("div", { class: "tabs", role: "group", "aria-label": "Settings section" });
  const savebar = h("div", { class: "savebar" }, error, h("button", { type: "button", class: "btn", onclick: save }, "Save settings"),
    h("button", { type: "button", class: "plain", onclick: () => { draft = null; render(); } }, "Undo changes"));
  const panels = Object.entries(pages).map(([name, kids]) => h("div", { class: "panel", "data-tab": name }, kids));
  const show = () => {
    tabs.replaceChildren(...Object.keys(pages).map((t) => h("button", { type: "button", "aria-pressed": String(settingsTab === t), onclick: () => { settingsTab = t; show(); } }, t)));
    for (const p of panels) p.hidden = p.dataset.tab !== settingsTab;
    savebar.hidden = settingsTab === "People"; // access saves as you change it
  };
  show();

  return [head("Settings", `Address: ${location.origin}${projectUrl(desk.slug)} (stays the same if you rename).`),
    h("div", { class: "settings" }, tabs, panels, savebar)];
}

// ---------- which page ----------
function shell(links, current) {
  const mark = desk ? initialsOf(desk.name) : "DF";
  document.querySelector(".project").replaceChildren(h("span", { "aria-hidden": "true" }, mark), h("b", {}, desk ? desk.name : "DeskFlow", h("small", {}, desk ? "Request desk" : "All teams")));
  $("nav").replaceChildren(...links.filter(Boolean).map(([href, text, pic]) => h("a", { href, "aria-current": current === href ? "page" : null }, icon(pic), text)));
  document.title = `${desk ? desk.name + " · " : ""}DeskFlow`;
}

async function render() {
  const slugNow = here().match(/^\/projects\/([a-z0-9-]+)$/)?.[1];
  try {
    me = await api("/api/me" + (slugNow ? "?desk=" + slugNow : ""));
    desk = me.desk;
    const hash = location.hash || "#/";
    const everywhere = [ROOT + "/projects", "All projects", "grid"], centre = me.admin && [ROOT + "/admin", "Control centre", "settings"];
    if (!desk) {
      const admin = here() === "/admin";
      shell([everywhere, centre], admin ? ROOT + "/admin" : ROOT + "/projects");
      const page = !admin ? await projectsPage() : hash === "#/people" ? [await peoplePage()] : hash === "#/activity" ? [await historyPage()] : [await centrePage()];
      const parts = page.flat(Infinity).filter(Boolean);
      if (admin && hash === "#/activity") parts.splice(1, 0, centreTabs("activity"));
      return $("main").replaceChildren(...parts);
    }
    const one = hash.match(/^#\/r\/(\d+)$/);
    const list = hash.match(/^#\/(all|mine|board)?(?:\/(\d+))?$/);
    let name = list?.[1] || (desk.team ? "board" : "mine");
    if (!desk.team) name = "mine";
    base = name;
    selected = Number(list?.[2] || 0);
    if (hash !== "#/settings") draft = null;
    const extra = { "#/history": historyPage, "#/settings": settingsPage, "#/time": timePage }[hash];
    const current = one || extra || hash === "#/new" ? hash : name === "board" ? "#/" : desk.team ? "#/" + name : "#/";
    shell([desk.team && ["#/", "Board", "board"], desk.team && ["#/all", "List", "list"], [desk.team ? "#/mine" : "#/", "My requests", "mine"], ["#/new", "Create request", "plus"],
      desk.team && ["#/time", "Time", "time"], ["#/history", "History", "history"], desk.lead && ["#/settings", "Settings", "settings"], everywhere, centre], current);
    const page = one ? await view(one[1]) : extra ? await extra() : hash === "#/new" ? await create() : name === "all" ? await all() : name === "mine" ? await mine() : await board();
    const parts = page.flat(Infinity).filter(Boolean);
    if (!selected || one) return $("main").replaceChildren(...parts);
    const panel = h("aside", { class: "drawer", "aria-label": "DF-" + selected }, await view(selected, true));
    const scrolled = document.querySelector(".drawer")?.getAttribute("aria-label") === panel.getAttribute("aria-label") ? document.querySelector(".drawer").scrollTop : 0;
    $("main").replaceChildren(h("div", { class: "split" }, h("div", {}, parts), panel));
    panel.scrollTop = scrolled;
  } catch (err) {
    $("main").replaceChildren(h("p", { class: "error", role: "alert" }, err.message), h("p", {}, h("a", { href: ROOT + "/projects" }, "All projects")));
  }
}

// Old addresses (/deskflow/#/...) and the bare one lead to a project.
async function start() {
  const next = sessionStorage.getItem("df-next"); // set by the sign-in page
  sessionStorage.removeItem("df-next");
  if (next?.startsWith(ROOT + "/") && next !== location.pathname + location.hash) return location.replace(next);
  if (here() === "/") {
    const id = location.hash.match(/^#\/r\/(\d+)$/)?.[1];
    if (id) return location.replace(projectUrl((await api("/api/requests/" + id)).desk.slug, location.hash));
    const { desks } = await api("/api/me");
    const own = desks.filter((d) => d.role && !d.archived);
    const only = own.length === 1 ? own[0] : desks.length === 1 ? desks[0] : null;
    return location.replace(only ? projectUrl(only.slug, location.hash) : ROOT + "/projects");
  }
  await render();
  $("create").href = desk ? "#/new" : ROOT + "/projects";
  if (!me) return; // render() has already said why
  $("home").hidden = !me.labs;
  $("who").replaceChildren(avatar(me.email), who(me.email));
}

addEventListener("keydown", (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.toLowerCase() === "m" && $("reply")) {
    e.preventDefault();
    $("reply").focus();
  }
  if (e.key.toLowerCase() === "w") $("watch-me")?.click();
});
// opening or closing the side panel keeps your place; moving to another screen starts at the top
addEventListener("hashchange", (e) => {
  const screen = (url) => (new URL(url).hash || "#/").replace(/^#\/(board)?(\/\d+)?$/, "#/").replace(/^(#\/(all|mine))\/\d+$/, "$1");
  if (screen(e.oldURL) !== screen(e.newURL)) scrollTo(0, 0);
  render();
});
start().catch((err) => $("main").replaceChildren(h("p", { class: "error", role: "alert" }, err.message)));
