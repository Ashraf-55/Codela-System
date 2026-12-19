import { asLocale } from '@codela/shared/src/locales';
import { cookies } from 'next/headers';
import type { Locale } from './i18n';
export const getLocale = async (): Promise<Locale> => asLocale((await cookies()).get('locale')?.value);
