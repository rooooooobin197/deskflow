"""DeskFlow: request intake and tracking, one desk per team. Stdlib only.

Served under example.com/deskflow/ (nginx strips the prefix). Sign-in is delegated:
the browser's cookie is checked with AUTH_URL, so this app holds no secrets.
"""
import html
import json
import os
import re
import smtplib
import sqlite3
import ssl
import threading
import time
import urllib.parse
import urllib.request
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from email.headerregistry import Address
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).parent
AUTH_URL = os.environ.get("AUTH_URL", "http://127.0.0.1:8960/api/auth")  # the Auth portal
ORIGIN = os.environ.get("ORIGIN", "https://example.com")
TEAM = [e.strip().lower() for e in os.environ.get("TEAM", "admin@example.com").split(",") if e.strip()]
DOMAIN = os.environ.get("MAIL_DOMAIN", "example.com")  # who can be @mentioned
SMTP_HOST = os.environ.get("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")  # empty: no emails are sent
SMTP_PASSWORD = os.environ.get("SMTP_PASSWORD", "")
# a "Send mail as" address of that mailbox (e.g. a group); Gmail keeps the login address until it is verified
MAIL_FROM = os.environ.get("MAIL_FROM") or SMTP_USER
MENTION = re.compile(r"(?<![\w.@+-])@([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)(@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?", re.I)
PORT = int(os.environ.get("PORT", "8960"))
DB = os.environ.get("DB", str(HERE / "deskflow.db"))
# Admins run every desk. OWNERS can never be changed from the page; TEAM is only the first desk's starting team.
OWNERS = [e.strip().lower() for e in os.environ.get("ADMIN", "").split(",") if e.strip()] or TEAM[:1]
ADMINS = OWNERS[:]  # owners plus anyone made an admin
ROLES = {"admin": "an admin", "user": "a requester", "blocked": "blocked"}
STATUSES = ["New", "In Progress", "Need More Info", "On Hold", "Completed", "Not Required"]
CLOSED = ("Completed", "Not Required")
PRIORITIES = ["Urgent", "Important", "Nice to Have"]
OPTIONS = {
    "teams": ["Sales", "Marketing", "Operations", "Product"],
    "platforms": ["Website", "Mobile App", "Email", "CRM", "Analytics"],
    "types": ["Bug Fix", "Setup", "Report", "Data Request", "Access Request", "Design", "Other"],
    "priorities": PRIORITIES, "statuses": STATUSES,
}
# turnaround in working days (fastest, slowest); a type not listed takes 3
SLA = {"Bug Fix": (1, 1), "Setup": (5, 5), "Report": (2, 2), "Design": (7, 10)}
SLA_HOURS = {"Access Request": 4}  # working hours, 10:00 to 19:00, Monday to Friday
TZ = timezone(timedelta(hours=float(os.environ.get("TZ_OFFSET", "0"))))


def working_days_after(created: float, days: int) -> str:
    d = datetime.fromtimestamp(created, TZ).date()
    while days:  # shortcut: weekends skipped, holidays not; add a holiday list if dates come out early
        d += timedelta(days=1)
        days -= d.weekday() < 5
    return d.isoformat()


def span(low: int, high: int) -> str:
    return f"{low} to {high} working days" if low != high else f"{high} working day{'s' * (high > 1)}"


def working_hours_after(created: float, hours: int) -> str:
    d, left = datetime.fromtimestamp(created, TZ), timedelta(hours=hours)
    while True:
        start, end = d.replace(hour=10, minute=0, second=0, microsecond=0), d.replace(hour=19, minute=0, second=0, microsecond=0)
        if d.weekday() < 5 and d < end:
            d = max(d, start)
            if left <= end - d:
                return d.date().isoformat()
            left -= end - d
        d = start + timedelta(days=1)


def sla_text(kind: dict) -> str:
    if kind.get("hours"):
        return f"{kind['hours']} working hours"
    return span(*kind.get("days", (3, 3)))


def sla(row: dict, types: list | None = None) -> dict:
    """The slowest of the request's types decides; a type the desk no longer lists takes 3 days."""
    known = {t["name"]: t for t in (DEFAULT_TYPES if types is None else types)}
    kinds = [known.get(t, {}) for t in row["types"].split(", ")]
    slow = [k for k in kinds if not k.get("hours")]
    if not slow:  # only hour-based types
        hours = max(k["hours"] for k in kinds)
        return {"days": f"{hours} working hours", "by": working_hours_after(row["created"], hours)}
    low, high = max((k.get("days", (3, 3)) for k in slow), key=lambda x: (x[1], x[0]))
    return {"days": span(low, high), "by": working_days_after(row["created"], high)}


DEFAULT_TYPES = [{"name": t, "hours": SLA_HOURS[t]} if t in SLA_HOURS else {"name": t, "days": list(SLA.get(t, (3, 3)))}
                 for t in OPTIONS["types"]]
# what a status means: open (clock runs), waiting (on the requester), paused, closed
DEFAULT_STATUSES = [{"name": n, "kind": k} for n, k in zip(STATUSES, ["open", "open", "waiting", "paused", "closed", "closed"])]
DEFAULT_PRIORITIES = [{"name": "Urgent", "hint": "Blocking live work, or something is broken now"},
                      {"name": "Important", "hint": "Needed this week, with a clear deadline"},
                      {"name": "Nice to Have", "hint": "No hard deadline, can wait"}]
# fields kept in their own column (they were there before desks); any other field lives in requests.data
COLUMNS = ("team", "platforms", "details", "impact", "links", "notes")
KINDS = ("text", "area", "date", "choice", "multi")


def field_(fid, label, kind="area", required=False, hint="", options=()):
    return {"id": fid, "label": label, "type": kind, "required": required, "hint": hint, "options": list(options)}


def default_desk_config() -> dict:
    """The first desk's form."""
    return {"titleLabel": "Client or project", "titleHint": "",
            "typeLabel": "Request type", "due": "required", "types": DEFAULT_TYPES, "statuses": DEFAULT_STATUSES,
            "priorities": DEFAULT_PRIORITIES, "fields": [
                field_("team", "Your team", "choice", True, options=OPTIONS["teams"]),
                field_("platforms", "Platforms", "multi", True, options=OPTIONS["platforms"]),
                field_("details", "What do you need?", required=True, hint="At least 3 to 4 sentences: what needs doing, which platform or tool, and any context. Vague requests will be sent back."),
                field_("impact", "Why is this needed and what is the business impact?", required=True, hint="For example: a campaign goes live, or tracking is broken and we are losing conversion data."),
                field_("links", "Relevant links", hint="Docs, screenshots or links. One per line."),
                field_("notes", "Anything else we should know?", hint="Access issues, dependencies, earlier attempts, related requests.")]}


def new_config() -> dict:
    return {"titleLabel": "Subject", "titleHint": "", "typeLabel": "Request type", "due": "optional",
            "types": [{"name": "General request", "days": [3, 3]}], "statuses": DEFAULT_STATUSES,
            "priorities": DEFAULT_PRIORITIES, "fields": [
                field_("details", "What do you need?", required=True), field_("links", "Relevant links")]}


def text_(value, limit: int, what: str, required: bool = True) -> str:
    value = " ".join(str(value or "").split())
    if required and not value:
        raise Bad(f"Fill in: {what}.")
    if len(value) > limit:
        raise Bad(f"Too long: {what} (max {limit} characters).")
    return value


