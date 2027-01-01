# Put Virtual Office online

This guide puts the product on the internet. You need about one hour, plus waiting time for DNS.
You do the steps with accounts and secrets. The code does the rest.

```mermaid
flowchart LR
  B[Browser] -- "https + WebSocket" --> F["Fly.io: ONE machine<br/>client files, API, office rooms"]
  F --> N[("Neon<br/>Postgres")]
  F -- "sign-in codes, invitations, alerts" --> R[Resend]
  B -. "audio + video (optional)" .-> L[LiveKit Cloud]
  F -. "tokens, permissions" .-> L
```

**One rule is important: run exactly one machine.** The office rooms live in the memory of the server. Two machines would show two different offices.

## What you need

Prices are from December 2026. Look at the price pages again before you pay.

| Service | What it does | Price |
| --- | --- | --- |
| A domain | The address, for example `office.yourcompany.com`. You can start without one: see [the free way](#the-free-way) | About $10 per year |
| [Fly.io](https://fly.io) | Runs the server | 512 MB in Frankfurt: about $4.30 per month. With a card, $5 of usage per month is free. Above $5 you pay the whole month |
| [Neon](https://neon.com) | Database | Free: 1 GB and 100 compute hours per month (about 400 hours awake). The paid plan has no minimum price |
| [Resend](https://resend.com) | Emails | Free: 100 emails per day, 3,000 per month |
| [LiveKit Cloud](https://livekit.io) | Audio and video. You can add it later | Free: 5,000 participant minutes per month, then calls stop. Next plan: from $50 per month |

Do not put a secret in the chat, in the code or in an issue. Secrets go only into Fly.io and GitHub, as the steps show.

## The free way

A small team can start for $0 per month. You need a credit card for Fly.io, but no domain.

| Part | Free with | Limit |
| --- | --- | --- |
| Server | Fly.io, in your **personal** organization, with a card | $5 of usage per month. The price depends on the region. Above $5 you pay the whole month, so look at the usage page in the first weeks. Keep the 512 MB machine |
| Address | `https://your-office.fly.dev` | Not your own name |
| Database | Neon | 1 GB, and about 400 hours awake per month |
| Sign-in | Google | Each person needs a Google account |
| Audio and video | LiveKit Cloud (later) | 5,000 minutes per month: about 16 hours of meetings with 5 people |

**Without a domain, Resend sends emails only to you** (the address of your Resend account). So your team signs in with Google and joins with an invite link.

Do the steps below with these changes:

1. **Step 3:** do not add a domain. Only create the API key.
2. **Step 4:** use these values, and do not run `fly certs add`:

   ```bash
   CLIENT_ORIGIN=https://your-office.fly.dev
   EMAIL_FROM=Virtual Office <onboarding@resend.dev>
   ALERT_EMAIL=<the email address of your Resend account>
   ```

3. **[Google sign-in](#optional-google-sign-in)** is not optional. Its redirect address is `https://your-office.fly.dev/api/auth/callback/google`.
4. **Step 6:** sign in with Google. To add a person, click **Copy invite link** in the office and send them the link. Do not use the email invitation in **People**: it does not arrive.
5. **LiveKit:** the webhook address is `https://your-office.fly.dev/api/livekit/webhook`.

Tell your team to click **Continue with Google**. If they ask for an email code, the page says that the code was sent, but no email arrives.

When you buy a domain later, do steps 3 and 4 for it, and change `CLIENT_ORIGIN`, `EMAIL_FROM` and the addresses in Google and LiveKit. Everyone must sign in again, and you must make new invite links.

## Step 1. Before other people use it

1. Read `CREDITS.md`. The office pictures have a license. Clear it before you invite people from outside your team.
2. Read the privacy page (`/privacy`, text in `apps/client/src/pages/PrivacyPage.tsx`). Change it until it is correct for you. It is a draft, not legal advice.

## Step 2. Database (Neon)

1. Create a project. Choose a region near your team.
2. Open **Connect**. Turn **Connection pooling** off.
3. Copy the connection string. The host must not contain `-pooler`. The server refuses a pooled address, because the database update at the start needs a direct connection.

The server creates and updates the tables itself when it starts.

## Step 3. Email (Resend)

1. Add your domain and create the DNS records that Resend shows.
2. Wait until the domain is **Verified**. Before that, Resend sends emails only to you.
3. Create an API key with **Sending access**.

## Step 4. Server (Fly.io)

Install the [`fly` command](https://fly.io/docs/flyctl/install/) and sign in with `fly auth login`. Then, in the folder of this repository:

1. Choose a region near the database. Write it into `primary_region` in `fly.toml` (`fly platform regions` shows the list), and commit the change.
2. Create the app. The name must be free on Fly.io:

   ```bash
   fly apps create your-office
   ```

3. Make a file `.env.production` (Git ignores it) with these lines:

   ```bash
   CLIENT_ORIGIN=https://office.yourcompany.com
   BETTER_AUTH_SECRET=<the output of: openssl rand -base64 32>
   DATABASE_URL=<the direct Neon connection string>
   RESEND_API_KEY=<the Resend key>
   EMAIL_FROM=Virtual Office <office@yourcompany.com>
   ALERT_EMAIL=<your email: it gets a mail when the server has an error>
   CONTACT_EMAIL=<the email address on the privacy page>
   ```

4. Send it to Fly.io, then delete the file:

   ```bash
   fly secrets import --app your-office < .env.production
   ```

5. Connect your domain, and create the DNS records that the command shows:

   ```bash
   fly certs add office.yourcompany.com --app your-office
   ```

`CLIENT_ORIGIN` must be the exact address that people open. Sign-in works only there. With your own domain it does not work on `your-office.fly.dev`.

## Step 5. Deploy button (GitHub)

1. Create a token that can deploy only this app:

   ```bash
   fly tokens create deploy --app your-office --name github --expiry 8760h
   ```

2. In GitHub, open **Settings > Secrets and variables > Actions**.
   Add the secret `FLY_API_TOKEN` (the whole output, with `FlyV1`) and the variable `FLY_APP` (`your-office`).
3. Open **Actions > Deploy > Run workflow** on `main`.

The workflow deploys only a commit on which CI passed. At the end it checks the server and the database.
A deploy closes the open offices for some seconds, and people must click **Reconnect**. So deploy when nobody works.

Then run `fly scale show --app your-office`. It must show one machine. If it shows two, run `fly scale count 1 --app your-office`.

## Step 6. Check it

1. Open your address. Sign in with your email. The code must arrive.
2. Create the company. Invite a second email address from **People**. Open the invitation in another browser.
3. Both people must see each other walk, and the chat must work.
4. Remove the second person. They must be out at once.

## Optional: Google sign-in

In the Google Cloud console, set up the consent screen with the audience **External**. Then create an OAuth client of the type **Web application**.
Its redirect address is `https://office.yourcompany.com/api/auth/callback/google`.
Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` with `fly secrets import`, as in step 4.

## Optional: audio and video (LiveKit Cloud)

1. Create a project in a region near your team, and an API key.
2. Set these secrets with `fly secrets import`:

   ```bash
   LIVEKIT_URL=wss://your-project.livekit.cloud
   LIVEKIT_API_KEY=<key>
   LIVEKIT_API_SECRET=<secret>
   LIVEKIT_CLOUD=true
   ```

3. In LiveKit, open **Settings > Webhooks**. Add `https://office.yourcompany.com/api/livekit/webhook`, signed with the same API key.

The webhook is important: with it, the server finds and removes a person who is in a call where they must not be.

**Watch the minutes.** LiveKit counts each person for as long as they are in a call, also when nobody is near them. One person who stays in the call for 8 hours uses 480 minutes. So the free 5,000 minutes are enough for about 10 such days of one person, or 2 days of a team of five. People save minutes when they leave the call (the phone button) while they work alone.

Without these values the office works, and it shows no camera or microphone controls.

## Daily use

| Question | Answer |
| --- | --- |
| Is it online? | `https://office.yourcompany.com/__healthcheck` answers `OK`. `/api/health` also checks the database |
| Can I use an uptime monitor? | Yes, on `/__healthcheck`. A monitor on `/api/health` keeps the Neon database awake all month, and the free hours are not enough for that |
| Where are the logs? | `fly logs --app your-office` |
| How do I know about errors? | `ALERT_EMAIL` gets a mail. The first error comes at once, then at most one mail every 15 minutes |
| How do I go back to an old version? | `fly releases --image --app your-office`, then `fly deploy --ha=false --app your-office --image <old image>`. The database keeps its new tables |
| Can I use two machines? | No. See the rule at the top |

## Backups

Neon can restore the database to an earlier time: 6 hours on the free plan, and up to 7 days on the first paid plan (set it by hand).
Six hours is short. Before you have paying customers, use the paid plan, or save a copy each week on your own computer:

```bash
pg_dump "<the direct Neon connection string>" --format=custom --file=office-$(date +%F).dump
```

The copy contains personal data. Keep it private, and never put it into the repository or into GitHub Actions.
Test the restore once: make a Neon branch from an earlier time, and look at the data.

## Your legal tasks

The privacy page is a draft. If people in the EU use the product, you also need contracts for data processing with Fly.io, Neon, Resend and LiveKit (each has a standard one), and a way to answer when a person asks for their data or its deletion. Ask a lawyer if you are not sure.
