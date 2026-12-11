import type { Metadata } from 'next';

export const metadata: Metadata = {
  alternates: { canonical: '/index' },
};

export default function IndexLayout({ children }: { children: React.ReactNode }) {
  return children;
}
