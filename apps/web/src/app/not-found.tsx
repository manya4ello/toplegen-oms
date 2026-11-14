import { Error404 } from '@/components/error-page';

export const metadata = { title: 'Page not found · Toplegen' };

export default function RootNotFound() {
  return <Error404 homeHref="/" />;
}
