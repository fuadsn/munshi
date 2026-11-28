# Munshi (मुंशी)

**You say it, Munshi writes it. A credit ledger for small shops, run by voice.**

A munshi is the clerk who sits beside the shopkeeper and writes the accounts as
they are called out. Most small shops cannot afford one. Kirana stores, tea
stalls and street vendors sell on credit every day and keep track of it in a
paper notebook, or in an app that needs typing while the shop is busy and their
hands are full. Munshi replaces the typing with one sentence, said the way a
shopkeeper already says it:

> "रमेश को 200 रुपये उधार" → *"Ramesh के खाते में 200 रुपये उधार लिख दिया। अब कुल बाकी 650 रुपये।"*

It understands Hindi, Hinglish, English and Malayalam, writes the entry, and
reads the new balance back aloud so the shopkeeper never has to look at the
screen.

Built for **Build for Bharat, Round 2**. Theme: **Livelihoods and small business**.

**Live demo: https://munshi-ecru.vercel.app** (open it in Chrome or Edge and tap the mic).

## Run it

```bash
docker compose up
```

Then open **http://localhost:3000** in Chrome or Edge.

That is the whole setup. There is no `.env` file to create and there are **no
API keys**. The first start loads a few sample customers so the screen is not
empty; "Start fresh" at the bottom of the page clears them.

## The core flow

1. Tap the mic (or press Space).
2. Say what happened.
3. The entry is written and the reply is spoken back.

| You want to | Hindi / Hinglish | English | Malayalam |
| --- | --- | --- | --- |
| Give credit | रमेश को 200 रुपये उधार | Ramesh took 200 rupees on credit | രമേശിന് 200 രൂപ കടം |
| Record a payment | रमेश ने 100 रुपये दिए | Ramesh paid 100 rupees | രമേശ് 100 രൂപ തന്നു |
| Ask a balance | रमेश का कितना बाकी है | How much does Ramesh owe? | രമേശിന്റെ ബാക്കി എത്ര |
| Ask the total | कुल कितना उधार है | What is the total outstanding? | ആകെ എത്ര കിട്ടാനുണ്ട് |
| Fix a mistake | पिछली एंट्री हटाओ | Undo the last entry | അവസാനത്തെ എൻട്രി മായ്ക്കൂ |

Things that make it work in a real shop:

- **It asks when something is missing.** Say "Kiran ko udhaar likho" and it asks
  "कितने रुपये?", opens the mic again, and "do sau" completes the entry.
- **One customer across languages and scripts.** "Ramesh", "रमेश" and "രമേശ്"
  are the same account.
- **Spoken numbers.** "ढाई सौ", "साढ़े तीन हज़ार", "two hundred and fifty",
  "ഇരുനൂറ്റി അമ്പത്" as well as plain digits.
- **Safe with money.** A payment from a name that is not in the book is refused
  (it is far more likely a misheard name) and a close match is suggested. Every
  entry is read back, and "undo" removes the last one.
- **No microphone? Still usable.** Example sentences are one tap away and any
  sentence can be typed, so the flow can be checked on any device.

## How it works

```
 mic ──▶ browser speech recognition ──▶ POST /api/utterance ──▶ parser ──▶ engine ──▶ ledger.json
                                                                              │
 speaker ◀── browser speech synthesis ◀── reply in the same language ◀────────┘
```

- **Speech in and out** use the browser's built-in Web Speech API
  (`hi-IN`, `en-IN`, `ml-IN`). Nothing is installed and no key is needed.
- **Understanding** is a small rule-based parser (`src/parser.js`). It is
  offline, answers in milliseconds, and every decision can be explained, which
  matters when the output is somebody's money.
- **Storage** is one JSON file in a Docker volume. Amounts are kept in paise and
  every write is atomic.
- **Server** is plain Node.js with zero npm dependencies, so the Docker build
  has nothing to download except the base image.

```
docker-compose.yml   one service, port 3000, one data volume
Dockerfile
server.js            HTTP server and API
src/normalize.js     folds "₹200", "२००", "Rs. 200/-" into one shape
src/numbers.js       spoken amounts in three languages
src/lexicon.js       the words the parser knows
src/parser.js        sentence -> { intent, name, amount }
src/translit.js      cross-script customer matching
src/engine.js        conversation: slot filling, alternatives, replies
src/replies.js       what the app says back
src/store.js         the ledger
src/serverless.js    entry point for hosts with no disk (the Vercel demo)
api/                 Vercel functions, one line each, pointing at src/serverless.js
vercel.json          Vercel settings
public/              the app (HTML, CSS, JS, no build step)
test/                parser, engine and API tests
```

## Hosting the live demo (Vercel)

The live demo at https://munshi-ecru.vercel.app is this repo on Vercel. The
repo deploys as it is: `public/` is served as static files and
the four files in `api/` become serverless functions. No environment variables
or keys are needed.

A serverless function has no disk that survives between requests, so on Vercel
the app switches to **browser storage**: each visitor's browser keeps its own
ledger and sends it along with every request, and the reply carries the updated
ledger back. Two people trying the demo therefore never see each other's
entries. The parser, the conversation engine and the replies are the same code
that `docker compose up` runs; only where the ledger is kept differs.

## Settings

All optional. See [`.env.example`](.env.example).

| Variable | Default | Meaning |
| --- | --- | --- |
| `SHOP_NAME` | `My Shop` | Name shown under the title |
| `DEFAULT_LANG` | `hi` | `hi`, `en` or `ml` |
| `SEED_DEMO_DATA` | `true` | Load sample customers on the first start |

## Tests

```bash
node --test          # needs Node 20 or newer
# or, without Node installed:
docker run --rm -v "$PWD":/app -w /app node:22-alpine node --test
```

The tests cover the parser in all three languages, the conversation engine
(slot filling, undo, unknown names), persistence and the HTTP API.

## Known limits

- Voice input needs a browser with the Web Speech API: Chrome or Edge on
  desktop and Android. Firefox has none, so the app falls back to typing there.
- Brave has the API but no speech service behind it, so recognition fails there
  even with a working connection. Munshi detects Brave, says so, and offers
  typing instead.
- Chrome sends audio to its own speech service, so voice input needs internet.
- Browsers only allow the microphone on `localhost` or over HTTPS.
- Spoken replies need a voice for that language on the device. Hindi and
  English are common; where no Malayalam voice is installed the reply is shown
  as text instead of being read by the wrong voice.
- Recognition quality for names and accents is whatever the browser gives. The
  parser is tested on transcripts; it has not yet been measured against field
  recordings from real shops.
- Malayalam support covers the common sentence shapes and case endings; it is
  the newest of the three and the least exercised.
- One shop, one ledger, no login. This is a prototype of the core flow.

## What comes next

- A server-side speech option (Bhashini or AI4Bharat models) so it works on any
  phone and browser, including low-end Android devices.
- Payment reminders by voice: "Ramesh ko yaad dilao" sends a WhatsApp or SMS.
- More languages, starting with Tamil, Telugu, Bengali and Marathi.
- Multi-shop accounts, backup and export.
