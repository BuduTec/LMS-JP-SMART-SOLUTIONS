'use client';
import React, { useActionState } from 'react';
import { startMfaEnrolment, stepUpVerify, unenrollMfa, verifyMfa } from '@/actions/mfa';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function MfaChallengeForm({ factorId, next }: { factorId: string; next: string }) {
  const [state, action, pending] = useActionState(verifyMfa, null);
  return <form action={action} className="space-y-4">
    <input type="hidden" name="factorId" value={factorId} /><input type="hidden" name="next" value={next} />
    {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
    <div><Label htmlFor="code">Authenticator code</Label><Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required /></div>
    <Button disabled={pending} className="w-full">{pending ? 'Verifying…' : 'Verify'}</Button>
  </form>;
}
export function MfaEnrolForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(startMfaEnrolment, null);
  const [verifyState, verifyAction, verifyPending] = useActionState(verifyMfa, null);
  if (!state?.factorId) return <form action={action}><input type="hidden" name="next" value={next} />
    {state?.error && <p className="mb-3 text-sm text-red-600">{state.error}</p>}
    <p className="mb-4 text-sm">Staff accounts must use an authenticator app. Start enrolment, scan the QR code, then enter the 6-digit code. Store recovery access offline; never share codes.</p>
    <Button disabled={pending} className="w-full">{pending ? 'Starting…' : 'Set up authenticator'}</Button></form>;
  return <div className="space-y-4">
    {/* QR is a data URI returned by Supabase for this signed-in user only. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src={state.qrCode} alt="MFA enrolment QR code" className="mx-auto h-52 w-52" />
    <p className="break-all text-xs">Manual key: <code>{state.secret}</code></p>
    <form action={verifyAction} className="space-y-4">
      <input type="hidden" name="factorId" value={state.factorId} /><input type="hidden" name="next" value={next} /><input type="hidden" name="mode" value="enrol" />
      {verifyState?.error && <p className="text-sm text-red-600">{verifyState.error}</p>}
      <div><Label htmlFor="enrol-code">Authenticator code</Label><Input id="enrol-code" name="code" inputMode="numeric" autoComplete="one-time-code" required /></div>
      <Button disabled={verifyPending} className="w-full">{verifyPending ? 'Verifying…' : 'Confirm MFA'}</Button>
    </form></div>;
}
export function StepUpForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(stepUpVerify, null);
  return <form action={action} className="space-y-4"><input type="hidden" name="next" value={next} />
    {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
    <div><Label htmlFor="step-code">Authenticator code (preferred)</Label><Input id="step-code" name="code" inputMode="numeric" autoComplete="one-time-code" /></div>
    <div><Label htmlFor="step-password">Or current password</Label><Input id="step-password" name="password" type="password" autoComplete="current-password" /></div>
    <Button disabled={pending} className="w-full">{pending ? 'Verifying…' : 'Verify for 10 minutes'}</Button></form>;
}
export function UnenrollForm({ factorId }: { factorId: string }) {
  const [state, action, pending] = useActionState(unenrollMfa, null);
  return <form action={action}><input type="hidden" name="factorId" value={factorId} />
    {state?.error && <p className="text-sm text-red-600">{state.error}</p>}{state?.success && <p className="text-sm text-green-700">{state.success}</p>}
    <Button variant="outline" disabled={pending}>Remove this factor</Button></form>;
}
