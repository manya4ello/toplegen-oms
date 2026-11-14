import { redirect } from 'next/navigation';

export default function MyTasksPage() {
  redirect('/app/my-work?scope=mine');
}
