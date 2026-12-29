import json
from contextlib import closing
import os
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.update(TEAM="lead@example.com", DB=os.path.join(tempfile.mkdtemp(), "t.db"))
import app  # noqa: E402

DM = "support"
FORM = {"desk": DM, "name": "A", "team": ["Sales"], "client": "Acme", "platforms": ["Analytics"], "types": ["Report"],
        "details": "Audit it.", "impact": "Launch.", "due": "2027-01-05", "priority": "Urgent"}


class Auth(BaseHTTPRequestHandler):
    """Stands in for the Auth portal: the cookie value is the person signed in."""

    def do_GET(self):
        who = self.headers.get("Cookie", "").partition("session=")[2]
        body = json.dumps({"email": who}).encode() if who != "gone" else b"<html>sign in</html>"
        self.send_response(200)
        self.end_headers()
        self.wfile.write(body)

    log_message = lambda *a: None


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class Flow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.Handler.log_message = lambda *a: None
        cls.server, cls.labs = serve(app.Handler), serve(Auth)
        app.AUTH_URL = f"http://127.0.0.1:{cls.labs.server_port}/api/me"

        with closing(app.db()) as con, con:  # projects are invite-only
            for who in ("ann", "bob"):
                con.execute("INSERT OR IGNORE INTO members VALUES(1,?,'requester')", (who + "@example.com",))

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.labs.shutdown()
        cls.labs.server_close()

    def call(self, who, path, body=None, origin=app.ORIGIN):
        cookie = "session=" + (who if who == "gone" else who + "@example.com") if who else ""
        req = urllib.request.Request(f"http://127.0.0.1:{self.server.server_port}{path}",
                                     data=None if body is None else json.dumps(body).encode(),
                                     headers={"Cookie": cookie, "Origin": origin})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            return e.code, json.load(e)

    def test_assign_and_time(self):
        with closing(app.db()) as con, con:
            for who in ("jay", "lead"):
                con.execute("INSERT OR REPLACE INTO members VALUES(1,?,?)", (who + "@example.com", "member" if who == "jay" else "lead"))
        desk = self.call("lead", "/api/me?desk=" + DM)[1]["desk"]
        config = {**desk["config"], "assignable": ["jay@example.com", "lead@example.com", "nobody@example.com"], "assignee": "jay@example.com"}
        for t in config["types"]:
            t.setdefault("days", None)
        save = {"name": desk["name"], "about": desk["about"], "config": config}
        self.assertEqual(self.call("lead", "/api/desks/" + DM, save)[0], 200)
        try:
            rid = self.call("ann", "/api/requests", FORM)[1]["id"]  # nothing picked: the preselected person
            self.assertEqual(self.call("ann", f"/api/requests/{rid}")[1]["request"]["assignee"], "jay@example.com")
            self.assertEqual(self.call("ann", "/api/requests", {**FORM, "assignee": "ann@example.com"})[0], 400)
            path = f"/api/requests/{rid}/time"
            self.assertEqual(self.call("ann", path, {"spent": "1h"})[0], 403)
            self.assertEqual(self.call("jay", path, {"spent": "lots"})[0], 400)
            self.assertEqual(self.call("jay", path, {"spent": "1h 30m", "day": "2027-01-04"})[0], 200)
            self.assertEqual(self.call("jay", f"/api/requests/{rid}")[1]["time"][0]["minutes"], 90)
            self.assertEqual(self.call("ann", f"/api/requests/{rid}")[1]["time"], [])  # requesters never see it
            report = f"/api/time?desk={DM}&from=2027-01-01&to=2027-01-31"
            self.assertEqual(self.call("jay", report)[1][0]["minutes"], 90)
            self.assertEqual(self.call("ann", report)[0], 403)
            self.assertEqual([app.minutes_(x) for x in ("2", "1.5", "45m", "2h")], [120, 90, 45, 120])
        finally:
            self.call("lead", "/api/desks/" + DM, {**save, "config": {**config, "assignable": []}})

    def test_flow(self):
        self.assertEqual(self.call(None, "/api/requests")[0], 401)
        self.assertEqual(self.call("gone", "/api/requests")[0], 401)
        self.assertEqual(self.call("ann", "/api/requests", FORM, origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("ann", "/api/requests", {**FORM, "client": ""})[0], 400)
        self.assertEqual(self.call("ann", "/api/requests", {**FORM, "due": "soon"})[0], 400)
        status, made = self.call("ann", "/api/requests", FORM)
        self.assertEqual(status, 200)
        url = f"/api/requests/{made['id']}"

        self.assertEqual(self.call("bob", url)[0], 404)  # someone else's request
        self.assertEqual(self.call("bob", url + "/comment", {"body": "hi"})[0], 404)
        self.assertEqual(self.call("bob", "/api/requests")[1], [])
        self.assertEqual(self.call("ann", url + "/update", {"status": "Completed"})[0], 403)

        self.assertEqual(self.call("lead", url + "/update", {"status": "Need More Info", "assignee": "lead@example.com"})[0], 200)
        self.assertEqual(self.call("lead", url + "/update", {"assignee": "bob@example.com"})[0], 400)
        self.call("lead", url + "/comment", {"body": "secret", "internal": True})
        self.assertNotIn("secret", json.dumps(self.call("ann", url)[1]))
        self.assertIn("secret", json.dumps(self.call("lead", url)[1]))

        self.call("ann", url + "/comment", {"body": "Here is the access.", "internal": True})
        seen = self.call("lead", url)[1]
        self.assertEqual((seen["request"]["status"], seen["request"]["reply"]), ("In Progress", 1))
        self.assertEqual(seen["comments"][-2]["kind"], "comment")  # requesters cannot write internal notes

        self.call("lead", url + "/update", {"status": "Completed"})
        self.assertIsNotNone(self.call("ann", url)[1]["request"]["closed"])
    def test_mail_and_tags(self):
        sent, real = [], app.send_mail
        app.send_mail = lambda messages: sent.extend(messages)
        self.addCleanup(setattr, app, "send_mail", real)
        url = f"/api/requests/{self.call('ann', '/api/requests', FORM)[1]['id']}"
        told = lambda: (time.sleep(0.2), sorted((to.split("@")[0], s.split(": ", 1)[1]) for to, s, *_ in sent), sent.clear())[1]

        self.call("lead", url + "/update", {"status": "In Progress"})
        self.assertEqual(told(), [("ann", "made an update")])
        self.assertEqual(self.call("cara", url)[0], 404)
        out = []
        con = app.db()
        self.addCleanup(con.close)
        con.execute("INSERT OR REPLACE INTO people(email,name) VALUES('cara@example.com','Cara Lee')")
        con.commit()
        app.notify(out, con, ["x@example.com"], "lead@example.com", {"id": 1, "desk": 1, "client": "<b>A</b>", "status": "New"}, "added a new comment", "@cara <script>")
        self.assertNotIn("<script>", out[0][3])
        self.assertNotIn("<b>A</b>", out[0][3])
        self.assertIn(">@Cara Lee</span> &lt;script&gt;", out[0][3])
        self.call("lead", url + "/comment", {"body": "@cara please check, mail bob@example.com or @x@evil.com"})
        self.assertEqual(told(), [("ann", "added a new comment"), ("cara", "tagged you in a comment")])
        self.assertEqual(self.call("cara", url)[0], 200)
        self.call("lead", url + "/comment", {"body": "@dan secret", "internal": True})
        self.assertEqual(told(), [])
        self.assertEqual(self.call("dan", url)[0], 404)
        self.call("lead", url + "/update", {"status": "Completed"})
        self.assertEqual(told(), [("ann", "made an update"), ("cara", "made an update")])  # everyone on it, not the actor

    def test_roles_and_history(self):
        _, made = self.call("ann", "/api/requests", FORM)
        self.assertEqual(self.call("ann", "/api/people")[0], 403)
        self.assertEqual(self.call("ann", "/api/people", {"email": "ann@example.com", "role": "team"})[0], 403)
        self.assertEqual(self.call("lead", "/api/people", {"email": "x@gmail.com", "role": "team"})[0], 400)
        self.assertEqual(self.call("lead", "/api/people", {"email": "lead@example.com", "role": "blocked"})[0], 400)
        sent, real = [], app.send_mail
        app.send_mail = sent.extend
        try:
            for _ in range(2):  # adding twice, or signing in after being added, sends one welcome
                self.call("lead", "/api/people", {"email": "new.one@example.com", "role": "user", "add": True})
            self.call("new.one", "/api/me")
            self.call("fresh", "/api/me")
            time.sleep(0.3)
            self.assertEqual(sent, [])  # no welcome until there is a project to send to
            for who in ("new.one", "fresh", "fresh"):
                self.call("lead", f"/api/desks/{DM}/members", {"email": who + "@example.com", "role": "requester"})
            self.call("lead", "/api/people", {"email": "boss@example.com", "role": "admin", "add": True})
            time.sleep(0.3)
            first = len(sent)
            for role in ("none", "requester"):  # off one project and back: no second welcome
                self.call("lead", f"/api/desks/{DM}/members", {"email": "fresh@example.com", "role": role})
            time.sleep(0.3)
            self.assertEqual(len(sent), first)
            self.call("lead", "/api/people/remove", {"email": "fresh@example.com"})  # out of DeskFlow and back: welcomed again
            self.call("lead", f"/api/desks/{DM}/members", {"email": "fresh@example.com", "role": "requester"})
            time.sleep(0.3)
            self.assertEqual([m[0] for m in sent[first:]], ["fresh@example.com"])
            del sent[first:]
        finally:
            app.send_mail = real
        welcomes = [m for m in sent if m[1] == "Welcome to DeskFlow"]
        self.assertEqual(sorted(m[0] for m in welcomes), ["boss@example.com", "fresh@example.com", "new.one@example.com"])
        self.assertNotIn("SLA", welcomes[0][2])
        for to, _, plain, page, _ in welcomes:  # an admin works the requests, the others only send them
            on_team = to == "boss@example.com"
            for body in (plain, page):
                self.assertEqual("You are now on" in body and "Pick up requests" in body, on_team)
                self.assertEqual("You can now send requests" in body and "Raise a request" in body, not on_team)
                self.assertEqual("your request" in body, not on_team)
        self.assertEqual(self.call("boss", "/api/people")[0], 200)
        self.call("lead", "/api/people", {"email": "boss@example.com", "role": "user"})
        self.assertEqual(self.call("boss", "/api/people")[0], 403)

        join = lambda who, role, desk=DM, by="lead": self.call(by, f"/api/desks/{desk}/members", {"email": who + "@example.com", "role": role})[0]
        desk_of = lambda who, desk=DM: self.call(who, f"/api/me?desk={desk}")[1]["desk"]
        self.assertEqual(join("sam", "member"), 200)
        _, mine = self.call("ann", "/api/requests", FORM)
        self.call("lead", f"/api/requests/{mine['id']}/update", {"assignee": "sam@example.com"})
        self.assertEqual(self.call("sam", "/api/people/remove", {"email": "ann@example.com"})[0], 403)
        self.assertEqual(self.call("lead", "/api/people/remove", {"email": "lead@example.com"})[0], 400)
        self.assertEqual(self.call("lead", "/api/people/remove", {"email": "sam@example.com"})[0], 200)
        listed = lambda: [p["email"] for p in self.call("lead", "/api/people")[1]]
        self.assertNotIn("sam@example.com", listed())
        self.assertEqual(self.call("lead", f"/api/requests/{mine['id']}")[1]["request"]["assignee"], "")
        self.assertEqual(self.call("sam", "/api/me")[1]["desks"], [])  # back, with no projects
        self.assertIn("sam@example.com", listed())
        self.assertEqual(join("tom", "member"), 200)
        self.assertTrue(desk_of("tom")["team"])
        self.assertFalse(desk_of("tom")["lead"])
        self.assertEqual(join("zed", "member", by="tom"), 403)
        kinds = lambda who: {i["kind"] for i in self.call(who, f"/api/history?desk={DM}")[1]}
        self.assertIn("admin", kinds("lead"))
        self.assertNotIn("admin", kinds("tom"))
        self.call("lead", f"/api/requests/{made['id']}/comment", {"body": "secret", "internal": True})
        self.assertNotIn("internal", kinds("ann"))
        self.assertEqual(self.call("zed", f"/api/history?desk={DM}")[1], [])
        self.call("lead", "/api/people", {"email": "tom@example.com", "role": "blocked"})
        self.assertEqual(self.call("tom", "/api/requests")[0], 403)
        self.assertEqual(self.call("tom", "/api/requests", FORM)[0], 403)

    def test_access(self):
        form = {**FORM}
        self.assertEqual(self.call("new", "/api/requests", form)[0], 403)
        me = self.call("new", "/api/me")[1]
        self.assertEqual(me["desks"], [])
        self.assertEqual(self.call("new", f"/api/me?desk={DM}")[0], 403)
        allow = lambda role: self.call("lead", f"/api/desks/{DM}/members", {"email": "new@example.com", "role": role})[0]
        self.assertEqual(allow("requester"), 200)
        desk = self.call("new", f"/api/me?desk={DM}")[1]["desk"]
        self.assertEqual((desk["access"], desk["team"], desk["members"]), (True, False, []))
        status, made = self.call("new", "/api/requests", form)
        self.assertEqual(status, 200)
        self.assertEqual(allow("none"), 200)
        self.assertEqual(self.call("new", "/api/me")[1]["desks"], [])
        self.assertEqual(self.call("new", "/api/requests", form)[0], 403)
        self.assertEqual(self.call("new", f"/api/requests/{made['id']}")[0], 200)  # their own request stays readable

    def test_desks(self):
        self.assertEqual(self.call("ann", "/api/desks", {"name": "Design Team"})[0], 403)
        self.assertEqual(self.call("lead", "/api/desks", {"name": "Design Team", "lead": "mia@example.com"}), (200, {"slug": "design-team"}))
        self.assertEqual(self.call("lead", "/api/desks", {"name": "design team"})[0], 400)
        me = self.call("mia", "/api/me?desk=design-team")[1]
        self.assertEqual((me["desk"]["team"], me["desk"]["lead"], me["admin"]), (True, True, False))
        config = me["desk"]["config"]
        config["fields"].append({"label": "Channel", "type": "choice", "required": True, "options": ["Web", "Social"]})
        config["types"].append({"name": "Banner", "hours": 4})
        save = lambda who, renames=None: self.call(who, "/api/desks/design-team", {"name": "Design Team", "config": config, "renames": renames or {}})
        self.assertEqual(save("ann")[0], 403)
        self.assertEqual(save("mia")[0], 200)
        config = self.call("mia", "/api/me?desk=design-team")[1]["desk"]["config"]
        channel = config["fields"][-1]["id"]
        self.assertEqual(self.call("mia", "/api/desks/design-team/members", {"email": "ann@example.com", "role": "requester"})[0], 200)
        form = {"desk": "design-team", "name": "Ann", "client": "Spring", "types": ["Banner"], "details": "x", "priority": "Urgent"}
        self.assertEqual(self.call("ann", "/api/requests", form)[0], 400)  # the new field is required
        status, made = self.call("ann", "/api/requests", {**form, channel: "Web"})
        self.assertEqual(status, 200)
        url = f"/api/requests/{made['id']}"
        self.assertEqual(self.call("mia", url)[1]["request"]["data"], {channel: "Web"})
        # desks are private from each other
        self.call("lead", f"/api/desks/{DM}/members", {"email": "dm@example.com", "role": "member"})
        self.assertEqual(self.call("dm", url)[0], 404)
        self.assertEqual(self.call("dm", url + "/watch", {"on": True})[0], 404)
        self.assertEqual(self.call("dm", "/api/requests?desk=design-team")[1], [])
        self.assertNotIn(made["id"], [r["id"] for r in self.call("dm", "/api/requests")[1]])
        self.assertEqual(self.call("lead", url)[0], 200)  # admins see every desk
        # watching
        self.assertEqual(self.call("ann", url + "/watch", {"on": True, "email": "dm@example.com"})[0], 403)
        self.assertEqual(self.call("mia", url + "/watch", {"on": True, "email": "dm@example.com"})[0], 200)
        self.assertEqual(self.call("dm", url)[1]["watchers"], ["dm@example.com"])
        self.assertEqual(self.call("dm", url + "/watch", {"on": False})[0], 200)
        self.assertEqual(self.call("dm", url)[0], 404)
        # renaming a status moves its requests; removing one in use is refused
        config["statuses"][0]["name"] = "Inbox"
        self.assertEqual(save("mia")[0], 400)
        self.assertEqual(save("mia", {"statuses": {"New": "Inbox"}})[0], 200)
        self.assertEqual(self.call("mia", url)[1]["request"]["status"], "Inbox")
        self.assertEqual(self.call("lead", "/api/desks/design-team/archive", {"archived": True})[0], 200)
        self.assertEqual(self.call("ann", "/api/requests", {**form, channel: "Web"})[0], 400)

    def test_ask_team(self):
        sent, real = [], (app.send_mail, app.SMTP_USER)
        app.send_mail, app.SMTP_USER = lambda out: sent.extend(out) or True, "x"
        try:
            app.ASKED.clear()
            desk = "support"
            self.call("lead", f"/api/desks/{DM}/members", {"email": "ann@example.com", "role": "requester"})
            ask = {"desk": desk, "to": "lead@example.com", "question": "When will\nmy tag <b> be done?"}
            self.assertEqual(self.call("ann", "/api/ask", {**ask, "to": "stranger@example.com"})[0], 400)
            self.assertEqual(self.call("ann", "/api/ask", {**ask, "request": 999})[0], 404)
            self.assertEqual(self.call("ann", "/api/ask", ask)[0], 200)
            to, subject, plain, page, who, reply_to = sent[-1]
            self.assertEqual((to, subject, reply_to), ("lead@example.com", "A user is asking: When will my tag <b> be done?", "ann@example.com"))
            self.assertNotIn("<b> be", page)
            for _ in range(4):
                self.call("ann", "/api/ask", ask)
            self.assertEqual(self.call("ann", "/api/ask", ask)[0], 429)
        finally:
            app.send_mail, app.SMTP_USER = real


class Sla(unittest.TestCase):
    def test_sla(self):
        friday = 1798200000  # Fri 25 Dec 2026, 12:00 UTC
        self.assertEqual(app.sla({"types": "Report", "created": friday}), {"days": "2 working days", "by": "2026-12-29"})
        access = {"types": "Access Request", "created": friday}
        self.assertEqual(app.sla(access), {"days": "4 working hours", "by": "2026-12-25"})
        self.assertEqual(app.sla({**access, "created": friday + 5 * 3600})["by"], "2026-12-28")
        self.assertEqual(app.sla({"types": "Other", "created": friday})["by"], "2026-12-30")
        both = app.sla({"types": "Bug Fix, Design", "created": friday})
        self.assertEqual(both, {"days": "7 to 10 working days", "by": "2027-01-08"})


if __name__ == "__main__":
    unittest.main()
