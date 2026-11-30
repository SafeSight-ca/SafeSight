# apps/ios: field client (build phases 2, 5 and 6)

Native iOS (Swift) app that drives the Meta glasses through the Wearables Device Access
Toolkit (https://github.com/meta/meta-wearables-dat-ios). Not created yet. Create the Xcode
project here on your Mac.

Planned structure:

```
Glasses/   Device Access Toolkit: camera, microphone, audio out, display (later)
Audio/     record short clips, voice-activity detection, Whisper upload, text-to-speech replies
Capture/   photo + note capture, QR scan, local save with a client-generated ID
Session/   active room and asset, sign-in
Messages/  renders Message { speak, display? } to the glasses and the phone screen
Sync/      local queue and retry (build phase 7)
```

Audio-first: every reply is spoken. The display (Ray-Ban Display) only adds a short label.
Your current Gen 2 glasses have no display, so build and test the spoken path first.
Keep the glasses code behind one interface so the phone can stand in for it.
