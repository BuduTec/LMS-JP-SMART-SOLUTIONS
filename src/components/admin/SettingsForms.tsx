'use client';

import { useActionState } from 'react';
import { Save, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  saveGeneralSettingsAction,
  toggleFeatureFlagAction,
  type FormActionState,
} from '@/actions/admin';

export function GeneralSettingsForm({
  academyName,
  supportEmail,
  supportPhone,
  maintenanceMode,
}: {
  academyName: string;
  supportEmail: string;
  supportPhone: string;
  maintenanceMode: boolean;
}) {
  const [state, formAction, isPending] = useActionState(
    saveGeneralSettingsAction,
    {} as FormActionState
  );

  return (
    <form action={formAction} className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="academyName">Academy Brand Name</Label>
        <Input
          id="academyName"
          name="academyName"
          defaultValue={academyName}
          required
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="supportEmail">Support Email</Label>
          <Input
            id="supportEmail"
            name="supportEmail"
            type="email"
            defaultValue={supportEmail}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="supportPhone">Support Phone</Label>
          <Input
            id="supportPhone"
            name="supportPhone"
            defaultValue={supportPhone}
          />
        </div>
      </div>

      <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/50 flex items-start gap-3">
        <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1 flex-1">
          <div className="flex items-center justify-between">
            <span className="font-bold text-xs text-amber-950">Maintenance Mode</span>
            <input
              type="checkbox"
              name="maintenanceMode"
              id="maintenanceMode"
              defaultChecked={maintenanceMode}
              className="h-4 w-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500"
            />
          </div>
          <p className="text-[11px] text-amber-800 leading-relaxed">
            When enabled, non-admin visitors will see a maintenance screen (admins and sign-in routes remain accessible).
          </p>
        </div>
      </div>

      {state?.error && (
        <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
          {state.error}
        </div>
      )}
      {state?.success && (
        <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3.5 py-2.5">
          {state.success}
        </div>
      )}

      <div className="pt-2">
        <Button
          type="submit"
          disabled={isPending}
          className="btn-primary text-xs py-2 px-6 font-bold flex items-center gap-1.5"
        >
          <Save className="h-4 w-4" />
          <span>{isPending ? 'Saving...' : 'Save Platform Settings'}</span>
        </Button>
      </div>
    </form>
  );
}

export function FeatureToggleForm({
  featureKey,
  enabled,
}: {
  featureKey: string;
  enabled: boolean;
}) {
  const action = toggleFeatureFlagAction.bind(null, featureKey, !enabled);
  const [state, formAction, isPending] = useActionState(
    action,
    {} as FormActionState
  );

  return (
    <form action={formAction} className="space-y-2">
      <Button
        type="submit"
        disabled={isPending}
        variant={enabled ? 'outline' : 'default'}
        className={`w-full text-xs py-2 font-bold ${
          enabled ? 'border-slate-300' : 'btn-primary'
        }`}
      >
        {isPending
          ? 'Updating...'
          : enabled
            ? 'Turn Off Feature'
            : 'Enable Feature'}
      </Button>
      {state?.error && (
        <p className="text-[11px] font-semibold text-rose-700">{state.error}</p>
      )}
      {state?.success && (
        <p className="text-[11px] font-semibold text-emerald-700">{state.success}</p>
      )}
    </form>
  );
}
