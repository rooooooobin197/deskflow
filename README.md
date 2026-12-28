# DeskFlow

A lightweight request tracker for teams. Each team gets its own **desk**: a request form,
statuses, priorities and turnaround times (SLAs). People raise requests, the team works through
them, and everyone can see when something is due.

Plain Python and SQLite on the server, plain JavaScript in the browser. Nothing to install and
no build step.

![Board view with requests in each status](docs/board.png)

**Contents:** [Features](#features) · [Quick start](#quick-start) · [How it works](#how-it-works) ·
[Run it for real](#run-it-for-real) · [Configuration](#configuration) · [Bit, the helper](#bit-the-helper) ·
[Project layout](#project-layout) · [Security](#security) · [Limits](#limits)

## Features

**Requests**
- Board (drag a card to change status), list view and a side panel for each request
- Search and filters for your own, urgent and overdue requests
- Comments, team-only internal notes, watchers and `@mentions`
- History of what changed and who changed it

**Desks**
- A separate desk per team, private from the others
- Editable request form: text, long text, date, single choice and multiple choice fields
- Your own request types, statuses and priorities
- Optional list of who takes requests, with a preselected person

**SLAs and time**
- Turnaround per request type, in working days (a number or a range) or working hours
- Due dates skip weekends; overdue requests are flagged
- The team can log time on requests and see a report for any date range

**Also**
- Email alerts over SMTP
- Light and dark themes, works on a phone
- Bit, a small helper that answers questions without any AI service

## Screenshots

**A request, with comments and history**

![List view with a request open in the side panel](docs/request.png)

**Raising a request, with the SLA shown for each type**

![Create request form](docs/new.png)

All names and requests shown are made-up sample data.

## Quick start

You need Python 3.10 or newer.

```bash
git clone https://github.com/rooooooobin197/deskflow.git
cd deskflow
python demo.py
```

Open http://localhost:8960 and sign in as `admin@example.com`. No password is asked: **the demo
sign-in is fake and only for your own machine.** Data is saved in `deskflow.db`; delete that file
to start again.

Try this:
1. Open the **Support** desk and press **Create** to raise a request.
2. Drag it across the board and add a comment.
3. In **Control centre**, create a second desk and add `sam@example.com` as a member.
4. Sign out, sign in as `sam@example.com` and compare what Sam can see.

## How it works

### Roles

| Role | Can do |
|---|---|
| Admin | Everything: all desks, people, creating and archiving desks |
| Lead | Change their desk's settings and team, and everything a member can |
| Member | See and work on all requests of the desk, write internal notes, log time |
| Requester | Raise requests, and see and comment on their own |

Desks are invite-only. Someone who is `@mentioned` or added as a watcher can open that one request
without getting access to the desk. Blocked people cannot open DeskFlow at all.

The addresses in `TEAM` form the first desk's starting team. Admins are taken from `ADMIN`, or the
first address in `TEAM` if `ADMIN` is empty.

### Statuses

Every status has a meaning, whatever you call it:

| Meaning | Effect | Default statuses |
|---|---|---|
| open | The SLA clock matters; can become overdue | New, In Progress |
| waiting | Waiting for the requester | Need More Info |
| paused | Parked | On Hold |
| closed | Finished | Completed, Not Required |

When the requester replies to a waiting request, it moves back to an open status by itself.

### SLAs

Set them per request type in the desk's settings: `3`, `7-14` (days) or `4h` (working hours).
If a request has several types, the slowest one decides. Working hours are 10:00 to 19:00, Monday
to Friday, in the time zone set by `TZ_OFFSET`. Public holidays are not skipped.

## Run it for real

### 1. Provide sign-in

DeskFlow does not check passwords itself. You supply a small service, on the same domain, that does
(Google sign-in, your company's single sign-on, or anything else):

1. `/login` signs the person in and sets a cookie named `session` (or `df_session`).
2. `/logout` removes it.
3. `AUTH_URL` receives the browser's `Cookie` header and answers with JSON:

```json
{"email": "sam@yourcompany.com", "name": "Sam Lee", "labs": false}
```

Answer with an error status for anyone not signed in. `name` is optional. Set `labs` to `false`
to hide the "Home" link in the top bar. [demo.py](demo.py) shows the shape, **without any security**.

### 2. Run the app

```bash
TEAM=you@yourcompany.com \
ORIGIN=https://yourcompany.com \
MAIL_DOMAIN=yourcompany.com \
AUTH_URL=http://127.0.0.1:9000/me \
DB=/var/lib/deskflow/deskflow.db \
python app.py
```

Also change `@example.com` in `static/app.js` to your domain, so mentions display correctly.
The app listens on `127.0.0.1` only.

### 3. Put HTTPS in front

With nginx:

```nginx
location = /deskflow { return 301 https://$host/deskflow/; }
location /deskflow/ {
    proxy_pass http://127.0.0.1:8960/;
    proxy_set_header Host $host;
}
# plus your own /login and /logout
```

Keep it running with systemd or a similar service, and back up the database file daily.
`/healthz` answers `ok` for monitoring.

### 4. Email (optional)

Set `SMTP_USER` and `SMTP_PASSWORD`. The connection uses STARTTLS. With Gmail, use an app password.

`set_mail.py` is a helper for a Linux server: it sends a test email through Gmail, saves the login
to `/etc/deskflow.env` and restarts a `deskflow` systemd service.

## Configuration

All settings are environment variables.

| Variable | Default | Meaning |
|---|---|---|
| `TEAM` | `admin@example.com` | Comma-separated emails of the first desk's team |
| `ADMIN` | first of `TEAM` | Admins who cannot be removed from the page |
| `ORIGIN` | `https://example.com` | Public address: checked on every form post and used in email links |
| `MAIL_DOMAIN` | `example.com` | Only these addresses can be added or mentioned |
| `AUTH_URL` | `http://127.0.0.1:8960/api/auth` | Your sign-in check |
| `TZ_OFFSET` | `0` | Hours from UTC for SLA dates, for example `5.5` |
| `DB` | `deskflow.db` next to `app.py` | Database file |
| `PORT` | `8960` | Port |
| `SMTP_HOST` / `SMTP_PORT` | `smtp.gmail.com` / `587` | Mail server |
| `SMTP_USER` / `SMTP_PASSWORD` | empty | Empty means no email is sent |
| `MAIL_FROM` | `SMTP_USER` | Sender address |

The request types, platforms and SLAs a new install starts with are near the top of `app.py`.
They are only used when the database is first created; after that, edit them on the settings page.

## Bit, the helper

Bit is the little robot in the corner. It runs in the browser with fixed rules, **not an AI model**,
so nothing is sent to a third party.

- "When will my request be done?" finds the request, even with small typos
- "What is overdue?" and "What is our SLA?"
- Emails a desk contact with your question (needs SMTP; at most 5 per hour)

Teach it answers in `static/knowledge.json`. Each entry is a list of ways to ask, separated by `|`,
then the answer:

```json
["how do I reset my password|forgot password", "Use the reset link on the sign-in page."]
```

## Project layout

| File | What it is |
|---|---|
| `app.py` | The whole server: database, rules, API, emails |
| `static/app.js` | The web page |
| `static/brain.js` | How Bit understands questions |
| `static/tag.js` | Bit's drawing, animation and chat window |
| `static/knowledge.json` | What Bit knows |
| `static/style.css` | Styles |
| `demo.py` | Local demo with fake sign-in |
| `set_mail.py` | Email setup helper |
| `test_app.py` | Tests: `python -m unittest test_app` |

## Security

- Form posts are accepted only from `ORIGIN`
- A strict Content Security Policy, and user text is escaped in emails
- A request you may not see looks the same as one that does not exist
- Never expose `demo.py` to a network

## Limits

- Built for small and medium teams: one process, one SQLite file
- History shows the latest 500 entries
- No file attachments; paste links instead
- Public holidays are not part of SLA dates

## License

[MIT](LICENSE)
