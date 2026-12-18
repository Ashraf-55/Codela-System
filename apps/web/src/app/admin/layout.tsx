import type { ReactNode } from 'react';
import '../platform.css';
import { AdminShell } from '@/components/admin/AdminShell';
export const metadata = { title: 'Admin', robots: { index: false } };
export default function AdminLayout({ children }: { children: ReactNode }) { return <AdminShell>{children}</AdminShell>; }
