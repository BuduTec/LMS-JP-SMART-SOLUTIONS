'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  FolderTree,
  CreditCard,
  UserCheck,
  CheckCircle2,
  Sliders,
  History,
  LogOut,
  ShieldAlert,
  Percent,
  Menu,
  X,
  Megaphone,
  MessagesSquare,
  Bell,
  UserCog,
  Award,
  BarChart3,
  Inbox,
  Layers,
  Mail,
  ClipboardCheck,
  Newspaper,
} from 'lucide-react';
import { signOut } from '@/actions/auth';
import { BrandLogo } from '@/components/BrandLogo';
import toast from 'react-hot-toast';

export function AdminSidebar({ role }: { role?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);


  const closeDrawer = () => setOpen(false);
  const isSuperAdmin = role === 'super_admin';

  const navSections = [
    {
      title: 'Overview',
      items: [
        { name: 'Dashboard', href: '/admin/dashboard', icon: LayoutDashboard },
      ],
    },
    {
      title: 'Academy Management',
      items: [
        { name: 'Students', href: '/admin/students', icon: Users },
        { name: 'Staff & Roles', href: '/admin/staff', icon: UserCog },
        { name: 'Courses', href: '/admin/courses', icon: BookOpen },
        { name: 'Categories', href: '/admin/categories', icon: FolderTree },
        { name: 'Enrolments', href: '/admin/enrolments', icon: UserCheck },
        { name: 'Payments', href: '/admin/payments', icon: CreditCard },
        { name: 'Discounts', href: '/admin/discounts', icon: Percent },
        { name: 'Contact Inbox', href: '/admin/contact-messages', icon: Inbox },
        { name: 'Bulk Actions', href: '/admin/bulk-actions', icon: Layers },
      ],
    },
    {
      title: 'Academics & Quality',
      items: [
        { name: 'Progress & Results', href: '/admin/progress', icon: BarChart3 },
        { name: 'Assessments', href: '/admin/assessments', icon: CheckCircle2 },
        { name: 'Certificates', href: '/admin/certificates', icon: Award },
        { name: 'Announcements', href: '/admin/announcements', icon: Megaphone },
        { name: 'Communities', href: '/admin/communities', icon: MessagesSquare },
        { name: 'Notifications', href: '/admin/notifications', icon: Bell },
        { name: 'Assignments & Grading', href: '/admin/assignments', icon: ClipboardCheck },
        { name: 'Email Broadcast', href: '/admin/broadcasts', icon: Mail },
        { name: 'Blog', href: '/admin/blog', icon: Newspaper },
      ],
    },
    {
      title: 'System & Security',
      items: [
        ...(isSuperAdmin
          ? [
              { name: 'Feature Settings', href: '/admin/settings/features', icon: Sliders },
              { name: 'Platform Settings', href: '/admin/settings', icon: ShieldAlert },
            ]
          : []),
        { name: 'Audit Logs', href: '/admin/audit-logs', icon: History },
      ],
    },
  ];

  return (
    <>
      {/* Mobile menu button — fixed over the layout header, below lg only */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        className="fixed left-4 top-3 z-40 inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-jpdark shadow-sm lg:hidden"
      >
        <Menu className="h-5 w-5" />
      </button>

      {/* Backdrop — tap to close the drawer, below lg only */}
      {open && (
        <div
          aria-hidden="true"
          onClick={closeDrawer}
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
        />
      )}

      {/* Sidebar: off-canvas drawer below lg, static column at lg and up */}
      <aside className={`fixed inset-y-0 left-0 z-50 flex min-h-screen w-64 flex-col border-r border-slate-800 bg-jpdark text-white transition-transform duration-300 ease-in-out lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* Brand Header */}
        <div className="flex items-center justify-between border-b border-slate-800 p-6">
          <Link href="/" className="flex flex-col items-start gap-1.5" onClick={closeDrawer}>
            <BrandLogo className="h-9" onDark />
            <div className="text-[10px] font-bold uppercase tracking-wider text-jpcyan">
              Admin Console
            </div>
          </Link>
          <button
            type="button"
            onClick={closeDrawer}
            aria-label="Close menu"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Nav List */}
        <nav className="flex-1 space-y-6 overflow-y-auto p-4">
          {navSections.map((section) => (
            <div key={section.title} className="space-y-1">
              <div className="px-3 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {section.title}
              </div>
              {section.items.map((item) => {
                const isActive = pathname === item.href || (item.href !== '/admin/dashboard' && pathname.startsWith(item.href));
                const Icon = item.icon;
                return (
                  <Link
                    key={item.name}
                    href={item.href}
                    onClick={closeDrawer}
                    className={`flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold transition-all ${
                      isActive
                        ? 'bg-jpblue text-white shadow-md'
                        : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                    <span>{item.name}</span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Sign Out */}
        <div className="border-t border-slate-800 p-4">
          <form action={signOut}><button
            type="submit"
            className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-rose-400 transition-colors hover:bg-slate-800/80"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button></form>
        </div>
      </aside>
    </>
  );
}
