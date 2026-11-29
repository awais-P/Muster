import { useNavigate } from 'react-router';
import { AuthButton, AuthLayout } from '../components/AuthLayout';

export default function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <AuthLayout title="404" subtitle="The page you are looking for does not exist or you do not have access to it.">
      <AuthButton onClick={() => navigate('/')}>Back to Muster</AuthButton>
    </AuthLayout>
  );
}
