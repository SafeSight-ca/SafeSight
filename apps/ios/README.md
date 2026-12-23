# apps/ios: SafeSight on the Meta glasses

A native iOS app that drives your Meta glasses through the Wearables Device Access
Toolkit (DAT 1.1.0). Every press is a conversation turn with **Safi**, the full assistant
(the same one as Ask Safi in the dashboard).

| On the glasses | What happens |
|---|---|
| **Capture button, short press** (or **Photo + talk**) | Photo on the glasses. You hear "Photo. Go ahead." Say what is wrong, or "check this area". |
| **Capture button, double press** (or **Talk**) | You hear "Go ahead." Say anything: "I'm in Room 214", "What do I need to do today?", "Start the safety walk", "The repair on D214A is done". |
| Safi asks a question | The app keeps listening: just answer ("yes", "report 1 and 3", "Room 214, Level 2"). Silence ends the conversation. |

Safi asks for the room herself and confirms it with you. Picking a room on the phone tells
her too (as if you scanned its QR code). Everything from the dashboard works by voice:
reports, hazard checks, checklists, "repair done", "what is open here".

**Safety watch (Watch mode):** when a project admin allows it, say "watch mode on" or use the
**Safety watch** switch. Then, after your photos, Safi may add one question: "I see a possible open
edge. Should I report it?" Answer yes, no, or later. The screen always shows **Safety watch: On/Off**.

**No signal:** keep working. Photos and voice notes are kept on the phone (Offline section:
"Waiting to send") and sent when the signal is back. Then say "go through my offline items"
(or press the button): Safi tells you when each was taken and what you said, and asks which
room it was. **Import from glasses** brings in photos and videos the glasses took on their own
(from the Photos app); a video becomes a photo and a voice note.

**Fallback:** the switch **Talk to Safi (full assistant)** in the Glasses section turns
on the old fixed commands (capture and ask only, room picked on the phone). Use it if
Safi is not reachable on site.

Every reply is spoken through the
glasses (audio-first); the phone screen shows the same text.

## What you need

- Mac with **Xcode 26.4 or newer** (Xcode > About Xcode). iPhone with **iOS 17.2 or newer**.
- Meta glasses (Ray-Ban Meta Gen 1 or Gen 2 work), updated in the Meta AI app.
- **Developer Mode** in the Meta AI app: Settings > App Info > tap the version number
  5 times > turn on Developer Mode > Enable. (No Developer Center app is needed for this.)
- [XcodeGen](https://github.com/yonaskolb/XcodeGen): `brew install xcodegen`

## Set up (once)

```bash
cd apps/ios
cp Config/Local.xcconfig.example Config/Local.xcconfig   # then edit it (see below)
xcodegen generate                                          # creates SafeSight.xcodeproj
open SafeSight.xcodeproj
```

In `Config/Local.xcconfig` set:
- `DEVELOPMENT_TEAM`: your Apple Team ID.
- `SAFESIGHT_BUNDLE_ID`: any unique ID, for example `ca.safesight.field.khashayar`.
- `API_BASE_URL`: where the phone finds the API (next section). Write `//` as `/$()/`.
- `SUPABASE_URL` and `SUPABASE_ANON_KEY` are already filled in (publishable key only).

Then in Xcode: pick your iPhone as the run target and press Run. The first time, iOS asks
you to trust the developer: iPhone Settings > General > VPN & Device Management.

## Where the API runs

**Option B is already set up:** `https://app.safesight.ca` (the default in
`Local.xcconfig.example`). It redeploys on every push to `main`.

**Option A, your Mac.** iPhone and Mac on the same Wi-Fi. On the Mac, in the
repo: `npm install`, copy your `.env` from Windows, then `npm run dev:lan`. Find the Mac's
IP in System Settings > Wi-Fi > Details, and set `API_BASE_URL = http:/$()/<that IP>:3000`.
University Wi-Fi (eduroam) often blocks phone-to-laptop traffic. If the app says "Can't
reach the SafeSight server", turn on your iPhone's Personal Hotspot and join it from the Mac.

**Option B, Vercel (works anywhere).** `API_BASE_URL = https:/$()/app.safesight.ca`

The server needs `OPENAI_API_KEY` in `.env` for speech-to-text.

## First run on the phone

1. Sign in as **Worker A** (password in `seed/.demo-users.json` on your computer).
2. **Connect to Meta AI**: the Meta AI app opens; approve SafeSight; it returns to SafeSight.
3. **Start**: the app turns on the glasses microphone, then the glasses camera.
   Meta AI may ask you to allow camera access for SafeSight. Allow it.
4. Pick **Room 214** and door **D214A**. Press the capture button on the glasses and say
   "The closer is missing."
5. Check: `npm run smoke` / the dashboard (phase 3) / Supabase table `records`.

## How the code is organized

```
SafeSight/App/      SafeSightApp (launch, URL callback), AppConfig, FieldModel (the capture/ask flow)
SafeSight/Glasses/  GlassesController: registration, session, camera wake-up, photos, capture button
SafeSight/Audio/    VoiceRecorder (glasses mic over Bluetooth HFP, stops on silence), Speaker (Safi's voice
                    from /api/tts, the phone's voice as backup)
SafeSight/API/      AuthService (Supabase sign-in, Keychain), APIClient (uploads, /voice, /tts, alerts), Models
SafeSight/Views/    SignInView, FieldView (with Safi's face and new alerts)
SafeSight/Brand/    Brand colours, logo views and button styles
SafeSight/Assets.xcassets  App icon, logo artwork (SVG), Safety Yellow, launch screen
project.yml         XcodeGen spec (the .xcodeproj is generated and not committed)
```

The look comes from the SafeSight brand pack (`01-Brand/SafeSight_Expanded_Brand_Pack`):
black and white are the identity, Safety Yellow (#FFC107) is only for the main action and
key states, and the logo is the pack's artwork (never retyped text). The app icon is the white
S mark on black; the launch screen is the same mark on black.

Rules from Meta's docs and samples that the code follows:
- The microphone route (Bluetooth HFP) is set up **before** the glasses camera starts.
- A cold camera wakes only with a video stream; the app streams briefly at the lowest
  setting, starts the still-photo capability, then stops the stream. Stream and photo
  cannot run together.
- Still photos and the capture button are **experimental** in DAT 1.1.0: fine for
  development and beta channels, not for a public release yet. The phone buttons always work.
- The glasses must be registered with Meta AI before a session can start.

## When something does not work

| You see | Try |
|---|---|
| Build error in Xcode | Copy the full error text and send it to Claude. |
| "Not connected to Meta AI" after approving | Developer Mode must be on; open SafeSight from the Meta AI callback, not by hand. |
| "Waiting for glasses" | Glasses on, connected in the Meta AI app, not in the case. |
| Capture button does nothing | Normal for some setups (experimental). Use the phone buttons. |
| "Can't reach the SafeSight server" | Check `API_BASE_URL`, same Wi-Fi, or use the hotspot / Vercel. |
| Replies come from the phone speaker | The glasses mic route did not connect; stop and start the glasses. |
