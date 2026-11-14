import { InternalLoginForm } from './login-form';

export async function generateMetadata() {
  return { title: 'Internal Login | Toplegen' };
}

export default function InternalLoginPage() {
  return <InternalLoginForm />;
}
