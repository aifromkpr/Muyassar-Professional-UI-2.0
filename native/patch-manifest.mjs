// Adds the Android permissions the app actually uses. Idempotent: safe to re-run.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const manifest = path.join(here, 'android/app/src/main/AndroidManifest.xml');

const PERMISSIONS = [
  ['android.permission.INTERNET', 'talk to Supabase'],
  ['android.permission.ACCESS_FINE_LOCATION', 'rider position + customer pin'],
  ['android.permission.ACCESS_COARSE_LOCATION', 'rider position fallback'],
  ['android.permission.ACCESS_NETWORK_STATE', 'show the offline banner'],
  ['android.permission.VIBRATE', 'new-job alert'],
];

let xml = await readFile(manifest, 'utf8');
let added = 0;
for (const [name, why] of PERMISSIONS) {
  if (xml.includes(`android:name="${name}"`)) continue;
  const line = `    <uses-permission android:name="${name}" /> <!-- ${why} -->\n`;
  xml = xml.replace(/(<manifest[^>]*>\s*\n)/, `$1${line}`);
  added++;
}
await writeFile(manifest, xml);
console.log(`AndroidManifest: ${added} permission(s) added, ${PERMISSIONS.length - added} already present`);
