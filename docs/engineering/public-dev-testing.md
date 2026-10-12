# Letting someone test your local stack through a public link

You run the whole stack on your machine (`pnpm dev:up`) and put a Cloudflare Tunnel in front of it,
so a teammate can sign up and chat from their own browser and phone. Nothing is deployed.

**Read this first.** A tester is driving _your_ machine:

- Every chat turn runs Claude Code on your laptop with your sign-in (`RIFT_DEV_CLAUDE_CONFIG_DIR`),
  so their messages use your Claude plan.
- The dev stack has shortcuts that let anyone become anyone: fake Google, codes shown on screen, and
  a simulator where you pick who you are.

## Quick test: one command

For a short session with one tester (Adarsh, 2026-10-12):

```bash
pnpm dev:up          # once, so .dev/env.sh exists; needs RESEND_API_KEY and EMAIL_FROM in it
pnpm dev:tunnel      # opens trycloudflare.com links, repoints the stack, restarts it
pnpm dev:tunnel stop # closes them and goes back to localhost
```

It prints two links: the portal (`…/start`) for the tester, and the simulator they chat in.

A quick tunnel has **no access control**: anyone with a link can use it while it's open. So
`dev:tunnel` also:

- turns off fake Google, which makes email the only way in;
- uses real emailed codes, never codes shown on screen;
- keys rate limits on the visitor's real address (`cf-connecting-ip`).

The simulator link still lets its holder chat as anyone, so share it only with the tester and stop
the tunnel afterwards. "Connect Google Calendar" goes through Composio to Google's real consent
screen and comes back to the public link.

For anything longer than a quick session, or more than one tester, use a named tunnel behind
Cloudflare Access, as set up below.

## Named tunnel behind Cloudflare Access

The tunnel **must** sit behind Cloudflare Access with an allowlist of tester emails.

## 1. Hostnames

Use a domain you have on Cloudflare. The examples use `example.com`:

| Hostname                  | Local service          | Needed for                                     |
| ------------------------- | ---------------------- | ---------------------------------------------- |
| `rift-dev.example.com`    | `http://localhost:3000` | Sign-up portal, update pages (`/p/…`), webhooks |
| `rift-wa-sim.example.com` | `http://localhost:4800` | Simulator only (skip it with real WhatsApp)     |

## 2. Tunnel

```bash
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create rift-dev
cloudflared tunnel route dns rift-dev rift-dev.example.com
cloudflared tunnel route dns rift-dev rift-wa-sim.example.com   # simulator only
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: rift-dev
credentials-file: /Users/<you>/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: rift-dev.example.com
    service: http://localhost:3000
  - hostname: rift-wa-sim.example.com
    service: http://localhost:4800
  - service: http_status:404
```

Run it with `cloudflared tunnel run rift-dev`. It only needs to be up while people are testing.

## 3. Cloudflare Access (required)

In Cloudflare Zero Trust, go to Access → Applications → Add → Self-hosted:

- Add both hostnames to one application.
- Policy: **Allow**, with **Emails** set to the testers' addresses. One-time PIN login is enough.

Testers then see a Cloudflare email-code screen before anything of Rift's.

**Exception:** if Resend webhooks are configured, add a second application for
`rift-dev.example.com/api/webhooks/resend` with a **Bypass** policy. Resend can't log in, and the
route checks the webhook signature itself.

## 4. Point the stack at the public URLs

Edit `.dev/env.sh`. `up.sh` writes these only once, so your edits stay:

```bash
export PUBLIC_URL=https://rift-dev.example.com
export SIGNUP_URL=https://rift-dev.example.com/start
export PAGE_BASE_URL=https://rift-dev.example.com
export RIFT_WA_SIM_URL=https://rift-wa-sim.example.com   # simulator only
```

Then restart with `pnpm dev:down && pnpm dev:up`.

An `https://` `PUBLIC_URL` turns on secure (`__Host-`) cookies, and the portal's Origin checks
compare against it. Open the portal through the public URL, not `localhost`, or forms will be
refused.

## 5. What the tester does

**With the simulator** (no phone needed):

1. Open `https://rift-dev.example.com/start` and pass the Cloudflare email check.
2. Sign up with **Continue with Google**. It's the fake Google in dev, so it asks for a name and
   email.
3. Connect AI: the dev "connect" button marks a plan connected (`RIFT_DEV_FAKE_PLAN=1`).
4. Apps: skip, or connect a real Google Calendar if `COMPOSIO_API_KEY` is set.
5. WhatsApp step: **Open WhatsApp** goes to the simulator with the code prefilled. Send it, then
   chat.

The seeded people are there too: `https://rift-wa-sim.example.com/?as=Priya`.

**With real WhatsApp** (see [whatsapp-live.md](whatsapp-live.md) for pairing and the allowlist):

1. In `.dev/env.sh`:
   - set `RIFT_WHATSAPP_NUMBER` to the paired number;
   - remove `RIFT_WA_SIM_URL`, or the portal keeps linking to the simulator;
   - add the tester's number to `WA_ALLOWED_SENDERS`. Messages from anyone else are ignored.

   Then restart.
2. The tester signs up as above. At the WhatsApp step, **Open WhatsApp** opens a chat with Rift's
   number and the code prefilled. They send it from their phone, and from then on they chat in
   WhatsApp.
3. Only `rift-dev.example.com` needs the tunnel. WhatsApp itself needs no inbound URL.

**Email sign-in** sends real email only once the `EMAIL_FROM` domain is verified in Resend. Until
then, use the fake Google button.

## 6. When you're done

Stop `cloudflared` (or disable the Access application), then `pnpm dev:down`. Set `.dev/env.sh` back
to `http://localhost:…` if you want local-only cookies again.
