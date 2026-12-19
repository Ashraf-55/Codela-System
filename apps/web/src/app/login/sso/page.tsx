import '../../platform.css'; // platform pages only: public sites do not load it (H-4 stage 3)
import Link from 'next/link';
import { SsoReturn } from '@/components/Forms';
import { getLocale } from '@/lib/locale';
export const metadata = { title: 'Company sign-in' };
/** The company's identity provider sends the browser back here (redirect URI <web>/login/sso). */
export default async function SsoLogin() {
  const locale = await getLocale();
  return <main id="main" className="auth"><div className="card stack"><Link href="/" className="logo">codela<i>.</i></Link><h2>{locale === 'ar' ? 'الدخول بحساب الشركة' : 'Company sign-in'}</h2><SsoReturn /></div></main>;
}
