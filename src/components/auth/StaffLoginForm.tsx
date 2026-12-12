'use client';

import React, { useActionState } from 'react';
import Link from 'next/link';
import { staffSignIn } from '@/actions/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/components/ui/card';
import { AlertCircle, Lock, Mail, ArrowRight } from 'lucide-react';
import { TurnstileWidget } from '@/components/auth/TurnstileWidget';

export function StaffLoginForm({
  redirectTarget,
  disabledParam,
}: {
  redirectTarget?: string;
  disabledParam?: boolean;
}) {
  const [state, formAction, isPending] = useActionState(staffSignIn, null);

  return (
    <Card className="border border-[#D5E1ED] shadow-jphover bg-white">
      <CardHeader className="text-center pb-4">
        <CardTitle className="text-2xl font-extrabold text-jpdark">
          Staff Sign In
        </CardTitle>
        <CardDescription className="text-xs sm:text-sm">
          Authorized instructors and administrators only
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          {redirectTarget ? (
            <input type="hidden" name="redirect" value={redirectTarget} />
          ) : null}

          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}

          {disabledParam && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Your account has been disabled. Please contact support.</span>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="staff-email">Email Address</Label>
            <div className="relative">
              <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-jpmuted" />
              <Input
                id="staff-email"
                name="email"
                type="email"
                required
                autoComplete="username"
                placeholder="staff@jpsmartsolutions.com"
                className="pl-10"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="staff-password">Password</Label>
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
                id="staff-password"
                name="password"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                className="pl-10"
              />
            </div>
          </div>

          <TurnstileWidget />
          <Button
            type="submit"
            disabled={isPending}
            className="w-full mt-2 btn-primary py-3 text-sm font-bold flex items-center justify-center gap-2"
          >
            <span>{isPending ? 'Authenticating...' : 'Sign In'}</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </form>
      </CardContent>
      <CardFooter className="pt-0 text-center justify-center border-t border-[#EAF0F6] pt-4">
        <p className="text-xs text-jpmuted">
          Student access is available at the main academy sign-in page.
        </p>
      </CardFooter>
    </Card>
  );
}
