# Munshi (मुंशी)

**You say it, Munshi writes it. A credit ledger for small shops, run by voice.**

A munshi is the clerk who sits beside the shopkeeper and writes the accounts as
they are called out. Most small shops cannot afford one. Kirana stores, tea
stalls and street vendors sell on credit every day and keep track of it in a
paper notebook, or in an app that needs typing while the shop is busy and their
hands are full. Munshi replaces the typing with one sentence, said the way a
shopkeeper already says it:

> "रमेश को 200 रुपये उधार" → *"Ramesh के खाते में 200 रुपये उधार लिख दिया। अब कुल बाकी 650 रुपये।"*

It understands Hindi, Hinglish and English, writes the entry, and reads the
new balance back aloud so the shopkeeper never has to look at the screen.

Built for **Build for Bharat, Round 2**. Theme: **Livelihoods and small business**.

**Live demo: https://munshi-ecru.vercel.app** (tap the mic and speak).

## Run it

```bash
docker compose up
```

Then open **http://localhost:3000** in Chrome or Edge. Pick **हिंदी / Hinglish**
for Hindi or mixed Hindi-English speech, and **English** for English.

That is the whole setup. There is no `.env` file to create and **no API key is
needed**. The first start loads a few sample customers so the screen is not
empty; "Start fresh" at the bottom of the page clears them.

## The core flow

1. Tap the mic (or press Space).
2. Say what happened.
3. The entry is written and the reply is spoken back.

| You want to | Hindi / Hinglish | English |
| --- | --- | --- |
| Give credit | रमेश को 200 रुपये उधार | Ramesh took 200 rupees on credit |
| Record a payment | रमेश ने 100 रुपये दिए | Ramesh paid 100 rupees |
| Clear an account in one go | रमेश ने पूरा पैसा दे दिया | Ramesh paid in full |
| Ask a balance | रमेश का कितना बाकी है | How much does Ramesh owe? |
| Ask the total | कुल कितना उधार है | Who owes the most? |
| Fix a mistake | पिछली एंट्री हटाओ | Undo the last entry |

Things that make it work in a real shop:

- **It asks when something is missing.** Say "Kiran ko udhaar likho" and it asks
  "कितने रुपये?", opens the mic again, and "do sau" completes the entry.
- **One customer across languages and scripts.** "Ramesh" and "रमेश" are the
  same account, and an English reply spells a Hindi-script name in Latin
  letters so the English voice can read it.
- **No duplicate accounts from misheard names.** Speech recognition sometimes
  glues a stray word onto a name ("Ramesh made…"). A spoken name is matched
  against the accounts that already exist first, so that entry goes to Ramesh.
  If a name is one letter away from an existing one ("Remesh"), Munshi asks
  "did you mean Ramesh?" and takes yes or no instead of guessing. Say "naya
  khata Ramesh Kumar" to open a separate account on purpose.
- **Spoken numbers.** "ढाई सौ", "साढ़े तीन हज़ार", "fifteen hundred" and
  "two hundred and fifty", as well as plain digits.
