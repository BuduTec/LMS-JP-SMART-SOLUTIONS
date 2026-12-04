'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  BookOpen,
  Award,
  CheckCircle2,
  Settings,
  LogOut,
  GraduationCap,
  Bell,
  Menu,
  X,
  Megaphone,
  MessagesSquare,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';

interface StudentSidebarProps {
  certificatesEnabled?: boolean;
  communitiesEnabled?: boolean;
  announcementsEnabled?: boolean;
  showAdminLink?: boolean;
}

export function StudentSidebar({ certificatesEnabled = false, communitiesEnabled = false, announcementsEnabled = true, showAdminLink = false }: StudentSidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const supabase = createClient();
  const [open, setOpen] = useState(false);

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    toast.success('Signed out successfully');
    router.push('/login');
    router.refresh();
  };

  const closeDrawer = () => setOpen(false);

  const navItems = [
    { name: 'Dashboard', href: '/student/dashboard', icon: LayoutDashboard },
    { name: 'My Courses', href: '/student/courses', icon: BookOpen },
    { name: 'Assessments', href: '/student/assessments', icon: CheckCircle2 },
    ...(announcementsEnabled
      ? [{ name: 'Announcements', href: '/student/announcements', icon: Megaphone }]
      : []),
    ...(communitiesEnabled
      ? [{ name: 'Communities', href: '/student/communities', icon: MessagesSquare }]
      : []),
    ...(certificatesEnabled
      ? [{ name: 'Certificates', href: '/student/certificates', icon: Award }]
      : []),
    { name: 'Notifications', href: '/student/notifications', icon: Bell },
    { name: 'Account Settings', href: '/student/account', icon: Settings },
  ];

  return (
    <>
      {/* Mobile menu button — fixed over the layout header, below lg only */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        className="fixed left-4 top-3 z-40 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E1EBF5] bg-white text-jpdark shadow-sm lg:hidden"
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
      <aside className={`fixed inset-y-0 left-0 z-50 flex min-h-screen w-64 flex-col border-r border-[#E1EBF5] bg-white transition-transform duration-300 ease-in-out lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* Brand Header */}
        <div className="flex items-center justify-between border-b border-[#E1EBF5] p-6">
          <Link href="/" className="flex items-center gap-3" onClick={closeDrawer}>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-hero-gradient shadow-md">
              <GraduationCap className="h-5 w-5 text-jpcyan" />
            </div>
            <div>
              <div className="text-sm font-extrabold leading-none text-jpdark">
                JP SMART
              </div>
              <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wider text-jpblue">
                Student Portal
              </div>
            </div>
          </Link>
          <button
            type="button"
            onClick={closeDrawer}
            aria-label="Close menu"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-jpmuted hover:bg-jplight lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Nav List */}
        <nav className="flex-1 space-y-1 overflow-y-auto p-4">
          {navItems.map((item) => {
            const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
            const Icon = item.icon;
            return (
              <Link
                key={item.name}
                href={item.href}
                onClick={closeDrawer}
                className={`flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold transition-all ${
                  isActive
                    ? 'bg-jpblue text-white shadow-sm'
                    : 'text-jpdark/80 hover:bg-jplight hover:text-jpblue'
                }`}
              >
                <Icon className={`h-4 w-4 ${isActive ? 'text-white' : 'text-jpmuted'}`} />
                <span>{item.name}</span>
              </Link>
            );
          })}
        </nav>

        {/* Footer / Sign Out */}
        <div className="space-y-1 border-t border-[#E1EBF5] p-4">
          {showAdminLink && (
            <Link
              href="/admin/dashboard"
              onClick={closeDrawer}
              className="flex w-full items-center gap-3 rounded-xl bg-jpblue-50 px-3.5 py-2.5 text-xs font-bold text-jpblue transition-colors hover:bg-jpblue hover:text-white"
            >
              <Settings className="h-4 w-4" />
              <span>Switch to Admin Console</span>
            </Link>
          )}
          <button
            onClick={handleSignOut}
            className="flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-red-600 transition-colors hover:bg-red-50"
          >
            <LogOut className="h-4 w-4 text-red-500" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>
    </>
  );
}
