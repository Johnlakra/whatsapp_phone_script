# WhatsApp Assisted Sender

A separate, self-contained project that finishes the Malachi Day broadcast from
`whatsapp_phone_script` **through WhatsApp Web in a real browser, with you
pressing Send for every message**.

Playwright does the repetitive parts: it opens the chat, attaches the photo and
types the personalized caption. It never sends anything itself. You look at
the message in the browser and press Send. The tool notices the sent message,
records it and waits a few minutes before the next one.

It picks up from the old tool's `config/broadcast-log.json`, so nobody already
reached gets the message again.

## How it is organized (the "agents")

```
whatsapp-assisted-sender/
├── config/settings.json        pacing limits, browser, path to old repo
├── src/
│   ├── index.js                coordinator: import / status / preview / run / report
│   ├── agents/
│   │   ├── dataAgent.js        imports from old repo, owns the send log, builds the queue
│   │   ├── pacingAgent.js      guardian: gaps, breaks, hourly + daily caps, active hours
│   │   ├── browserAgent.js     Playwright: open chat, attach photo, type caption (never sends)
│   │   └── operatorAgent.js    you: terminal prompts, commands, countdowns
│   └── lib/
│       ├── messages.js         recipient list + message text, ported 1:1 from the old tool
│       ├── selectors.js        all WhatsApp Web selectors in one place
│       ├── store.js, paths.js
├── data/            (git-ignored) contacts, send-log.json, messages.json, photo, report
└── browser-profile/ (git-ignored) your WhatsApp Web login
```

The old repo is only read. Nothing in it is changed.

## Setup (once)

```bash
cd whatsapp-assisted-sender
npm install
npm run setup          # only needed if Google Chrome is not installed
npm run import         # copies contacts, send log, message and photo from ..
npm run status         # should show: 1038 recipients, 215 sent, 812 remaining
npm run preview -- 3   # shows the next 3 messages exactly as they'll be typed
```

## Sending

```bash
npm start
```

1. A Chrome window opens on WhatsApp Web. The first time, scan the QR code
   (phone → Linked devices → Link a device). The login is kept in
   `browser-profile/`.
2. For each person the tool opens the chat, attaches the photo and types the
   caption. The terminal shows who it is.
3. **You check the message and press Send in the browser.** The tool spots the
   sent message, logs it and starts a countdown to the next one.
4. You can type these commands in the terminal instead (then press Enter):
   - `y` I sent it (if it wasn't detected)
   - `s` skip for now (stays in the queue)
   - `n` not on WhatsApp
   - `q` quit

   A bare Enter does nothing.

Stop any time. Run `npm start` again later and it continues where it stopped.
Numbers that WhatsApp reports as invalid are marked automatically. The tool
stops immediately if WhatsApp Web shows a ban or restriction notice, or if it
gets logged out.

## Default limits (`config/settings.json` → `pacing`)

| setting | default | why |
|---|---|---|
| gap between messages | 45–90 s, random | the old run sent ~6 s apart and was banned after ~55 messages |
| break | 15–30 min every 6–10 messages | |
| per hour / per day | 25 / 40 | counts only messages sent with this tool |
| active hours | 09:30–20:30 | |
| stop after problems in a row | 3 | |

At 40 a day the 812 remaining take about 3 weeks. If you raise these limits,
the risk of a ban goes up.

## Important

- **Update the message text first.** The text says *"today, before midnight"*,
  but it was written for 1 December. Edit `data/messages.json` before sending
  more.
- **Use a number that is not restricted.** Don't use the two restricted SIMs
  or your friend's number while it is under review.
- **What actually gets numbers banned is people blocking or reporting you.**
  Many of these supporters won't have the sending number saved, so a sudden
  photo asking for money from an unknown number is likely to be reported.
  Pressing Send yourself and going slowly lowers the risk, but neither removes
  it. Automating WhatsApp Web in any form is against WhatsApp's terms.
- **The permitted way to send 800 personalized messages is the WhatsApp
  Business Platform (Cloud API)** with an approved template message. It costs
  a small fee per message, and the number won't be banned for doing it.
- **Personal data:** `data/` is git-ignored. The old repo, though, has
  supporters' names, numbers and pledge amounts committed to a **public**
  GitHub repo (see its `DELETE_PERSONAL_DATA_AFTERWARDS.md`). Make that repo
  private now.

## When WhatsApp Web changes

If the tool stops finding the attach button or the caption box, the message is
still typed into the normal chat box, and you attach the photo by hand. To fix
it properly, update the selector in `src/lib/selectors.js`. Nothing else
needs to change.
