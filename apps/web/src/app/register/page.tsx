import { redirect } from 'next/navigation';
import { getSessionToken } from '@/lib/session';
import { RegisterContent } from './register-content';
import { isSingleCompanyWebDeployment } from '@/lib/deployment-profile';

export default async function RegisterPage() {
  if (isSingleCompanyWebDeployment()) {
    redirect('/login');
  }
  const token = await getSessionToken();

  if (token) {
    redirect('/app');
  }

  return <RegisterContent />;
}
