"""Run on the server with sudo: saves the sending mailbox and sends a test email.

sudo python3 /opt/deskflow/set_mail.py
The password is typed here, hidden, and stored only in /etc/deskflow.env (root only).
"""
import getpass
import os
import smtplib
import ssl
import subprocess
from email.message import EmailMessage
from pathlib import Path

ENV = Path("/etc/deskflow.env")

user = input("Sending address (e.g. deskflow@example.com): ").strip()
password = getpass.getpass("App password (hidden): ").replace(" ", "")
to = input("Send a test email to: ").strip()
mail = EmailMessage()
mail["From"], mail["To"], mail["Subject"] = f"DeskFlow <{user}>", to, "DeskFlow email test"
mail.set_content("Email notifications are working.")
with smtplib.SMTP("smtp.gmail.com", 587, timeout=20) as smtp:  # nothing is saved if this fails
    smtp.starttls(context=ssl.create_default_context())
    smtp.login(user, password)
    smtp.send_message(mail)
keep = [line for line in ENV.read_text().splitlines() if not line.startswith("SMTP_")]
os.umask(0o077)
ENV.write_text("\n".join([*keep, f"SMTP_USER={user}", f"SMTP_PASSWORD={password}"]) + "\n")
ENV.chmod(0o600)
subprocess.run(["systemctl", "restart", "deskflow"], check=True)
print("Saved. Check the inbox of", to)
