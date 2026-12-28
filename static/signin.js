// Remember the page an email link asked for; app.js goes back to it after sign-in.
const asked = location.pathname + location.hash;
if (asked !== "/deskflow/") sessionStorage.setItem("df-next", asked);
