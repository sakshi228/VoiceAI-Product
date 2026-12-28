# Dialer integration: discovery-call brief

Goal: take the existing live voice bot (now browser-only, in the Simulator) onto real phone calls through a telephony provider.

---

## 1. What we have today (from the codebase)

| Area | Current state | Where |
|---|---|---|
| Backend | Django 6.1 + DRF, ASGI through **Channels + Daphne** | `backend/config/settings.py`, `asgi.py` |
| Live-call transport | **WebSocket** `/ws/simulator/`, browser mic ⇄ server | `backend/simulator/consumers.py` |
| Audio in (to STT) | **16 kHz mono PCM16** | `voice_engine/session.py`, `stt_sarvam.py` |
| Audio out (from TTS) | **24 kHz mono PCM16** | `voice_engine/tts_sarvam.py`, `live_models.yaml` |
| STT | Sarvam `saaras:v4` streaming, language auto-detect (Hindi / English / Hinglish), **Sarvam VAD** (speech start/end) | `live_models.yaml` |
| LLM | Gemini `gemini-2.5-flash`, streamed, thinking budget 0 | `llm_gemini.py` |
| TTS | Sarvam `bulbul:v4-flash`, `en-IN`, streamed | `tts_sarvam.py` |
| Turn-taking | Barge-in (cancel the answer in flight when the caller speaks), stale-turn protection, per-turn latency/cost benchmark | `session.py`, `turn_timer.py` |
| Persona | Campaign script from DB becomes the system prompt; greeting is sent at call start | `session.py` |
| Dialer choice in UI | Wizard step 4: `browser`, `twilio`, `dialmio`. Locked once calling starts | `frontend/src/lib/format.js` |
| Scheduling | Daily calling window per campaign (India local time), date range, weekdays | `frontend/src/lib/callingHours.js`, doc 05 |
| Concurrency (designed, not built) | `MAX_CONCURRENT_CALLS = 20`, per-campaign limit (default 5), `run_dialer` worker, row locking, heartbeat + reaper, unique `provider_call_id`, idempotent webhooks | `settings.py`, doc 14 |
| Call model | Designed (pending / completed / hung_up / failed, duration, cost, tokens) but **`calls/models.py` and `campaigns/models.py` are still stubs** | doc 06 |
| Target use | Indian BFSI-style outbound campaigns (loans, insurance, mutual funds, renewals) | mock data |

### Gaps before any real dialer works
1. **No telephony adapter.** `CallSession` takes `send_json / send_bytes / incoming` from a browser consumer. It needs a second consumer that speaks the provider's media-stream protocol.
2. **Audio format mismatch.** Phone audio is usually **8 kHz μ-law/A-law** (sometimes 8/16 kHz PCM). We need transcoding and resampling both ways (8k→16k in, 24k→8k out), or STT/TTS set to 8 kHz if Sarvam supports it for that model (check).
3. **Barge-in on the phone.** Cutting off the bot means sending the provider a "clear/stop playback" message, not just stopping our own audio.
4. **Public endpoint.** Webhooks and media WebSockets need a public **HTTPS/WSS** URL (now localhost:8001), ideally hosted in India (Mumbai) for latency.
5. **Database.** SQLite → **PostgreSQL** (row locks for the dialer worker, see doc 14). A Redis channel layer if there are several Daphne processes.
6. **Call lifecycle.** Outbound "originate call" API, status webhooks (ringing / answered / busy / no-answer / failed / completed) → `Call.status`, recording URL, call cost.
7. **Auth.** API is `AllowAny`. Webhooks need signature checks.

---

## 2. Which dialer medium to choose

There are three ways to connect the bot to the phone network:

| Option | How it works | Fit for us |
|---|---|---|
| **A. CPaaS with bidirectional media streaming over WebSocket** (Exotel, Plivo, Twilio, Vonage, etc.) | REST call to place the call; provider opens a WebSocket to us and streams caller audio; we stream bot audio back | **Best fit now.** Our pipeline is already WebSocket + raw PCM. Only a new consumer and transcoding are needed. |
| B. SIP trunk + our own media server (FreeSWITCH / Asterisk / LiveKit SIP) | Telco gives SIP trunk + DIDs; we run the RTP/media layer | Lower per-minute cost and full control at high volume, but adds a lot of infra and ops. **Phase 2** once volume is proven. |
| C. Traditional predictive/auto dialer for human agents | Built for human call centres; bot sits behind a softphone or SIP extension | Poor fit: adds latency and limits barge-in control. Use only if the client requires their existing dialer. |

**Recommendation:** go with **A, real-time bidirectional media streaming over WebSocket**, from a provider that has **Indian caller-ID numbers that comply with TRAI/DLT rules**.

- For **India-to-India BFSI calls**, an Indian CPaaS (e.g. Exotel or Plivo-India, or Dialmio if it meets the checklist below) is usually the safer choice. Twilio is fine for development and international numbers, but **verify its Indian caller-ID support**: domestic Indian outbound with a local CLI has regulatory limits for foreign CPaaS, and an international/unknown CLI hurts pickup rates badly.
- Keep the dialer behind one interface (`place_call`, `on_status`, media consumer) so Twilio and Dialmio are two adapters, matching the `dialer` field already in the UI.

