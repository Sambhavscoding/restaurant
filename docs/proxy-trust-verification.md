# Verifying `TRUST_PROXY_HOPS` After Deployment

When requests flow `browser -> Vercel -> Render`, Express derives `req.ip` from `X-Forwarded-For` using `app.set("trust proxy", TRUST_PROXY_HOPS)`. If the hop count is too low, every user can appear to share the same proxy IP and hit rate limits together. If it is too high, a client could spoof `X-Forwarded-For`.

Do **not** guess the production hop count. Verify it once the app is deployed:

## Environment Variables

- `TRUST_PROXY_HOPS` (integer `0..20`, default `1`): passed to `app.set("trust proxy", config.trustProxyHops)`.
- `DEBUG_PROXY_HEADERS` (default `false`): when set to `true`, logs a JSON line per request containing `ip` (`req.ip`), `xForwardedFor`, `method`, `path`, and `trustProxyHops`.

## Post-Deployment Check

1. Keep `TRUST_PROXY_HOPS=1` initially and temporarily set `DEBUG_PROXY_HEADERS=true` on Render.
2. Open the deployed site through Vercel from **two different networks** (for example, office/home Wi-Fi and a phone on mobile data).
3. Inspect the Render logs for `"event":"debug_proxy_headers"` entries from both requests.
4. Look at `xForwardedFor` (a comma-separated list of IPs from left to right: client, proxy 1, proxy 2, ...):
   - Count how many proxy IPs sit to the right of your real client IP.
   - Example: if `xForwardedFor` is `<your-real-ip>, <vercel-ip>` (1 proxy hop in the header, plus Render's edge as the socket peer), `TRUST_PROXY_HOPS=2` or `1` depending on what Render appends — confirm that `ip` (`req.ip`) matches your **real client IP** on both networks and differs between Wi-Fi and mobile data.
5. Set `TRUST_PROXY_HOPS` to that verified number.
6. Repeat step 2–3 and confirm:
   - `req.ip` matches each client's real public IP (not Vercel's IP and not identical across networks).
   - Sending a spoofed `X-Forwarded-For: 1.2.3.4` header from a client does **not** change `req.ip` to `1.2.3.4`.
7. Set `DEBUG_PROXY_HEADERS=false` and redeploy so proxy debug logs are turned off in normal operation.
