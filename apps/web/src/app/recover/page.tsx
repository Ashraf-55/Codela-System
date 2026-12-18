import '../platform.css'; // platform pages only: public sites do not load it (H-4 stage 3)
import { RecoverPanel } from '@/components/RecoverPanel';
export const metadata = { title: 'Account recovery' };
export default function Recover() { return <main id="main" className="auth"><RecoverPanel /></main>; }
