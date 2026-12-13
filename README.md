# Munshi (मुंशी)

**You say it, Munshi writes it. A credit ledger for small shops, run by voice.**

A munshi is the clerk who sits beside the shopkeeper and writes the accounts as
they are called out. Most small shops cannot afford one. Kirana stores, tea
stalls and street vendors sell on credit every day and keep track of it in a
paper notebook, or in an app that needs typing while the shop is busy and their
hands are full. Munshi replaces the typing with one sentence, said the way a
shopkeeper already says it:

> "रमेश को 200 रुपये उधार" → *"Ramesh के खाते में 200 रुपये उधार लिख दिया। अब कुल बाकी 650 रुपये।"*

It understands Hindi, Hinglish, English and Malayalam, writes the entry, and reads the
new balance back aloud so the shopkeeper never has to look at the screen.

Built for the **Scaler × Wispr Flow "India Runs on Voice"** hackathon. Track: **small business**.

**Live demo: https://munshi-ecru.vercel.app** (tap the mic and speak).

## For judges: check it yourself

| Open | What you see |
|---|---|
| [munshi-ecru.vercel.app](https://munshi-ecru.vercel.app) | Speak: "Ramesh ko 200 udhaar". It is written before you finish; "nahi nahi 300" fixes it |
| [/proof](https://munshi-ecru.vercel.app/proof) | 270 hand-written sentences run live **in your browser** in about a second: wrong entries 0 |
| [/demo](https://munshi-ecru.vercel.app/demo) | Measured speed of every sentence, against Wispr Flow's 700 ms line |
| [/?setup=1](https://munshi-ecru.vercel.app/?setup=1) | The 30-second first-run setup: shop name, UPI QR scan, old balances by voice |

**What it does**

- **Written the moment you finish.** The engine runs in the browser, so there is no network wait. A sentence ending on "udhaar", "diye" or "jama" is written 0–3 ms after the last word, and the median across all test sentences is 2 ms (real Chrome, seeded harness in `test/e2e`). Late words still change it: "…nahi diya", "…nahi nahi 300".
- **Never a wrong entry.** When unsure it asks instead of guessing: a new name ("naya khata kholun?"), two amounts, a range ("do teen sau"), a promise ("kal dega"), an unusual amount, or speech the recogniser was not sure of ("₹150 जमा — सही है?").
- **Hindi, Hinglish, English and Malayalam.** Use Malayalam script for typed Malayalam.
- **Offline Hindi hearing** in the browser (Vosk, 44 MB, after a one-time download), and hands-free "Munshi, …" in that mode.
- **Crowded shop:** noise and echo filtering on the mics Munshi opens, and a learned owner voice level, so quieter voices around the counter are ignored or read back.
- **WhatsApp reminder with a UPI pay link:** "Ramesh ko yaad dilao". One scan of the shop's UPI QR sets it up.
- **Shop answers by voice:** "aaj ka hisaab", "kul kitna baaki hai", "sabse zyada kiska baaki hai".
- **Old balances by voice** ("Ramesh ka purana 500 baaki hai"), backup and restore, and a CSV for the accountant.
- **iPhone:** recorded speech through Sarvam today; streaming through a key-holding relay with `?speech=stream` (opt-in until tested on a real iPhone).
- **Wispr Flow:** text dictated into the typing box is written by itself, no Enter needed.

## Run it

```bash
docker compose up
```

Then open **http://localhost:3000** in Chrome or Edge. Pick **हिंदी** for
Hindi or Hinglish, **English** for English, or **മലയാളം** for Malayalam.

That is the whole setup. There is no `.env` file to create and **no API key is
needed**. The first start loads a few sample customers so the screen is not
empty; "Start fresh" at the bottom of the page clears them.

In **Your shop**, **Download backup** saves the full ledger, learned words,
shop name and UPI ID in a JSON file. Keep it private. **Restore** shows the
customer count and outstanding total before replacing the book and settings.
On a shared server this replaces the shop's shared ledger. **Download CSV**
exports all entries in rupees for the accountant, with dates in Indian time.

## The core flow

1. Tap the mic (or press Space).
2. Say what happened.
3. The entry is written and the reply is spoken back.

| You want to | Hindi / Hinglish | English | Malayalam |
| --- | --- | --- | --- |
| Give credit | रमेश को 200 रुपये उधार | Ramesh took 200 rupees on credit | രമേശിന് 200 രൂപ കടം |
| Add an old balance after confirmation | रमेश का पुराना 300 बकाया है | Opening balance Ramesh 300 | രമേശിന്റെ പഴയ ബാക്കി 300 രൂപ |
| Record a payment | रमेश ने 100 रुपये दिए | Ramesh paid 100 rupees | രമേശ് 100 രൂപ തന്നു |
| Clear an account in one go | रमेश ने पूरा पैसा दे दिया | Ramesh paid in full | രമേശ് മുഴുവൻ തീർത്തു |
| Ask a balance | रमेश का कितना बाकी है | How much does Ramesh owe? | രമേശിന്റെ ബാക്കി എത്ര |
| Ask the total | कुल कितना उधार है | Who owes the most? | മൊത്തം ബാക്കി |
| Prepare a WhatsApp reminder | रमेश को याद दिलाओ | Remind Ramesh | രമേശിനെ ഓർമ്മിപ്പിക്കൂ |
| Fix a mistake | पिछली एंट्री हटाओ | Undo the last entry | തെറ്റ് |

For Malayalam, Chrome uses `ml-IN` and waits for the final words. Sarvam
detects the language automatically. The “Munshi” wake word still uses the
Hindi Vosk model. Say it on its own, then speak Malayalam when the mic opens.

Say “രമേശിന്റെ കടത്തിൽ നിന്ന് 50 കുറയ്ക്കൂ” to record ₹50 as a payment or
“രമേശിന്റെ ബാക്കി 300 ആക്കൂ” to set the balance to ₹300. Munshi reads back
the change before writing it. Say “അതെ” to confirm or “വേണ്ട” to cancel.

Things that make it work in a real shop:

- **You review the reminder before sending.** It shows the latest three
  entries, the full amount due and a pay link if you've saved a UPI ID.
  Tap **Send on WhatsApp** to choose the recipient.
- **It asks when something is missing.** Say "Kiran ko udhaar likho" and it asks
  "कितने रुपये?", opens the mic again, and "do sau" completes the entry.
- **One customer across languages and scripts.** "Ramesh", "रमेश" and "രമേശ്"
  share an account. English and Malayalam replies spell Devanagari names in
  Latin letters.
- **No duplicate accounts from misheard names.** Speech recognition sometimes
  glues a stray word onto a name ("Ramesh made…"). A spoken name is matched
  against the accounts that already exist first, so that entry goes to Ramesh.
  If a name is one letter away from an existing one ("Remesh"), Munshi asks
  "did you mean Ramesh?" and takes yes or no instead of guessing. Say "naya
  khata Ramesh Kumar" to open a separate account on purpose.
- **Spoken numbers.** "ढाई सौ", "साढ़े तीन हज़ार", "fifteen hundred" and
  "two hundred and fifty", "ഇരുനൂറ്റി അമ്പത്", and plain digits.
- **Safe with money.** Every entry is read back. A payment from a name that is
  not in the book is refused and a close match is suggested. A sentence about
  something that did not happen ("Ramesh ne paise nahi diye") writes nothing.
  Money that is still to come ("Ramesh has to give me 100", "रमेश ने 100 रुपये
  देने हैं") is written as a debt, never as a payment. A question ("Has Ramesh
  paid in full?") is answered with the balance and never changes the book. A
  question that names nobody ("How much does...", cut short) is asked back:
  "Whose account do you want to see?". "Undo" removes the last entry.
- **No microphone? Still usable.** Example sentences are one tap away and any
  sentence can be typed, so the flow can be checked on any device.

## How it works

```
 mic ──▶ speech recognition ──▶ text ──▶ parser ──▶ engine ──▶ ledger
                                                        │
 speaker ◀── speech synthesis ◀── reply in the same language
```

- **Speech in** uses the browser or the server by default.
  - *Browser speech (default, no key).* The Web Speech API built into Chrome
    and Edge (`hi-IN`, `en-IN`). Nothing is installed.
  - *Server speech (optional).* If `SARVAM_API_KEY` is set, the page records the
    sentence and the server sends it to [Sarvam](https://docs.sarvam.ai)
    speech-to-text. The mic then works in every browser, including Brave,
    Firefox and Safari. The names already in the ledger are passed along as key
    terms so they are heard correctly. If Sarvam fails, Munshi says why and
    falls back to browser speech, then to typing.
  - *Streaming speech (experimental).* Open `/?speech=stream` to try it.
    The page opens one spare socket through the Cloudflare relay and sends
    customer names as recognition hints when it connects. Microphone audio
    starts on tap. Munshi asks Sarvam for a final at the first clear pause
    and waits for the local detector to confirm the end. If speech resumes
    or the final is missing 1.5 seconds after confirmation, the entire WAV
    goes to `/api/voice`. That fallback needs the server's `SARVAM_API_KEY`.
    Streaming stays opt-in pending a real iPhone test.
- **Fast replies, but never half a sentence.** Waiting is what makes a voice
  app feel broken, and answering a sentence that was cut short is worse. With
  server speech:
  - The recording ends by itself about 0.8 s after the last word.
    `public/vad.js` decides when. It measures the room's noise and the
    speaker's own loudness instead of using a fixed threshold, so a fan or
    traffic does not keep the microphone open.
  - Closing the microphone too early is treated as the worse mistake. The tap
    on the mic button, a click or a knock never starts or ends a sentence, and
    after a very short sound (a "yes", but also a breath or an "um") the app
    waits 1.3 s in case the real sentence is still to come.
  - At the first clear pause the sentence so far is already on its way to the
    speech service. If there is no sound at all after that, the answer is
    used; if the speaker carries on, it is thrown away and nothing is written.
    The wait for the end of the sentence and the trip to the server overlap
    instead of adding up.
  - A recording is only sent if speech was heard in it. Given an empty
    recording and the customers' names to listen for, the speech service makes
    up an answer: one of the names. So an answer that is nothing but a
    customer's name is heard a second time without the name list, and counts
    only if the same customer is heard both times.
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
| `DEFAULT_LANG` | `hi` | `hi`, `en` or `ml` |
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
(quiet rooms, steady noise, pauses in mid-sentence, taps, breaths, quiet
voices).

### Streaming in Chrome

With a running Chrome DevTools endpoint at `http://127.0.0.1:9333` (or
`MUNSHI_CDP`), use a recent Node with built-in WebSocket support. The harness
opens and closes its own target and serves the stateless app on a temporary
loopback port. It reads the 20 WAVs in `test/e2e/.audio/`. On macOS,
`node test/e2e/audio.mjs` generates missing fixtures with Lekha and Rishi.

```sh
npm run e2e:stream
MUNSHI_STREAM_TYPE=balanced npm run e2e:stream
node test/e2e/stream-fallback.mjs
```

The first two runs send synthetic audio to the live relay. Each row compares
the stored ledger with the expected change. A warm socket received
`session.begin` before the tap. Write latency starts at the last nonzero
sample and excludes questions and other turns without a write. Wrong entries
fail the run. Misses are listed separately. The fallback test uses local
stand-ins for both speech services and checks that a late final cannot turn a
negation into a credit.

## Known limits

- Without a Sarvam key, the default voice path needs a working Web Speech
  API: Chrome or Edge on desktop and Android. Firefox has none, and Brave has
  the API but no speech service behind it, so Munshi says so and offers typing.
- Browser speech sends audio to the browser vendor's service. Server speech
  sends recordings through Munshi's server to Sarvam. Streaming sends audio
  through the Cloudflare relay to Sarvam. These paths need internet access.
  Munshi itself stores no audio.
- A spoken sentence is limited to 12 seconds.
- The end-of-speech detector is tuned on synthesised voices with added noise,
  taps and breaths, not yet on recordings from real shops. A pause longer than
  0.8 s in the middle of a sentence ends it; Munshi then asks for whatever is
  missing. Tapping the mic again always ends the sentence at once.
- Browsers only allow the microphone on `localhost` or over HTTPS.
- Spoken replies need a voice for the selected language on the device. If it is
  missing the reply is shown as text instead of being read by the wrong voice.
- Recognition quality for names and accents is whatever the speech source
  gives. The parser is tested on transcripts; it has not yet been measured
  against field recordings from real shops.
- Malayalam is enabled. A native speaker has not yet reviewed the phrases
  or replies. Munshi asks for clarification when a command is unclear.
- One shop, one ledger, no login. This is a prototype of the core flow.

## What comes next

- Measure both speech sources on real counter recordings, and add a
  self-hosted option (Bhashini or AI4Bharat models).
- Add Tamil, Telugu, Bengali and Marathi.
- Multi-shop accounts.
