import '../../platform.css'; // platform pages only: public sites do not load it (H-4 stage 3)
import Link from 'next/link';
import { SsoReturn, SsoStart } from '@/components/Forms';
import { getLocale } from '@/lib/locale';
export const metadata = { title: 'Company sign-in' };
/** Company sign-in: opened from the link under the login form (asks for the business address), and the page the company's
 *  identity provider sends the browser back to (redirect URI <web>/login/sso, with state and code or error). */
export default async function SsoLogin({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const locale = await getLocale(); const q = await searchParams; const back = q.state !== undefined || q.code !== undefined || q.error !== undefined;
  return <main id="main" className="auth"><div className="card stack"><Link href="/" className="logo">codela<i>.</i></Link><h2>{locale === 'ar' ? 'الدخول بحساب الشركة' : 'Company sign-in'}</h2>
    {back ? <SsoReturn /> : <><SsoStart /><p className="muted small"><Link href="/login">{locale === 'ar' ? 'الدخول بالبريد وكلمة المرور' : 'Log in with e-mail and password'}</Link></p></>}</div></main>;
}
