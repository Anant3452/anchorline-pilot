'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const VIEWS = [['/', 'Karthik: full picture'], ['/family', 'Client family'], ['/owner', 'Mr Anand: summary']];
export function Nav() {
  const path = usePathname();
  return <nav aria-label="Views">{VIEWS.map(([href, name]) => <Link key={href} href={href} aria-current={path === href ? 'page' : undefined}>{name}</Link>)}</nav>;
}