def named(items, low: int, high: int, what: str) -> list:
    """A list of settings rows with short, unique names."""
    if not isinstance(items, list) or not low <= len(items) <= high or not all(isinstance(i, dict) for i in items):
        raise Bad(f"Keep between {low} and {high} {what}.")
    seen = set()
    for item in items:
        item["name"] = text_(item.get("name"), 60, what + " name")
        if "," in item["name"] or item["name"].lower() in seen:
            raise Bad(f"{what.capitalize()} names must differ and have no commas.")
        seen.add(item["name"].lower())
    return items


def clean_config(new: dict, old: dict) -> dict:
    """Never store what the page sent as it is: rebuild it from known keys."""
    if not isinstance(new, dict):
        raise Bad("Bad settings.")
    types = []
    for t in named(new.get("types"), 1, 40, "request types"):
        try:
            if t.get("hours"):
                sla_ = {"hours": int(t["hours"])}
                ok = 1 <= sla_["hours"] <= 90
            else:
                low, high = (int(x) for x in t.get("days"))
                sla_, ok = {"days": [low, high]}, 1 <= low <= high <= 90
        except (TypeError, ValueError):
            ok = False
        if not ok:
            raise Bad(f"Set an SLA for {t['name']}: days like 3 or 7-14, or hours like 4h.")
        types.append({"name": t["name"], **sla_})
    statuses = [{"name": x["name"], "kind": x.get("kind")} for x in named(new.get("statuses"), 2, 12, "statuses")]
    kinds = [x["kind"] for x in statuses]
    if any(k not in ("open", "waiting", "paused", "closed") for k in kinds) or "open" not in kinds or "closed" not in kinds:
        raise Bad("Keep at least one open and one closed status.")
    priorities = [{"name": x["name"], "hint": text_(x.get("hint"), 120, "priority hint", False)}
                  for x in named(new.get("priorities"), 1, 6, "priorities")]
    fields = new.get("fields")
    if not isinstance(fields, list) or len(fields) > 20 or not all(isinstance(f, dict) for f in fields):
        raise Bad("Keep the form to 20 fields or fewer.")
    had, used, out = {f["id"] for f in old.get("fields", [])}, set(), []
    for f in fields:
        label, kind = text_(f.get("label"), 120, "field label"), f.get("type")
        if kind not in KINDS:
            raise Bad(f"Pick a type for {label}.")
        fid = f.get("id")
        if fid not in had or fid in used:
            fid = "f" + os.urandom(4).hex()
        used.add(fid)
        options = [text_(o, 60, "choice") for o in f.get("options") or [] if str(o).strip()]
        if kind in ("choice", "multi") and not 1 <= len(options) <= 40:
            raise Bad(f"Give {label} between 1 and 40 choices.")
        if any("," in o for o in options):
            raise Bad("Choices cannot contain commas.")
        out.append(field_(fid, label, kind, bool(f.get("required")), text_(f.get("hint"), 300, "hint", False),
                          dict.fromkeys(options) if kind in ("choice", "multi") else ()))
    due = new.get("due")
    if due not in ("required", "optional", "off"):
        raise Bad("Choose whether the needed-by date is required.")
    picked = new.get("assignable") if isinstance(new.get("assignable"), list) else []
    return {"assignable": list(dict.fromkeys(str(e).lower() for e in picked[:50])), "assignee": str(new.get("assignee") or "").lower(),
            "titleLabel": text_(new.get("titleLabel"), 60, "title label"), "titleHint": text_(new.get("titleHint"), 300, "title hint", False),
            "typeLabel": text_(new.get("typeLabel"), 60, "type label"), "due": due, "types": types, "statuses": statuses,
            "priorities": priorities, "fields": out}


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower().replace("&", " and ")).strip("-")


def desk_by(con, key) -> dict:
    """By id or by the slug in the address."""
    column = "id" if isinstance(key, int) else "slug"
    row = con.execute(f"SELECT * FROM desks WHERE {column}=?", (key,)).fetchone()
    if not row:
        raise Bad("That project does not exist.", 404)
    return {**dict(row), "config": json.loads(row["config"])}


def members(con, desk: int) -> dict:
    """The team: leads and members."""
    return {e: r for e, r in access_list(con, desk).items() if r != "requester"}


def access_list(con, desk: int) -> dict:
    """Everyone given this project, requesters included."""
    return dict(con.execute("SELECT email,role FROM members WHERE desk=? ORDER BY role,email", (desk,)).fetchall())


def has_access(con, desk: int, email: str) -> bool:
    return email in ADMINS or bool(con.execute("SELECT 1 FROM members WHERE desk=? AND email=?", (desk, email)).fetchone())


def can_work(con, desk: int, email: str) -> bool:
    return email in ADMINS or bool(con.execute("SELECT 1 FROM members WHERE desk=? AND email=? AND role<>'requester'", (desk, email)).fetchone())


def can_lead(con, desk: int, email: str) -> bool:
    return email in ADMINS or bool(con.execute("SELECT 1 FROM members WHERE desk=? AND email=? AND role='lead'", (desk, email)).fetchone())


def status_kind(config: dict, name: str) -> str:
    return next((x["kind"] for x in config["statuses"] if x["name"] == name), "open")


def closed_sql(config: dict) -> tuple:
    return tuple(x["name"] for x in config["statuses"] if x["kind"] == "closed")


SCHEMA = """
CREATE TABLE IF NOT EXISTS requests(
  id INTEGER PRIMARY KEY, created REAL, updated REAL, email TEXT, name TEXT, team TEXT, client TEXT,
  platforms TEXT, types TEXT, details TEXT, impact TEXT, due TEXT, priority TEXT, links TEXT, notes TEXT,
  status TEXT DEFAULT 'New', assignee TEXT DEFAULT '', closed REAL, reply INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY, request INTEGER, at REAL, author TEXT, body TEXT, kind TEXT);
CREATE TABLE IF NOT EXISTS people(email TEXT PRIMARY KEY, name TEXT, role TEXT DEFAULT '', seen REAL, welcomed REAL);
CREATE TABLE IF NOT EXISTS watchers(request INTEGER, email TEXT, PRIMARY KEY(request, email));
CREATE TABLE IF NOT EXISTS desks(id INTEGER PRIMARY KEY, slug TEXT UNIQUE, name TEXT, about TEXT DEFAULT '', config TEXT, archived INTEGER DEFAULT 0, created REAL);
CREATE TABLE IF NOT EXISTS members(desk INTEGER, email TEXT, role TEXT, PRIMARY KEY(desk, email));
CREATE TABLE IF NOT EXISTS time_log(id INTEGER PRIMARY KEY, request INTEGER, email TEXT, day TEXT, minutes INTEGER, note TEXT, at REAL);
"""


def db() -> sqlite3.Connection:
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    return con


