'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  BookOpen,
  Users,
  CheckCircle2,
  ClipboardCheck,
  Settings,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { signOut } from '@/actions/auth';
import { BrandLogo } from '@/components/BrandLogo';
import toast from 'react-hot-toast';

export function InstructorSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);


  const navItems = [
    { name: 'Dashboard', href: '/instructor/dashboard', icon: LayoutDashboard },
    { name: 'My Courses', href: '/instructor/courses', icon: BookOpen },
    { name: 'My Students', href: '/instructor/students', icon: Users },
    { name: 'Assessments', href: '/instructor/assessments', icon: CheckCircle2 },
    { name: 'Assignments & Grading', href: '/instructor/assignments', icon: ClipboardCheck },
    { name: 'Account', href: '/instructor/account', icon: Settings },
  ];

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Open menu"
        className="fixed left-4 top-3 z-40 inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-jpdark shadow-sm lg:hidden">
        <Menu className="h-5 w-5" />
      </button>
      {open && <div aria-hidden="true" onClick={() => setOpen(false)} className="fixed inset-0 z-40 bg-black/50 lg:hidden" />}
    <aside className={`fixed inset-y-0 left-0 z-50 flex min-h-screen w-64 max-w-[85vw] flex-col border-r border-[#E1EBF5] bg-white transition-transform duration-300 lg:static lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
      {/* Brand Header */}
      <div className="flex items-start justify-between p-6 border-b border-[#E1EBF5]">
        <Link href="/" className="flex flex-col items-start gap-1.5">
          <BrandLogo className="h-9" />
          <div className="text-[10px] font-bold text-jpblue uppercase tracking-wider">
            Instructor Hub
          </div>
        </Link>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 lg:hidden">
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Nav List */}
      <nav className="flex-1 p-4 space-y-1">
        {navItems.map((item) => {
          const isActive = pathname === item.href || pathname.startsWith(item.href + '/');
          const Icon = item.icon;
          return (
            <Link
              key={item.name}
              href={item.href}
              onClick={() => setOpen(false)}
              className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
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
      <div className="p-4 border-t border-[#E1EBF5]">
        <form action={signOut}><button
          type="submit"
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors"
        >
          <LogOut className="h-4 w-4 text-red-500" />
          <span>Sign Out</span>
        </button></form>
      </div>
    </aside>
    </>
  );
}
