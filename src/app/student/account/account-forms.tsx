'use client';

import React, { useActionState } from 'react';
import { updateProfile } from '@/actions/student';
import { updatePassword } from '@/actions/auth';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Lock, Save, AlertCircle, CheckCircle2 } from 'lucide-react';

type ActionState = { error?: string; success?: string } | null;

export function ProfileForm({
  email,
  fullName,
  phone,
  bio,
}: {
  email: string;
  fullName: string;
  phone: string;
  bio: string;
}) {
  const [state, formAction, isPending] = useActionState(updateProfile, null as ActionState);

  return (
    <Card className="border border-[#D5E1ED]">
      <CardHeader>
        <CardTitle className="text-lg font-bold text-jpdark">Personal Information</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">Registered Email</Label>
            <Input
              id="email"
              type="email"
              disabled
              value={email}
              className="bg-slate-50 text-slate-500 cursor-not-allowed"
            />
            <span className="text-[11px] text-jpmuted">
              Your email address is managed through authentication security.
            </span>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="fullName">Full Name</Label>
            <Input
              id="fullName"
              name="fullName"
              defaultValue={fullName}
              placeholder="Engr. Chukwuemeka O."
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone / WhatsApp</Label>
            <Input
              id="phone"
              name="phone"
              defaultValue={phone}
              placeholder="+234..."
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bio">Professional Bio</Label>
            <Textarea
              id="bio"
              name="bio"
              rows={3}
              defaultValue={bio}
              placeholder="Electrical Engineer with 5+ years experience in substation designs..."
            />
          </div>

          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}
          {state?.success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{state.success}</span>
            </div>
          )}

          <Button type="submit" disabled={isPending} className="btn-primary text-xs py-2 px-5 font-bold flex items-center gap-2">
            <Save className="h-4 w-4" />
            <span>{isPending ? 'Saving...' : 'Save Profile'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function PasswordForm() {
  const [state, formAction, isPending] = useActionState(updatePassword, null as ActionState);

  return (
    <Card className="border border-[#D5E1ED]">
      <CardHeader>
        <CardTitle className="text-lg font-bold text-jpdark">Security & Password</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="currentPassword">Current Password</Label>
            <Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">New Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              placeholder="••••••••"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirmPassword">Confirm New Password</Label>
            <Input
              id="confirmPassword"
              name="confirmPassword"
              type="password"
              placeholder="••••••••"
            />
          </div>

          {state?.error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{state.error}</span>
            </div>
          )}
          {state?.success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{state.success}</span>
            </div>
          )}

          <Button type="submit" disabled={isPending} variant="secondary" className="btn-dark text-xs py-2 px-5 font-bold flex items-center gap-2">
            <Lock className="h-4 w-4" />
            <span>{isPending ? 'Updating...' : 'Update Password'}</span>
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