- **Safe with money.** Every entry is read back. A payment from a name that is
  not in the book is refused and a close match is suggested. A sentence about
  something that did not happen ("Ramesh ne paise nahi diye") writes nothing.
  Money that is still to come ("Ramesh has to give me 100", "रमेश ने 100 रुपये
  देने हैं") is written as a debt, never as a payment. A question ("Has Ramesh
  paid in full?") is answered with the balance and never changes the book.
  "Undo" removes the last entry.
- **No microphone? Still usable.** Example sentences are one tap away and any
  sentence can be typed, so the flow can be checked on any device.

## How it works

```
 mic ──▶ speech recognition ──▶ text ──▶ parser ──▶ engine ──▶ ledger
                                                        │
 speaker ◀── speech synthesis ◀── reply in the same language
```

- **Speech in** has two interchangeable sources, chosen automatically:
  - *Browser speech (default, no key).* The Web Speech API built into Chrome
    and Edge (`hi-IN`, `en-IN`). Nothing is installed.
  - *Server speech (optional).* If `SARVAM_API_KEY` is set, the page records the
    sentence and the server sends it to [Sarvam](https://docs.sarvam.ai)
    speech-to-text. The mic then works in every browser, including Brave,
    Firefox and Safari. The names already in the ledger are passed along as key
    terms so they are heard correctly. If Sarvam fails, Munshi says why and
    falls back to browser speech, then to typing.
- **Fast replies.** Waiting is what makes a voice app feel broken, so with
  server speech three things keep the gap between the last word and the answer
  short:
  - The recording ends by itself about 0.7 s after the last word.
    `public/vad.js` decides when. It measures the room's noise and the
    speaker's own loudness instead of using a fixed threshold, so a fan or
    traffic does not keep the microphone open, and a click is not mistaken for
    a word.
  - At the first 0.3 s pause the sentence so far is already on its way to the
    speech service. If nothing more is said, that answer is used; if the
    speaker carries on, it is thrown away and nothing is written. The wait for
    the end of the sentence and the trip to the server overlap instead of
    adding up.
  - Pressing the mic button wakes up the microphone and the server before the
    sentence starts. On a computer the microphone stays ready for 20 seconds
    after a sentence, so a follow-up answer is caught from its first syllable;
    on a phone it is closed after every sentence.
- **Speech out** uses the voices built into the browser or phone.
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
src/numbers.js       spoken amounts
src/lexicon.js       the words the parser knows
src/parser.js        sentence -> { intent, name, amount }
src/translit.js      cross-script customer matching and name spelling
src/engine.js        conversation: slot filling, alternatives, replies
src/replies.js       what the app says back
src/speech.js        optional server-side speech recognition (Sarvam)
src/store.js         the ledger
src/serverless.js    entry point for hosts with no disk (the Vercel demo)
api/                 Vercel functions, one line each, pointing at src/serverless.js
vercel.json          Vercel settings
public/              the app (HTML, CSS, JS, no build step)
public/vad.js        decides when a spoken sentence has ended
test/                parser, engine, API, speech and end-of-speech tests
```

## Settings

All optional. See [`.env.example`](.env.example).

| Variable | Default | Meaning |
| --- | --- | --- |
| `SHOP_NAME` | `My Shop` | Name shown under the title |
| `DEFAULT_LANG` | `hi` | `hi` or `en` |
| `SEED_DEMO_DATA` | `true` | Load sample customers on the first start |
| `SARVAM_API_KEY` | not set | Turns on server-side speech. Without it the app uses browser speech and the page shows "Server speech: key not set" |

## Hosting the live demo (Vercel)

The live demo at https://munshi-ecru.vercel.app is this repo on Vercel. The
repo deploys as it is: `public/` is served as static files and the files in
`api/` become serverless functions. Server speech is switched on there:
`SARVAM_API_KEY` is set under the project's Environment Variables, so the mic
on the live demo works in any browser. `vercel.json` runs the functions in
Mumbai (`bom1`), close to the people speaking and to the speech service.

A serverless function has no disk that survives between requests, so on Vercel
the app switches to **browser storage**: each visitor's browser keeps its own
ledger and sends it along with every request, and the reply carries the updated
ledger back. Two people trying the demo therefore never see each other's
entries. The parser, the conversation engine and the replies are the same code
that `docker compose up` runs; only where the ledger is kept differs.

## Tests

```bash
node --test          # needs Node 20 or newer
# or, without Node installed:
docker run --rm -v "$PWD":/app -w /app node:22-alpine node --test
```

The tests cover the parser, the conversation engine (slot filling, undo,
unknown names, paying in full), persistence, the HTTP API, the speech path
against a local stand-in for the Sarvam API, and the end-of-speech detector
(quiet rooms, steady noise, pauses in mid-sentence, clicks, quiet voices).

## Known limits

- Without a Sarvam key, voice input needs a browser with a working Web Speech
  API: Chrome or Edge on desktop and Android. Firefox has none, and Brave has
  the API but no speech service behind it, so Munshi says so and offers typing.
- Both speech sources need internet. Browser speech sends audio to the browser
  vendor's service. Server speech sends each recording through Munshi's server
  to Sarvam. Munshi itself stores no audio.
- A spoken sentence is limited to 12 seconds.
- The end-of-speech detector is tuned on synthesised voices with added noise,
  not yet on recordings from real shops. A pause longer than 0.7 s in the
  middle of a sentence ends it; Munshi then asks for whatever is missing.
- Browsers only allow the microphone on `localhost` or over HTTPS.
- Spoken replies need a Hindi or English voice on the device. Where one is
  missing the reply is shown as text instead of being read by the wrong voice.
- Recognition quality for names and accents is whatever the speech source
  gives. The parser is tested on transcripts; it has not yet been measured
  against field recordings from real shops.
- Hindi and English are the supported languages. The parser also contains
  groundwork for Malayalam (word lists, case endings, tests), which is switched
  off in the app until a native speaker has reviewed it.
- One shop, one ledger, no login. This is a prototype of the core flow.

## What comes next

- Measure both speech sources on real counter recordings, and add a
  self-hosted option (Bhashini or AI4Bharat models).
- Payment reminders by voice: "Ramesh ko yaad dilao" sends a WhatsApp or SMS.
- More languages: Malayalam first, then Tamil, Telugu, Bengali and Marathi.
- Multi-shop accounts, backup and export.
