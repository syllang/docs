import 'fumadocs-ui/style.css';
// Let unicode-range select the local subsets. License notices are at /api/font-licenses.
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import '../global.css';
import { SylRootProvider } from '@/components/root-provider';

export default async function Layout({ params, children }: LayoutProps<'/[lang]'>) {
  const { lang } = await params;

  return (
    <html lang={lang} suppressHydrationWarning>
      <body className="min-h-screen font-sans">
        <SylRootProvider lang={lang}>{children}</SylRootProvider>
      </body>
    </html>
  );
}
