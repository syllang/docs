import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const dynamic = 'force-static';

// Ship both OFL notices with the site. The font files only link to the license.
export async function GET() {
  const [latin, chinese] = await Promise.all([
    readFile(join(process.cwd(), 'node_modules/@fontsource/atkinson-hyperlegible/LICENSE'), 'utf8'),
    readFile(join(process.cwd(), 'node_modules/@fontsource-variable/noto-sans-sc/LICENSE'), 'utf8'),
  ]);
  const notices = [
    'Atkinson Hyperlegible',
    latin,
    'Noto Sans SC',
    "(c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.",
    chinese,
  ];
  return new Response(notices.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