class Bad(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def set_up(con):
    con.executescript(SCHEMA)
    def columns(table):
        return {r[1] for r in con.execute(f"PRAGMA table_info({table})")}
    have = columns("people")
    for column, kind in (("role", "TEXT DEFAULT ''"), ("seen", "REAL")):  # databases from before roles
        if column not in have:
            con.execute(f"ALTER TABLE people ADD COLUMN {column} {kind}")
    if "welcomed" not in have:  # whoever is already here gets no welcome email now
        con.execute("ALTER TABLE people ADD COLUMN welcomed REAL")
        con.execute("UPDATE people SET welcomed=?", (time.time(),))
    for table, column, kind in (("requests", "desk", "INTEGER DEFAULT 1"), ("requests", "data", "TEXT DEFAULT '{}'"),
                                ("comments", "desk", "INTEGER DEFAULT 0")):
        if column not in columns(table):
            con.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
    refresh_admins(con)
    if not con.execute("SELECT 1 FROM desks").fetchone():  # everything so far belongs to the first desk
        con.execute("INSERT INTO desks(id,slug,name,about,config,created) VALUES(1,'support','Support',?,?,?)",
                    ("General requests.", json.dumps(default_desk_config()), time.time()))
        saved = dict(con.execute("SELECT email,role FROM people WHERE role<>''").fetchall())
        team = {e for e in TEAM if saved.get(e, "team") in ("team", "admin")} | {e for e, r in saved.items() if r in ("team", "admin")}
        for e in team | set(ADMINS):
            con.execute("INSERT OR IGNORE INTO members VALUES(1,?,?)", (e, "lead" if e in ADMINS else "member"))
        con.execute("UPDATE people SET role='user' WHERE role='team'")  # desk membership replaces this role
    if not con.execute("PRAGMA user_version").fetchone()[0]:  # once: projects became invite-only, keep people who already raised
        con.execute("INSERT OR IGNORE INTO members SELECT DISTINCT desk, email, 'requester' FROM requests WHERE email LIKE '%@%'")
        con.execute("PRAGMA user_version=1")


def refresh_admins(con):
    """Rebuilt in place: the owners plus anyone made an admin."""
    ADMINS[:] = dict.fromkeys(OWNERS + [r[0] for r in con.execute("SELECT email FROM people WHERE role='admin' ORDER BY email")])


def role_of(con, email: str) -> str:
    if email in OWNERS:
        return "admin"
    row = con.execute("SELECT role FROM people WHERE email=?", (email,)).fetchone()
    return (row and row[0]) or "user"


def admin_only(email: str):
    if email not in ADMINS:
        raise Bad("Only an admin can do this.", 403)


def check_address(value) -> str:
    who = str(value or "").strip().lower()
    if not (who.endswith("@" + DOMAIN) and MENTION.fullmatch("@" + who)):
        raise Bad(f"Enter an @{DOMAIN} address.")
    return who


def people_list(con, email: str) -> list[dict]:
    admin_only(email)
    rows = {r["email"]: dict(r) for r in con.execute("SELECT email,name,seen FROM people")}
    known = con.execute("SELECT email FROM requests UNION SELECT author FROM comments UNION SELECT assignee FROM requests UNION SELECT email FROM members")
    for e in [r[0] for r in known] + ADMINS:
        if e and "@" in e:
            rows.setdefault(e, {"email": e, "name": "", "seen": None})
    raised = dict(con.execute("SELECT email,COUNT(*) FROM requests GROUP BY email").fetchall())
    holding = {}
    for r in open_requests(con):
        holding[r["assignee"]] = holding.get(r["assignee"], 0) + 1
    desks = {}
    for m in con.execute("SELECT m.email,m.role,d.slug FROM members m JOIN desks d ON d.id=m.desk"):
        desks.setdefault(m["email"], {})[m["slug"]] = m["role"]
    gone = {r[0] for r in con.execute("SELECT email FROM people WHERE role='removed'")}
    rows = {e: row for e, row in rows.items() if e not in gone}
    for e, row in rows.items():
        row.update(name=row["name"] or name_of(con, e), role=role_of(con, e), fixed=e in OWNERS, raised=raised.get(e, 0),
                   open=holding.get(e, 0), desks=desks.get(e, {}))
    return sorted(rows.values(), key=lambda r: (["admin", "user", "blocked"].index(r["role"]), r["name"].lower()))


def open_requests(con):
    """Every request not in a closed status of its desk."""
    configs = {d["id"]: json.loads(d["config"]) for d in con.execute("SELECT id,config FROM desks")}
    return [r for r in con.execute("SELECT id,desk,assignee,status,types,created FROM requests")
            if status_kind(configs[r["desk"]], r["status"]) != "closed"]


def set_role(con, email: str, data: dict, now: float, out: list):
    admin_only(email)
    who, role = check_address(data.get("email")), data.get("role")
    if role not in ROLES:
        raise Bad("Pick a role.")
    if who in OWNERS:
        raise Bad("The owner's role cannot be changed here.")
    con.execute("INSERT INTO people(email,name,role) VALUES(?,'',?) ON CONFLICT(email) DO UPDATE SET role=excluded.role", (who, role))
    refresh_admins(con)
    comment(con, 0, email, f"Made {name_of(con, who)} {ROLES[role]}", "admin", now)
    if data.get("add") and role != "blocked":
        welcome(out, con, who, now)


def unassign(con, who: str, by: str, now: float, desk: int | None = None):
    for r in open_requests(con):
        if r["assignee"] == who and desk in (None, r["desk"]):
            con.execute("UPDATE requests SET assignee='', updated=? WHERE id=?", (now, r["id"]))
            comment(con, r["id"], by, f"Assignee: {name_of(con, who)} → Unassigned", "event", now)


def remove_person(con, email: str, data: dict, now: float):
    """Off the People list and every desk. Their requests and comments stay; signing in again starts them as a requester."""
    admin_only(email)
    who = str(data.get("email", "")).strip().lower()
    if who in OWNERS or who == email:
        raise Bad("You cannot remove the owner or yourself.")
    if "@" not in who:
        raise Bad("Pick a person.")
    name = name_of(con, who)
    con.execute("INSERT INTO people(email,name,role) VALUES(?,'','removed') ON CONFLICT(email) DO UPDATE SET role='removed', welcomed=NULL", (who,))  # added back later: welcomed again
    refresh_admins(con)
    unassign(con, who, email, now)
    con.execute("DELETE FROM members WHERE email=?", (who,))
    con.execute("DELETE FROM watchers WHERE email=?", (who,))
    comment(con, 0, email, f"Removed {name}", "admin", now)


def desk_note(con, desk: int, author: str, body: str, now: float):
    con.execute("INSERT INTO comments(request,at,author,body,kind,desk) VALUES(0,?,?,?,'admin',?)", (now, author, body, desk))


def create_desk(con, email: str, data: dict, now: float, out: list) -> str:
    admin_only(email)
    name = text_(data.get("name"), 60, "project name")
    slug = slugify(name)
    if not slug:
        raise Bad("Use letters or numbers in the name.")
    if con.execute("SELECT 1 FROM desks WHERE slug=? OR lower(name)=lower(?)", (slug, name)).fetchone():
        raise Bad("A project with that name already exists.")
    did = con.execute("INSERT INTO desks(slug,name,about,config,created) VALUES(?,?,?,?,?)",
                      (slug, name, text_(data.get("about"), 200, "description", False), json.dumps(new_config()), now)).lastrowid
    desk_note(con, did, email, f"Created the project {name}", now)
    if str(data.get("lead") or "").strip():
        set_member(con, desk_by(con, did), email, {"email": data["lead"], "role": "lead"}, now, out)
    return slug


def save_desk(con, desk: dict, email: str, data: dict, now: float):
    """Name, description and form. Renamed statuses, types and priorities carry their requests with them."""
    if not can_lead(con, desk["id"], email):
        raise Bad("Only this project's lead or an admin can change its settings.", 403)
    name = text_(data.get("name"), 60, "project name")
    if con.execute("SELECT 1 FROM desks WHERE lower(name)=lower(?) AND id<>?", (name, desk["id"])).fetchone():
        raise Bad("A project with that name already exists.")
    old, config = desk["config"], clean_config(data.get("config"), desk["config"])
    config["assignable"] = [e for e in config["assignable"] if e in members(con, desk["id"])]
    if config["assignee"] not in config["assignable"]:
        config["assignee"] = config["assignable"][0] if config["assignable"] else ""
    renames = data.get("renames") if isinstance(data.get("renames"), dict) else {}
    rows = [dict(r) for r in con.execute("SELECT id,status,types,priority FROM requests WHERE desk=?", (desk["id"],))]
    for group, column, label in (("statuses", "status", "status"), ("types", "types", "request type"), ("priorities", "priority", "priority")):
        before = [x["name"] for x in old[group]]
        after = {x["name"] for x in config[group]}
        moved = {a: b for a, b in (renames.get(group) or {}).items() if a in before and b in after and a != b}
        for r in rows:
            values = r[column].split(", ") if column == "types" else [r[column]]
            gone = [v for v in values if v in before and v not in after and v not in moved]
            if gone:
                raise Bad(f"The {label} {gone[0]} is still used by DF-{r['id']}. Rename it, or move those requests first.")
            new = ", ".join(moved.get(v, v) for v in values)
            if new != r[column]:
                con.execute(f"UPDATE requests SET {column}=? WHERE id=?", (new, r["id"]))  # column is one of three fixed names
                r[column] = new
    for r in rows:  # a status that changed meaning opens or closes its requests
        done = status_kind(config, r["status"]) == "closed"
        con.execute("UPDATE requests SET closed=CASE WHEN ? THEN COALESCE(closed,?) END WHERE id=?", (done, now, r["id"]))
    con.execute("UPDATE desks SET name=?, about=?, config=? WHERE id=?",
                (name, text_(data.get("about"), 200, "description", False), json.dumps(config), desk["id"]))
    desk_note(con, desk["id"], email, f"Changed the settings of {name}", now)


def set_member(con, desk: dict, email: str, data: dict, now: float, out: list):
    if not can_lead(con, desk["id"], email):
        raise Bad("Only this project's lead or an admin can change its team.", 403)
    who, role = check_address(data.get("email")), data.get("role")
    if role not in ("lead", "member", "requester", "none"):
        raise Bad("Pick a role.")
    if role_of(con, who) == "blocked":
        raise Bad("That person is blocked. An admin can unblock them.")
    con.execute("INSERT OR IGNORE INTO people(email,name) VALUES(?,'')", (who,))
    con.execute("UPDATE people SET role='user' WHERE email=? AND role='removed'", (who,))
    if role == "none":
        unassign(con, who, email, now, desk["id"])
        con.execute("DELETE FROM members WHERE desk=? AND email=?", (desk["id"], who))
        desk_note(con, desk["id"], email, f"Removed {name_of(con, who)} from {desk['name']}", now)
        return
    if role == "requester":  # no longer on the team, so nothing stays assigned
        unassign(con, who, email, now, desk["id"])
    con.execute("INSERT INTO members VALUES(?,?,?) ON CONFLICT(desk,email) DO UPDATE SET role=excluded.role", (desk["id"], who, role))
    desk_note(con, desk["id"], email, f"Gave {name_of(con, who)} {role} access to {desk['name']}", now)
    welcome(out, con, who, now)


def archive_desk(con, desk: dict, email: str, data: dict, now: float):
    admin_only(email)
    archived = bool(data.get("archived"))
    con.execute("UPDATE desks SET archived=? WHERE id=?", (int(archived), desk["id"]))
    desk_note(con, desk["id"], email, f"{'Archived' if archived else 'Restored'} {desk['name']}", now)


def history(con, email: str, desk: dict | None = None) -> list[dict]:
    """Latest activity. A desk's team sees all of it, others only their own requests; people changes are for admins."""
    where, args = [], []
    if desk:
        where.append("(r.desk=? OR c.desk=?)")
        args += [desk["id"], desk["id"]]
    if email not in ADMINS:
        mine = "(r.email=? OR r.id IN (SELECT request FROM watchers WHERE email=?))"
        worked = "r.desk IN (SELECT desk FROM members WHERE email=? AND role<>'requester')"
        where.append(f"({worked} OR (c.kind IN ('event','comment') AND {mine}))")
        args += [email, email, email]
        where.append("c.kind<>'admin'")
    sql = ("SELECT c.at,c.author,c.body,c.kind,c.request,r.client,d.name AS project,d.slug FROM comments c "
           "LEFT JOIN requests r ON r.id=c.request LEFT JOIN desks d ON d.id=COALESCE(r.desk,c.desk)")
    if where:
        sql += " WHERE " + " AND ".join(where)
    # shortcut: latest 500 only; add paging when people need to go further back
    return [dict(r) for r in con.execute(sql + " ORDER BY c.at DESC, c.id DESC LIMIT 500", args)]


def assignable(con, desk: dict) -> list[str]:
    """Who requests can be given to: the project's chosen people, else its whole team."""
    team = members(con, desk["id"])
    return [e for e in desk["config"].get("assignable") or [] if e in team] or list(team)


def minutes_(text: str) -> int:
    """1.5, 1h 30m or 45m."""
    t = str(text).strip().lower()
    m = re.fullmatch(r"(\d{1,2}(?:\.\d{1,2})?)\s*(?:h(?:ours?|rs?)?)?", t)
    if m:
        total = round(float(m[1]) * 60)
    else:
        m = re.fullmatch(r"(?:(\d{1,2})\s*h(?:ours?|rs?)?)?\s*(\d{1,4})\s*m(?:ins?)?", t)
        total = int(m[1] or 0) * 60 + int(m[2]) if m else 0
    if not 1 <= total <= 24 * 60:
        raise Bad("Write the time like 1.5, 1h 30m or 45m (up to 24 hours).")
    return total


def log_time(con, rid: int, email: str, data: dict, now: float):
    row = find(con, rid, email)
    if not can_work(con, row["desk"], email):
        raise Bad("Only the team can log time.", 403)
    if data.get("remove"):  # your own entry, or any if you lead the project
        con.execute("DELETE FROM time_log WHERE id=? AND request=? AND (email=? OR ?)",
                    (int(data["remove"]), rid, email, can_lead(con, row["desk"], email)))
        return
    on = day(str(data.get("day") or datetime.fromtimestamp(now, TZ).date().isoformat()))
    con.execute("INSERT INTO time_log(request,email,day,minutes,note,at) VALUES(?,?,?,?,?,?)",
                (rid, email, on, minutes_(data.get("spent", "")), text_(data.get("note"), 200, "note", False), now))


def time_report(con, email: str, desk: dict, start: str, end: str) -> list[dict]:
    if not can_work(con, desk["id"], email):
        raise Bad("Only the team can see time spent.", 403)
    rows = con.execute("SELECT t.day,t.email,t.minutes,t.note,t.request,r.client,r.types,r.data FROM time_log t "
                       "JOIN requests r ON r.id=t.request WHERE r.desk=? AND t.day BETWEEN ? AND ? ORDER BY t.day DESC, t.id DESC",
                       (desk["id"], day(start), day(end)))
    return [{**dict(r), "data": json.loads(r["data"] or "{}")} for r in rows]


def day(value: str) -> str:
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        raise Bad("Pick a real date.") from None


def comment(con, rid: int, author: str, body: str, kind: str, now: float):
    con.execute("INSERT INTO comments(request,at,author,body,kind) VALUES(?,?,?,?,?)", (rid, now, author, body, kind))


def find(con, rid: int, email: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM requests WHERE id=?", (rid,)).fetchone()
    if not row or not (can_work(con, row["desk"], email) or row["email"] == email
                       or con.execute("SELECT 1 FROM watchers WHERE request=? AND email=?", (rid, email)).fetchone()):  # same answer: don't reveal that it exists
        raise Bad("Request not found.", 404)
    return row


def proper(text: str) -> str:
    """Capital first letters, leaving the rest as typed (MD stays MD)."""
    return " ".join(w[:1].upper() + w[1:] for w in text.split())


def name_of(con, email: str) -> str:
    """The person's Google name as Auth gave it, else the first part of the address."""
    row = con.execute("SELECT name FROM people WHERE email=?", (email,)).fetchone()
    return row[0] if row and row[0] else proper(email.split("@")[0].replace(".", " "))


def participants(con, row) -> set[str]:
    """Everyone working on a request: who raised it, who has it, and anyone tagged or active on it."""
    seen = con.execute("SELECT email FROM watchers WHERE request=? UNION SELECT author FROM comments WHERE request=?",
                       (row["id"], row["id"]))
    return {e for e in {row["email"], row["assignee"], *(r[0] for r in seen)} if e and "@" in e}


def mentions(body: str) -> set[str]:
    found = {(name + (domain or "@" + DOMAIN)).lower() for name, domain in MENTION.findall(body)}
    return {e for e in found if e.endswith("@" + DOMAIN)}


# email clients ignore stylesheets, so every style is inline and the layout is tables
MAIL = """<!doctype html>
<body style="margin:0;padding:0;background:#f6f5f3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5f3;font-family:'Host Grotesk',Segoe UI,Arial,sans-serif;color:#1f1f1f">
<tr><td align="center" style="padding:21px 13px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:13px">
<tr><td style="background:#111111;border-bottom:3px solid #f39c12;border-radius:13px 13px 0 0;padding:13px 21px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="color:#ffffff;font-size:18px;font-weight:700">DeskFlow</td>
</tr></table></td></tr>
<tr><td style="padding:21px 21px 0;font-size:14px"><b>{who}</b> {headline}.</td></tr>
<tr><td style="padding:13px 21px 21px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e2e0dc;border-radius:13px">
<tr><td style="padding:21px">
<div style="font-size:12px;color:#626262">{project} / DF-{id}</div>
<div style="font-size:18px;line-height:1.35;padding:5px 0 8px"><a href="{link}" style="color:#8a5300;text-decoration:none;font-weight:600">{title}</a></div>
<span style="display:inline-block;background:#efede9;border-radius:8px;padding:3px 8px;font-size:11px;font-weight:700;text-transform:uppercase">{status}</span>
{comment}{change}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:21px"><tr>
<td style="background:#f39c12;border-radius:21px"><a href="{link}" style="display:inline-block;padding:10px 21px;color:#111111;font-size:14px;font-weight:700;text-decoration:none">View request</a></td>
</tr></table>
</td></tr></table></td></tr>
</table></td></tr></table>
</body>"""
QUOTE = """<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:21px"><tr>
<td width="45" valign="top"><div style="width:32px;height:32px;line-height:32px;border-radius:16px;background:#a6502a;color:#ffffff;text-align:center;font-size:12px;font-weight:700">{initials}</div></td>
<td valign="top" style="font-size:14px;line-height:1.6;word-break:break-word"><b>{who}</b><br>{text}</td>
</tr></table>"""


CHANGE = """<div style="margin-top:21px;font-size:14px">{label}: <span style="background:#fbe4e2;border-radius:8px;padding:2px 8px;text-decoration:line-through">{old}</span> &rarr; <span style="background:#dcefe0;border-radius:8px;padding:2px 8px;font-weight:600">{new}</span></div>"""


WELCOME_STEPS = [
    ("Raise a request", "Choose the type of work and priority, then describe what you need. Add any useful links."),
    ("Follow it", "See its current status, and whether the team needs more information from you."),
    ("Talk to the team", "Comment on your request, and type @ to tag someone."),
    ("Stay updated", "We email you when there is an update on your request."),
]
TEAM_STEPS = [
    ("Pick up requests", "See what is new, who it is assigned to and when it is due."),
    ("Keep it moving", "Update the status as you work, and ask the requester if you need more information."),
    ("Talk to the requester", "Comment on the request, and type @ to tag someone."),
    ("Stay updated", "We email you when there is an update on a request you are part of."),
]
STEP = """<tr><td width="18" valign="top" style="padding:13px 0 0;color:#f39c12;font-size:18px;line-height:1.3">&#9679;</td>
<td style="padding:13px 0 0;font-size:14px;line-height:1.6"><b>{title}</b><br>{text}</td></tr>"""
WELCOME = """<!doctype html>
<body style="margin:0;padding:0;background:#f6f5f3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f5f3;font-family:'Host Grotesk',Segoe UI,Arial,sans-serif;color:#1f1f1f">
<tr><td align="center" style="padding:21px 13px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:13px">
<tr><td style="background:#111111;border-bottom:3px solid #f39c12;border-radius:13px 13px 0 0;padding:13px 21px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="color:#ffffff;font-size:18px;font-weight:700">DeskFlow</td>
</tr></table></td></tr>
<tr><td style="padding:34px 34px 0">
<div style="font-size:21px;font-weight:700">Welcome, {name}</div>
<div style="font-size:14px;line-height:1.6;padding-top:8px">{intro}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px">{steps}</table>
</td></tr>
<tr><td style="padding:21px 34px 34px">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td style="background:#f39c12;border-radius:21px"><a href="{link}" style="display:inline-block;padding:10px 21px;color:#111111;font-size:14px;font-weight:700;text-decoration:none">Open DeskFlow</a></td>
</tr></table>
<div style="font-size:12px;color:#626262;padding-top:13px">Sign in with your @{domain} Google account.</div>
</td></tr>
</table></td></tr></table>
</body>"""


def initials(name: str) -> str:
    words = name.split()
    return (words[0][0] + words[1][0] if len(words) > 1 else name[:2]).upper()


def notify(out: list, con, to, actor: str, row, headline: str, text: str = "", status: str = "", change=None):
    """Queue one email per person; nobody is told about their own action."""
    who = name_of(con, actor)
    desk = desk_by(con, row["desk"])
    link = f"{ORIGIN}/deskflow/projects/{desk['slug']}#/r/{row['id']}"
    subject = " ".join(f"[DeskFlow DF-{row['id']}] {row['client']}: {headline}".split())
    if change:  # (label, old, new)
        text = f"{change[0]}: {change[1]} -> {change[2]}"
    plain = f"{who} {headline}.\n\n{text}\n\nView the request: {link}\n"
    said = MENTION.sub(lambda m: f'<span style="background:#fcecd0;border-radius:8px;padding:1px 5px;font-weight:600">@{html.escape(name_of(con, ((m[1] + (m[2] or "@" + DOMAIN)).lower())))}</span>',
                       html.escape(text)).replace("\n", "<br>")
    page = MAIL.format(origin=ORIGIN, project=html.escape(desk["name"]), who=html.escape(who), headline=html.escape(headline), id=row["id"], link=link,
                       title=html.escape(row["client"]),
                       change=CHANGE.format(**dict(zip(("label", "old", "new"), map(html.escape, change)))) if change else "",
                       status=html.escape(status or row["status"]),
                       comment=QUOTE.format(initials=html.escape(initials(who)), who=html.escape(who), text="" if change else said) if text else "")
    blocked = {r[0] for r in con.execute("SELECT email FROM people WHERE role IN ('blocked','removed')")}
    out.extend((address, subject, plain, page, who) for address in sorted(set(to) - blocked - {actor, ""}))


def welcome(out: list, con, to: str, now: float):
    """Queue the welcome email, once per person, when they first have a project; its team gets its own wording."""
    rows = con.execute("SELECT id,name FROM desks WHERE archived=0 ORDER BY id").fetchall()
    working = [r[1] for r in rows if can_work(con, r[0], to)]
    names = working or [r[1] for r in rows if has_access(con, r[0], to)]
    if not names:
        return
    if not con.execute("UPDATE people SET welcomed=? WHERE email=? AND welcomed IS NULL", (now, to)).rowcount:
        return
    name = name_of(con, to).split()[0]
    link = f"{ORIGIN}/deskflow/"
    teams = f"the {names[0]} team" if len(names) == 1 else "these teams: " + ", ".join(names)
    steps = TEAM_STEPS if working else WELCOME_STEPS
    intro = ("You are now on {teams}. DeskFlow is where requests to the team come in and get worked on." if working else
             "You can now send requests to {teams}. DeskFlow is where you raise them and see how they are going.")
    plain = (f"Hi {name},\n\nWelcome to DeskFlow. {intro.format(teams=teams)}\n\n"
             + "".join(f"- {title}: {text}\n" for title, text in steps)
             + f"\nSign in with your @{DOMAIN} Google account: {link}\n")
    page = WELCOME.format(origin=ORIGIN, intro=intro.format(teams=f"<b>{html.escape(teams)}</b>"), link=link, name=html.escape(name), domain=html.escape(DOMAIN),
                          steps="".join(STEP.format(title=html.escape(t), text=html.escape(x)) for t, x in steps))
    out.append((to, "Welcome to DeskFlow", plain, page, ""))


def contacts(con, desk: dict) -> list[str]:
    """Who Bit may email for a project: the people who take requests, else its leads."""
    if desk["config"].get("assignable"):
        return assignable(con, desk)
    return sorted(e for e, role in members(con, desk["id"]).items() if role == "lead") or sorted(ADMINS)


ASKED: dict[str, list] = {}  # shortcut: the hourly limit resets on restart, store it if that is abused


def ask_team(out: list, con, email: str, data: dict, now: float):
    """A question typed to Bit, emailed to one of the project's contacts."""
    rid = data.get("request")
    if rid:
        row = find(con, int(rid) if str(rid).isdecimal() else 0, email)  # 404 unless they may see it
        desk = desk_by(con, row["desk"])
    else:
        row, desk = None, desk_by(con, str(data.get("desk", "")))
        if not has_access(con, desk["id"], email):
            raise Bad("You do not have access to that project.", 403)
    to = str(data.get("to", ""))
    if to not in contacts(con, desk):
        raise Bad("I cannot email that person.")
    question = " ".join(text_(data.get("question"), 300, "question").split())
    if not SMTP_USER:
        raise Bad("Email is not set up here.", 503)
    recent = [t for t in ASKED.get(email, []) if now - t < 3600]
    if len(recent) >= 5:
        raise Bad("That is 5 messages in an hour. Please wait, or comment on the request.", 429)
    ASKED[email] = [*recent, now]
    who = name_of(con, email)
    about, link = desk["name"], f"{ORIGIN}/deskflow/projects/{desk['slug']}"
    if row:
        about, link = f"DF-{row['id']} {row['client']} ({row['status']})", f"{link}#/r/{row['id']}"
    plain = f"{who} ({email}) asked Bit:\n\n{question}\n\nAbout: {about}\n{link}\n\nReply to this email to answer them.\n"
    page = (f"<p><b>{html.escape(who)}</b> ({html.escape(email)}) asked Bit:</p><p style=\"font-size:16px\">{html.escape(question)}</p>"
            f"<p>About: <a href=\"{html.escape(link)}\">{html.escape(about)}</a></p><p>Reply to this email to answer them.</p>")
    out.append((to, f"A user is asking: {question}", plain, page, who, email))


def send_mail(messages: list) -> bool:
    if not (messages and SMTP_USER):
        return False
    try:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=20) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            smtp.login(SMTP_USER, SMTP_PASSWORD)
            for address, subject, plain, page, who, *reply_to in messages:
                mail = EmailMessage()
                sender = f"{who} (DeskFlow)" if who else "DeskFlow"
                mail["From"], mail["To"], mail["Subject"] = Address(sender, addr_spec=MAIL_FROM), address, subject
                if reply_to:
                    mail["Reply-To"] = reply_to[0]
                mail.set_content(plain)
                mail.add_alternative(page, subtype="html")
                smtp.send_message(mail)
    except (OSError, smtplib.SMTPException) as e:  # the change is saved either way
        print(f"email not sent: {e!r}", flush=True)
        return False
    return True


def create(con, email: str, data: dict, now: float, out: list) -> int:
    desk = desk_by(con, str(data.get("desk", "")))
    if not has_access(con, desk["id"], email):
        raise Bad("You do not have access to that project.", 403)
    if desk["archived"]:
        raise Bad("That project is archived.")
    config = desk["config"]

    def value(key, label, required, limit):
        v = data.get(key, "")
        if isinstance(v, list):
            v = ", ".join(str(x).strip() for x in v if str(x).strip())
        v = str(v).strip()
        if required and not v:
            raise Bad(f"Please fill in: {label}.")
        if len(v) > limit:
            raise Bad(f"Too long: {label} (max {limit} characters).")
        return v

    row = {"name": proper(value("name", "your name", True, 100)), "client": value("client", config["titleLabel"], True, 150),
           "types": value("types", config["typeLabel"], True, 500), "priority": value("priority", "priority", True, 60)}
    if row["priority"] not in [p["name"] for p in config["priorities"]]:
        raise Bad("Pick a priority.")
    if any(t not in [x["name"] for x in config["types"]] for t in row["types"].split(", ")):
        raise Bad(f"Pick from the list: {config['typeLabel']}.")
    due = "" if config["due"] == "off" else value("due", "needed-by date", config["due"] == "required", 10)
    row["due"] = day(due) if due else ""
    extra = {}
    row.update({c: "" for c in COLUMNS})
    for f in config["fields"]:
        v = value(f["id"], f["label"], f["required"], {"area": 5000, "multi": 500}.get(f["type"], 150))
        if v and f["type"] == "date":
            v = day(v)
        if f["id"] in COLUMNS:
            row[f["id"]] = proper(v) if f["id"] == "team" else v
        elif v:
            extra[f["id"]] = v
    row.update(email=email, created=now, updated=now, desk=desk["id"], data=json.dumps(extra), status=config["statuses"][0]["name"])
    if config.get("assignable"):
        pool = assignable(con, desk)
        row["assignee"] = str(data.get("assignee") or config.get("assignee") or pool[0]).lower()
        if row["assignee"] not in pool:
            raise Bad("That person does not take requests in this project.")
    cols = ",".join(row)  # keys are the names above and COLUMNS, never from the caller
    rid = con.execute(f"INSERT INTO requests({cols}) VALUES({','.join('?' * len(row))})", list(row.values())).lastrowid
    comment(con, rid, email, "Request raised", "event", now)
    if row.get("assignee"):
        comment(con, rid, email, f"Assignee set to {name_of(con, row['assignee'])}", "event", now)
        notify(out, con, {row["assignee"]}, email, {**row, "id": rid}, "assigned a new request to you")
    return rid


def add_comment(con, rid: int, email: str, data: dict, now: float, out: list):
    row = find(con, rid, email)
    body = str(data.get("body", "")).strip()
    if not body or len(body) > 5000:
        raise Bad("Write a comment (up to 5000 characters).")
    desk = desk_by(con, row["desk"])
    team = can_work(con, desk["id"], email)
    crew = set(members(con, desk["id"]))
    internal = team and bool(data.get("internal"))
    comment(con, rid, email, body, "internal" if internal else "comment", now)
    tagged = mentions(body)
    if internal:
        tagged &= crew | set(ADMINS)  # a tag must never show an internal note to someone outside the team
    else:  # tagging someone lets them see and answer this request
        con.executemany("INSERT OR IGNORE INTO watchers VALUES(?,?)", [(rid, t) for t in tagged])
    notify(out, con, tagged, email, row, "tagged you in a comment", body)
    if internal:
        return
    con.execute("UPDATE requests SET updated=?, reply=? WHERE id=?", (now, int(not team), rid))
    others = {row["email"]} if team else {row["assignee"]} if row["assignee"] else crew
    others |= {r[0] for r in con.execute("SELECT email FROM watchers WHERE request=?", (rid,))}
    notify(out, con, others - tagged, email, row, "added a new comment", body)
    config = desk["config"]
    if not team and row["email"] == email and status_kind(config, row["status"]) == "waiting":
        opens = [x["name"] for x in config["statuses"] if x["kind"] == "open"]
        set_status(con, rid, email, opens[min(1, len(opens) - 1)] if row["assignee"] else opens[0], now, config)


def set_status(con, rid: int, email: str, status: str, now: float, config: dict):
    con.execute("UPDATE requests SET status=?, updated=?, closed=? WHERE id=?",
                (status, now, now if status_kind(config, status) == "closed" else None, rid))
    comment(con, rid, email, f"Status changed to {status}", "event", now)


def update(con, rid: int, email: str, data: dict, now: float, out: list):
    row = find(con, rid, email)
    desk = desk_by(con, row["desk"])
    if not can_work(con, desk["id"], email):
        raise Bad(f"Only the {desk['name']} team can change this.", 403)
    config = desk["config"]
    if "status" in data and data["status"] != row["status"]:
        if data["status"] not in [x["name"] for x in config["statuses"]]:
            raise Bad("Unknown status.")
        set_status(con, rid, email, data["status"], now, config)
        notify(out, con, participants(con, row), email, row, "made an update", status=data["status"],
               change=("Status", row["status"], data["status"]))
    for key, label in (("assignee", "Assignee"), ("priority", "Priority"), ("due", "Due date")):
        if key not in data or data[key] == row[key]:
            continue
        value = str(data[key])
        if key == "assignee" and value and value not in assignable(con, desk):
            raise Bad("That person does not take requests in this project.")
        if key == "priority" and value not in [p["name"] for p in config["priorities"]]:
            raise Bad("Unknown priority.")
        if key == "due":
            value = day(value)
        con.execute(f"UPDATE requests SET {key}=?, updated=? WHERE id=?", (value, now, rid))
        shown = name_of(con, value) if key == "assignee" and value else value
        comment(con, rid, email, f"{label} set to {shown or 'nobody'}", "event", now)
        if key == "assignee" and value:
            change = ("Assignee", name_of(con, row[key]) if row[key] else "Unassigned", shown)
            notify(out, con, {value}, email, row, "assigned a request to you", change=change)
            notify(out, con, {row["email"]} - {value}, email, row, "made an update", change=change)


def watch(con, rid: int, email: str, data: dict):
    """Anyone who can see a request can watch it; its team can also add or drop other watchers."""
    row = find(con, rid, email)
    who = str(data.get("email") or email).strip().lower()
    if who != email:
        if not can_work(con, row["desk"], email):
            raise Bad("Only the team can change who else is watching.", 403)
        who = check_address(who)
    if data.get("on"):
        if role_of(con, who) in ("blocked", "removed"):
            raise Bad("That person cannot be added.")
        con.execute("INSERT OR IGNORE INTO watchers VALUES(?,?)", (rid, who))
    else:
        con.execute("DELETE FROM watchers WHERE request=? AND email=?", (rid, who))


def shape(row, config: dict, team: bool) -> dict:
    """A request as the page gets it: its own fields, what its status means and when it is due."""
    r = dict(row)
    r["data"] = json.loads(r.get("data") or "{}")
    r["state"] = status_kind(config, r["status"])
    r["sla"] = sla(r, config["types"])
    if not team:
        r.pop("reply", None)
    return r


def listing(con, email: str, mine: bool = False, desk: dict | None = None) -> list[dict]:
    """A desk's team gets all of it; anyone else gets what they raised or watch."""
    where, args = [], []
    own = "(email=? OR id IN (SELECT request FROM watchers WHERE email=?))"
    if desk:
        where.append("desk=?")
        args.append(desk["id"])
    if mine or (desk and not can_work(con, desk["id"], email)):
        where.append(own)
        args += [email, email]
    elif not desk and email not in ADMINS:
        where.append(f"(desk IN (SELECT desk FROM members WHERE email=? AND role<>'requester') OR {own})")
        args += [email, email, email]
    sql = "SELECT * FROM requests" + (" WHERE " + " AND ".join(where) if where else "")
    configs = {d["id"]: json.loads(d["config"]) for d in con.execute("SELECT id,config FROM desks")}
    slugs = dict(con.execute("SELECT id,slug FROM desks").fetchall())
    rows = []
    for row in con.execute(sql + " ORDER BY updated DESC, id DESC", args):
        r = shape(row, configs[row["desk"]], can_work(con, row["desk"], email))
        r["details"] = r["details"][:160]
        r["slug"] = slugs[r["desk"]]
        for key in ("impact", "links", "notes"):
            r.pop(key, None)
        rows.append(r)
    return rows


def desk_view(con, desk: dict, email: str) -> dict:
    team = members(con, desk["id"])
    work = can_work(con, desk["id"], email)
    return {"slug": desk["slug"], "name": desk["name"], "about": desk["about"], "archived": desk["archived"],
            "access": has_access(con, desk["id"], email), "team": work, "lead": can_lead(con, desk["id"], email), "config": desk["config"],
            "members": list(team) if work else [], "assignable": assignable(con, desk),
            "roles": access_list(con, desk["id"]) if work else {},
            "sla": {t["name"]: sla_text(t) for t in desk["config"]["types"]}}


def desk_list(con, email: str) -> list[dict]:
    """Every live project can take requests from anyone; the counts cover only what the reader may see."""
    out = []
    waiting = open_requests(con)
    for row in con.execute("SELECT id FROM desks ORDER BY id").fetchall():
        d = desk_by(con, row[0])
        if not has_access(con, d["id"], email) or d["archived"] and email not in ADMINS:
            continue
        team = members(con, d["id"])
        work = can_work(con, d["id"], email)
        ids = {r["id"] for r in waiting if r["desk"] == d["id"]}
        if not work:
            ids &= {r["id"] for r in listing(con, email, True, d)}
        late = sum(1 for r in waiting if r["id"] in ids and status_kind(d["config"], r["status"]) == "open"
                   and sla(dict(r), d["config"]["types"])["by"] < datetime.now(TZ).date().isoformat())
        out.append({"slug": d["slug"], "name": d["name"], "about": d["about"], "archived": d["archived"], "role": team.get(email, ""),
                    "team": work, "lead": can_lead(con, d["id"], email), "open": len(ids), "overdue": late,
                    "members": len(team), "leads": [name_of(con, e) for e, r in team.items() if r == "lead"],
                    "total": con.execute("SELECT COUNT(*) FROM requests WHERE desk=?", (d["id"],)).fetchone()[0] if work else 0})
    return out


def detail(con, rid: int, email: str) -> dict:
    row = find(con, rid, email)
    desk = desk_by(con, row["desk"])
    team = can_work(con, desk["id"], email)
    comments = [dict(c) for c in con.execute("SELECT at,author,body,kind FROM comments WHERE request=? ORDER BY at,id", (rid,))]
    if not team:
        comments = [c for c in comments if c["kind"] != "internal"]
    watchers = [r[0] for r in con.execute("SELECT email FROM watchers WHERE request=? ORDER BY email", (rid,))]
    spent = [dict(t) for t in con.execute("SELECT id,email,day,minutes,note FROM time_log WHERE request=? ORDER BY day,id", (rid,))] if team else []
    return {"time": spent, "request": shape(row, desk["config"], team), "comments": comments, "watchers": watchers, "desk": desk_view(con, desk, email)}


TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml"}
CSP = ("default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
       "frame-ancestors 'none'; base-uri 'none'")


class Handler(BaseHTTPRequestHandler):
    server_version = "deskflow"

    def send(self, status: int, body: bytes = b"", ctype: str = "application/json", headers=()):
        self.send_response(status)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
                     ("Content-Security-Policy", CSP), ("X-Content-Type-Options", "nosniff"),
                     ("Referrer-Policy", "same-origin"), *headers):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, status: int = 200):
        self.send(status, json.dumps(data).encode())

    def file(self, name: str):
        path = HERE / "static" / name
        self.send(200, path.read_bytes(), TYPES[path.suffix])

    def user(self) -> str | None:
        cookie = self.headers.get("Cookie", "")
        if "session=" not in cookie and "df_session=" not in cookie:
            return None
        try:
            with urllib.request.urlopen(urllib.request.Request(AUTH_URL, headers={"Cookie": cookie}), timeout=5) as r:
                me = json.load(r)
                self.full_name = proper(str(me.get("name") or ""))[:100]
                self.in_labs = me.get("labs", True)
                return me["email"].lower()
        except (OSError, ValueError, KeyError):  # signed out, blocked, or Auth is down: not signed in
            return None

    def route(self):
        """The address without the /deskflow prefix (nginx usually strips it already)."""
        url = urllib.parse.urlsplit(self.path)
        return url._replace(path=url.path.removeprefix("/deskflow") or "/")

    def do_GET(self):
        url = self.route()
        if url.path == "/healthz":
            return self.send(200, b"ok\n", "text/plain")
        if url.path in ("/style.css", "/app.js", "/brain.js", "/tag.js", "/signin.js"):
            return self.file(url.path[1:])
        email = self.user()
        if url.path in ("/", "/admin") or url.path == "/projects" or re.fullmatch(r"/projects/[a-z0-9-]+/?", url.path):
            return self.file("index.html" if email else "signin.html")
        if not email:
            return self.json({"error": "Please sign in."}, 401)
        with closing(db()) as con:
            if role_of(con, email) == "blocked":
                return self.json({"error": "Your access has been turned off. Ask a DeskFlow admin."}, 403)
        query = dict(urllib.parse.parse_qsl(url.query))
        if url.path == "/api/knowledge":  # what Bit knows; signed-in people only
            return self.file("knowledge.json")
        try:
            if url.path == "/api/me":
                return self.json(self.me(email, query.get("desk")))
            with closing(db()) as con:
                desk = desk_by(con, query["desk"]) if query.get("desk") else None
                if url.path == "/api/history":
                    return self.json(history(con, email, desk))
                if url.path == "/api/time" and desk:
                    return self.json(time_report(con, email, desk, query.get("from", ""), query.get("to", "")))
                if url.path == "/api/people":
                    return self.json(people_list(con, email))
                if url.path == "/api/requests":
                    return self.json(listing(con, email, query.get("mine") == "1", desk))
                parts = url.path.split("/")
                if len(parts) == 4 and parts[2] == "requests" and parts[3].isdecimal():
                    return self.json(detail(con, int(parts[3]), email))
        except Bad as e:
            return self.json({"error": str(e)}, e.status)
        self.json({"error": "Not found."}, 404)

    def me(self, email: str, slug: str | None) -> dict:
        out = []
        with closing(db()) as con, con:
            con.execute("INSERT INTO people(email,name,seen) VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET "
                        "name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE name END, seen=excluded.seen",
                        (email, self.full_name, time.time()))
            con.execute("UPDATE people SET role='user' WHERE email=? AND role='removed'", (email,))
            if email.endswith("@" + DOMAIN):
                welcome(out, con, email, time.time())  # first sign-in only
            names = dict(con.execute("SELECT email,name FROM people WHERE name<>''").fetchall())
            known = {r[0] for r in con.execute("SELECT email FROM requests UNION SELECT author FROM comments UNION SELECT email FROM members")}
            desk = None
            if slug:
                found = desk_by(con, slug)
                # someone tagged on a request may open it without having the whole project
                if not has_access(con, found["id"], email) and not listing(con, email, True, found):
                    raise Bad("You do not have access to this project.", 403)
                desk = desk_view(con, found, email)
            desks = desk_list(con, email)
            who_to_ask = {}
            for d in desks:
                found = desk_by(con, d["slug"])
                who_to_ask[d["slug"]] = [{"email": e, "name": name_of(con, e)} for e in contacts(con, found)]
        threading.Thread(target=send_mail, args=(out,), daemon=True).start()
        return {"email": email, "mail": bool(SMTP_USER), "admin": email in ADMINS, "labs": self.in_labs, "names": names,
                "people": sorted(p for p in known if "@" in p), "desk": desk, "desks": desks, "contacts": who_to_ask}

    def do_POST(self):
        email = self.user()
        if not email:
            return self.json({"error": "Please sign in."}, 401)
        if self.headers.get("Origin") != ORIGIN:  # only our own page may post
            return self.json({"error": "Wrong origin."}, 403)
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= 40_000:
                raise Bad("That is too large.", 413)
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise Bad("Bad request.")
            parts = self.route().path.split("/")[1:]
            now = time.time()
            out = []
            with closing(db()) as con, con:  # commit on success, roll back on error
                if role_of(con, email) == "blocked":
                    raise Bad("Your access has been turned off. Ask a DeskFlow admin.", 403)
                reply = {}
                if parts == ["api", "people", "remove"]:
                    remove_person(con, email, data, now)
                elif parts == ["api", "people"]:
                    set_role(con, email, data, now, out)
                elif parts == ["api", "ask"]:
                    ask_team(out, con, email, data, now)
                elif parts == ["api", "desks"]:
                    reply = {"slug": create_desk(con, email, data, now, out)}
                elif len(parts) in (3, 4) and parts[:2] == ["api", "desks"]:
                    desk, action = desk_by(con, parts[2]), parts[3] if len(parts) == 4 else ""
                    if action == "":
                        save_desk(con, desk, email, data, now)
                    elif action == "members":
                        set_member(con, desk, email, data, now, out)
                    elif action == "archive":
                        archive_desk(con, desk, email, data, now)
                    else:
                        raise Bad("Not found.", 404)
                elif parts == ["api", "requests"]:
                    reply = {"id": create(con, email, data, now, out)}
                elif len(parts) == 4 and parts[:2] == ["api", "requests"] and parts[2].isdecimal() \
                        and parts[3] in ("comment", "update", "watch", "time"):
                    reply = {"id": int(parts[2])}
                    if parts[3] == "time":
                        log_time(con, reply["id"], email, data, now)
                    elif parts[3] == "watch":
                        watch(con, reply["id"], email, data)
                    else:
                        (add_comment if parts[3] == "comment" else update)(con, reply["id"], email, data, now, out)
                else:
                    raise Bad("Not found.", 404)
            if parts == ["api", "ask"]:  # the person is told it went, so wait and see
                if not send_mail(out):
                    raise Bad("The email did not go. Please try again, or comment on the request.", 502)
            else:
                threading.Thread(target=send_mail, args=(out,), daemon=True).start()  # after the commit
            self.json(reply)
        except Bad as e:
            self.json({"error": str(e)}, e.status)
        except ValueError:
            self.json({"error": "Bad request."}, 400)

with closing(db()) as _con:
    set_up(_con)
    _con.commit()

if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
