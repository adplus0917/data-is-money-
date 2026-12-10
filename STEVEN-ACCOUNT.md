# Steven Salazar — sub account: prepared steps (Dec 10, 2026)

## Why Steven was locked out (verified in code + flow test)
- Sign-up on buildtokey.com only accepts builder or household accounts. Trade/sub
  accounts join BY BUILDER INVITE ONLY (module 46 design, Miguel, Dec 2 2026).
- The invite API works, but until the Dec 10 noon push the invite email link
  pointed at /join?token=... — a page that does not exist (404). The sub entry
  path was broken at the last step. The noon push fixes the link and adds the
  Join door to the app.
- There is no admin UI for creating accounts. The admin API route exists
  (POST /api/v1/admin/tenants) but needs the production CP_ADMIN_KEY, which
  lives only in Render (sync: false, never in the repo). Atlas does not hold
  that key, so the account itself is created by the invite route below, which
  needs no admin key.

## THE EXACT STEPS (do these AFTER the Dec 10 noon push is live, ~12:15 PM)
Who: anyone signed in on the Coastal Pointe builder tenant with a builder
account (Miguel's own login, or Andrea's builder login).

1. Go to https://buildtokey.com/app and sign in.
2. Open the Project Portal and pick the project Steven should work on
   (or use the new "Start a project" form if the project does not exist yet).
3. In the project, open People & Invites.
4. Send an invite: email ssalazar@abc-constructionservices.com, role
   "Sub / trade", company ABC X Construction Services.
5. Steven opens the email "You're invited to a BuildToKey project" and clicks
   "Accept your invite". It lands on the Join door showing the project, his
   role and who invited him.
6. Steven types his name, sets his own password, checks the terms box, and
   clicks "Accept invite & sign in". He is signed in immediately.
7. From then on he signs in at https://buildtokey.com/app with that email and
   password — no more sign-outs wiping his login (that bug is fixed in the
   same push).

Repeat step 4 on each additional project he should see. One account, many
projects.

## Fallback (only if no builder login is available)
Whoever holds the Render CP_ADMIN_KEY can create the ABC X sub tenant
directly, then step 4 above still links Steven to projects and sets his
password at join:

POST https://buildtokey.com/api/v1/admin/tenants
Header: x-api-key: <CP_ADMIN_KEY from Render>
Body: {"kind":"sub","name":"ABC X Construction Services","ownerName":"Steven Salazar","ownerEmail":"ssalazar@abc-constructionservices.com"}

The response carries Steven's account API key once — save it. He still signs
in through the invite join (step 5-6) to set his password.