> Regulatory points (TRAI DLT registration, 140-series numbers for promotional and 160-series for service/transactional calls, DND scrubbing, calling-hour limits) change often. **Confirm the current rules with the vendor and your compliance team. Do not rely on this note.**

---

## 3. What to have ready before the call

- **Use case:** outbound only, or inbound too? Promotional (sales) or service/transactional (renewal reminders, collections)? This decides the number series and DLT category.
- **Volumes:** contacts per campaign, calls per day, peak simultaneous calls (now 20 platform / 5 per campaign), average call length (estimate 1–3 min).
- **Languages:** Hindi, English, Hinglish (more later?).
- **Latency budget:** our pipeline's measured turn latency (from the Benchmarks page). The telephony leg must add as little as possible.
- **Audio facts:** we take 16 kHz PCM16 in and output 24 kHz PCM16; we can transcode.
- **Hosting:** where the backend will run (region), so they can say where their media servers are.
- **Business entity:** Indian company details (GST, KYC docs) needed for DIDs and DLT. Who owns the DLT registration: us or our client?
- **Budget target:** per-minute cost ceiling alongside our AI cost per minute (STT $0.0053 + TTS $0.020 + LLM tokens).

---

## 4. Questions to ask the vendor

### A. Media streaming (most important)
1. Do you support **bidirectional real-time audio streaming over WebSocket** (we send audio back on the same stream)? Can you share the protocol docs?
2. Audio **codec and sample rate** on the stream: μ-law 8k, PCM 8k, PCM 16k? Can we choose? Frame size / packet interval (20 ms?)
3. How do we **interrupt playback** (barge-in)? Is there a "clear" event, and how fast does it take effect?
4. Do you send **DTMF** events on the stream? Mark/ack events when our audio finishes playing?
5. Where are your **media servers** (India region)? Typical added latency, media server → our WSS endpoint?
6. Max stream duration, reconnect behaviour if our socket drops mid-call, and what the caller hears meanwhile.
7. Can the stream start **before/at answer**, so the bot greets immediately with no dead air?

### B. Call control
8. API to **originate outbound calls**: rate limits (calls per second), max **concurrent calls** per account, and how to raise them.
9. **Status webhooks:** which events (initiated, ringing, answered, busy, no-answer, failed, completed)? Retries, duplicate delivery, **signature verification**?
10. **Answering machine / voicemail detection:** available? Latency and accuracy? Cost?
11. **Warm/cold transfer** to a human agent or a number mid-call? Hang up from our side via API?
12. Ring timeout settings; how "no answer", "busy", "switched off", "invalid number" are reported (we map them to `failed` / `hung_up`).
13. **Recording:** dual-channel? Storage location and retention, download API, data residency in India?

### C. Numbers and compliance (India)
14. Can you provide **Indian caller-ID numbers** for outbound domestic calls? Which series (140 / 160 / regular DID / toll-free)? Lead time?
15. Who handles **DLT registration** (entity, headers, templates/consent) for voice, and what do you need from us?
16. **DND / NCPR scrubbing:** built in, or our job? Do you block calls outside allowed hours?
17. **Caller-ID reputation:** spam-labelling protection (Truecaller verified/branded calls), number rotation policy, pickup-rate figures for BFSI.
18. Consent and recording-disclosure requirements you enforce; any BFSI-specific (RBI/IRDAI/SEBI) constraints you have seen with other clients.
19. Data residency for audio, recordings and CDRs; certifications (ISO 27001, SOC 2); DPDP Act readiness.

### D. Commercials
20. **Per-minute price** (outbound mobile, India), billing pulse (per second / 15 s / 30 s / 60 s), streaming surcharge, number rental, AMD/recording charges, setup fees.
21. Minimum commitment / prepaid model, volume tiers.
22. A **sandbox / trial** with streaming enabled and test numbers. How fast can we get it?

### E. Support and reliability
23. Uptime SLA, status page, support hours (IST), escalation path for live incidents.
24. Failover: what happens to live calls if one media region fails?
25. Reference customers running **AI voice bots** (not just IVR) on your streaming API.

---

## 5. After the call: decision checklist

| Must have | Vendor A | Vendor B |
|---|---|---|
| Bidirectional WebSocket audio |  |  |
| Barge-in / clear-audio event |  |  |
| India media region, low added latency |  |  |
| Compliant Indian caller ID (140/160) + DLT help |  |  |
| Status webhooks + signature |  |  |
| Concurrency ≥ our peak, raisable |  |  |
| AMD available |  |  |
| Per-second billing, acceptable per-minute price |  |  |
| Sandbox available this week |  |  |

### Our build plan once a vendor is chosen
1. PostgreSQL + finish `Campaign` / `Call` models (docs 02, 06, 14).
2. `TelephonyCallConsumer` + codec/resample layer → reuse `CallSession` unchanged.
3. Provider adapter: `place_call`, webhook view (idempotent on `provider_call_id`), hang-up, clear-audio.
4. `run_dialer` worker respecting calling hours and concurrency limits.
5. Public WSS/HTTPS deployment in an India region; latency benchmark: browser vs phone.
