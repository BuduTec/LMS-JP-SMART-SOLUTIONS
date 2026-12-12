'use client';

import React, { useActionState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { signIn, signInWithGoogle } from '@/actions/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { AlertCircle, Lock, Mail, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';

function GoogleIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.09 3.56-5.16 3.56-8.81z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.87-3c-1.07.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.29v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.28A7.2 7.2 0 0 1 4.89 12c0-.79.14-1.56.38-2.28v-3.1H1.29a12 12 0 0 0 0 10.76l3.98-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44A11.97 11.97 0 0 0 12 0 12 12 0 0 0 1.29 6.62l3.98 3.1C6.22 6.87 8.87 4.76 12 4.76z"
      />
    </svg>
  );
}

function GoogleSignInButton({ redirect }: { redirect: string }) {
  const [state, formAction, isPending] = useActionState(signInWithGoogle, null);

  return (
    <form action={formAction} className="mt-5">
      <input type="hidden" name="redirect" value={redirect} />
      {state?.error && (
        <div className="mb-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{state.error}</span>
        </div>
      )}
      <Button
        type="submit"
        disabled={isPending}
        variant="outline"
        className="w-full py-3 text-sm font-bold flex items-center justify-center gap-2 bg-white border-[#D5E1ED] text-jpdark hover:bg-slate-50"
      >
        <GoogleIcon />
        <span>{isPending ? 'Connecting to Google...' : 'Continue with Google'}</span>
      </Button>
    </form>
  );
}

function sanitizeRedirectPath(value: string | null): string {
  const fallback = '/student/dashboard';
  if (!value || value !== value.trim()) return fallback;
  if (/[\u0000-\u001f\u007f\\\s]/.test(value)) return fallback;
  if (!value.startsWith('/') || value.startsWith('//')) return fallback;
  if (/^\/%(2f|5c)/i.test(value)) return fallback;
  return value;
}

function LoginForm() {
  const searchParams = useSearchParams();
  const redirectUrl = sanitizeRedirectPath(searchParams.get('redirect'));
  const errorParam = searchParams.get('error');
  const disabledParam = searchParams.get('disabled');

  const [state, formAction, isPending] = useActionState(signIn, null);

  useEffect(() => {
    if (errorParam) {
      toast.error('Authentication session expired or invalid. Please sign in.');
    }
  }, [errorParam]);

  return (
    <Card className="border border-[#D5E1ED] shadow-jphover bg-white">
      <CardHeader className="text-center pb-4">
        <CardTitle className="text-2xl font-extrabold text-jpdark">Welcome Back</CardTitle>
        <CardDescription className="text-xs sm:text-sm">
          Sign in to your JP Smart Solutions Academy account
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          <input type="hidden" name="redirect" value={redirectUrl} />

          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}

          {disabledParam === '1' && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Your account has been disabled. Please contact support.</span>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="email">Email Address</Label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-jpmuted" />
              <Input
                id="email"
                name="email"
                type="email"
                required
                placeholder="name@example.com"
                className="pl-10"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">Password</Label>
              <Link
                href="/forgot-password"
                className="text-xs text-jpblue font-semibold hover:underline"
              >
                Forgot password?
              </Link>
            </div>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-jpmuted" />
              <Input
                id="password"
                name="password"
                type="password"
                required
                placeholder="••••••••"
                className="pl-10"
              />
            </div>
          </div>

          <div className="flex items-center space-x-2 pt-1">
            <input
              type="checkbox"
              id="remember"
              name="remember"
              className="h-4 w-4 rounded border-[#D5E1ED] text-jpblue focus:ring-jpblue"
            />
            <label htmlFor="remember" className="text-xs text-jpmuted font-medium cursor-pointer">
              Remember me on this browser
            </label>
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="w-full mt-2 btn-primary py-3 text-sm font-bold flex items-center justify-center gap-2"
          >
            <span>{isPending ? 'Authenticating...' : 'Sign In to Portal'}</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </form>

        <div className="mt-5 flex items-center gap-3">
          <span className="h-px flex-1 bg-[#EAF0F6]" />
          <span className="text-[11px] font-bold uppercase tracking-wider text-jpmuted">
            or continue with
          </span>
          <span className="h-px flex-1 bg-[#EAF0F6]" />
        </div>

        <GoogleSignInButton redirect={redirectUrl} />

        <div className="mt-6 pt-5 border-t border-[#EAF0F6] space-y-3">
          <div className="text-[11px] font-bold uppercase tracking-wider text-jpmuted text-center">
            Direct Role Portal Access
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Link
              href="/admin/dashboard"
              className="py-2.5 px-2 rounded-xl bg-jpdark text-white hover:bg-slate-800 text-xs font-bold text-center transition-colors"
            >
              Admin Console
            </Link>
            <Link
              href="/instructor/dashboard"
              className="py-2.5 px-2 rounded-xl bg-jpblue-50 text-jpblue hover:bg-jpblue hover:text-white text-xs font-bold text-center border border-jpblue-100 transition-colors"
            >
              Instructor Hub
            </Link>
            <Link
              href="/student/dashboard"
              className="py-2.5 px-2 rounded-xl bg-jplight text-jpdark hover:bg-slate-200 text-xs font-bold text-center border border-[#D5E1ED] transition-colors"
            >
              Student Portal
            </Link>
          </div>
        </div>
      </CardContent>
      <CardFooter className="pt-0 text-center justify-center border-t border-[#EAF0F6] pt-4">
        <p className="text-xs text-jpmuted">
          Don&apos;t have an account yet?{' '}
          <Link href="/register" className="font-bold text-jpblue hover:underline">
            Create account
          </Link>
        </p>
      </CardFooter>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <Card className="border border-[#D5E1ED] p-12 text-center bg-white">
          <div className="h-8 w-8 border-4 border-jpblue border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs text-jpmuted mt-3">Loading authentication portal...</p>
        </Card>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
