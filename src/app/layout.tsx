import type { Metadata } from 'next';
import { Libre_Franklin } from 'next/font/google';
import { Nav } from './nav';
import './globals.css';

const font = Libre_Franklin({ subsets: ['latin'], variable: '--font' });
export const metadata: Metadata = { title: 'Anchorline news pilot', description: 'A news-driven paper-trading pilot' };

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={font.variable}>
      <body>
        <div className="top"><div><b>Anchorline Capital</b><Nav /></div></div>
        <main>{children}</main>
        <footer>Paper trading at real market prices. No real money is involved, and nothing here is investment advice. All times are Indian time.</footer>
      </body>
    </html>
  );
}
