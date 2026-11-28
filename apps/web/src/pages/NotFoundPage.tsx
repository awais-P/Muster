import { Link } from 'react-router';
import { AuthLayout } from '../components/brand';
import { Button } from '../components/ui';

export default function NotFoundPage() {
  return (
    <AuthLayout title="Page not found" subtitle="The page you are looking for does not exist or you do not have access to it.">
      <Link to="/" className="block"><Button size="lg" className="w-full">Back to Muster</Button></Link>
    </AuthLayout>
  );
}
