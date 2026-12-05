import { Link } from 'react-router';
import { Button } from '../../components/ui';

/** In-app "not found" (keeps the app shell; the marketing 404 page is for signed-out visitors). */
export default function NotFoundInline({ what, back }: { what: string; back: string }) {
  return (
    <div className="py-24 grid place-items-center text-center px-6">
      <div>
        <p className="text-lg font-semibold">{what} not found</p>
        <p className="text-muted text-[13px] mt-1">It does not exist or you do not have access to it.</p>
        <Link to={back} className="inline-block mt-4"><Button variant="secondary">Go back</Button></Link>
      </div>
    </div>
  );
}
