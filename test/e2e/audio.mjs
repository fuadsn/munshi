// Run 'node test/e2e/audio.mjs' on macOS to pre-generate the fixtures if
// the test runner does not have access to the system speech service.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const cases = [
  ['रमेश को दो सौ रुपये उधार', 'credit', 'Ramesh', 200],
  ['सुनीता ने सौ रुपये दिए', 'payment', 'Sunita', 100],
  ['सुरेश को पाँच सौ उधार दिया', 'credit', 'Suresh', 500],
  ['इमरान ने पचास रुपये जमा किए', 'payment', 'Imran', 50],
  ['रमेश का कितना बाकी है'],
  ['सुनीता को ढाई सौ रुपये उधार', 'credit', 'Sunita', 250],
  ['रमेश ने डेढ़ सौ रुपये दिए', 'payment', 'Ramesh', 150],
  ['सुरेश ने दो सौ रुपये वापस किए', 'payment', 'Suresh', 200],
  ['इमरान को तीन सौ रुपये उधार', 'credit', 'Imran', 300],
  ['कुल कितना उधार बाकी है'],
  ['रमेश कल पाँच सौ रुपये देगा'],
  ['सुरेश को दो किलो चीनी नब्बे रुपये उधार', 'credit', 'Suresh', 90],
  ['नया खाता मोहन को सौ रुपये उधार', 'credit', 'Mohan', 100],
  ['रमेश को चार सौ रुपये उधार नहीं दिया'],
  ['सुनीता का हिसाब कितना है'],
  ['सुरेश के खाते में ढाई सौ लिख लो', 'credit', 'Suresh', 250],
  ['रमेश ने पचास रुपये जमा किए', 'payment', 'Ramesh', 50],
  ['Ramesh ko two hundred rupees udhaar', 'credit', 'Ramesh', 200],
  ['Suresh ne hundred rupees diye', 'payment', 'Suresh', 100],
  ['Imran ka kitna baaki hai'],
].map(([text, type, name, amount]) => ({
  text, voice: /^[A-Z]/.test(text) ? 'Rishi' : 'Lekha',
  expected: type ? [{ type, name, amount }] : [],
}));

export function audio({ text, voice }) {
  const dir = fileURLToPath(new URL('.audio/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const base = dir + voice + '-' + createHash('sha256').update(text).digest('hex').slice(0, 12);
  const wav = base + '.wav';
  if (!existsSync(wav)) {
    const source = base + '.aiff';
    execFileSync('say', ['-v', voice, '-o', source, text]);
    try {
      execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', source, wav]);
    } finally {
      unlinkSync(source);
    }
  }
  const data = readFileSync(wav);
  // macOS say can succeed with just a file header in a sandbox.
  if (data.length < 8000) {
    unlinkSync(wav);
    throw new Error(`Empty recording from say -v ${voice}. Run node test/e2e/audio.mjs on macOS with speech access.`);
  }
  return data.toString('base64');
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) {
  for (const item of cases) console.log(item.voice, item.text, audio(item).length, 'base64 chars');
}
