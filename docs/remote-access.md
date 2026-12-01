# Reaching your dashboard from your phone or another place

By default autobots listens on `127.0.0.1` only: nothing outside this computer can reach it. This page opens it to your own devices without exposing it to the internet.

> The token is the only lock, and autobots speaks plain HTTP. Never forward its port on your router.

## 1. Set a token and listen on the network

There is no `--host` flag: the address comes from `host` in `data/config.json` or the `AUTOBOTS_HOST` environment variable, and the token from `token` or `AUTOBOTS_TOKEN`. In `.env`:

```sh
AUTOBOTS_HOST=0.0.0.0
AUTOBOTS_TOKEN=<a long random string>
```

Restart autobots. It refuses to listen beyond loopback without a token.

## 2. Pick how to reach it

**On your home network:** open `http://<the computer's address>:4790` on the phone and enter the token once.

**From anywhere, with [Tailscale](https://tailscale.com):** install it on the computer and on the phone, sign both into the same account, and open `http://<the computer's Tailscale name>:4790`. Traffic between your devices is encrypted by Tailscale, and nothing is public.

**With HTTPS (needed to install it as an app or get notifications on a phone):** browsers allow service workers and notifications only on `localhost` or HTTPS. Tailscale can serve HTTPS for you with `tailscale serve`; see [its documentation](https://tailscale.com/kb/1242/tailscale-serve) for the current syntax, and point it at port 4790. autobots checks the `Host` header only while it listens on loopback, so keep step 1 in place.

## Install it as an app

Over HTTPS (or on the computer itself), use your browser's **Install app** or **Add to Home Screen**. The app needs the computer to be on and reachable; it keeps no offline copy.

## Be told when a task needs you

- **In the browser:** Settings → Notifications. Works while the dashboard is open.
- **Anywhere:** set `notifyWebhook` (see [Configuration](configuration.md)) to an address that turns a POST into a phone notification.

## Only looking?

A [hosted read-only copy](hosting.md) needs no open port at all.
