import { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import SearchableSelect from '@/components/common/SearchableSelect';
import { localFromUsd, localFromAed } from '@/components/utils/displayCurrency';
import { Plus, Pencil, Trash2, Gem, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

/* ────────────────────────────────────────────────────────────────────────────
   Loyalty commission (the user, 2026-12-05: "if MSNR closes Tony will get 1%"). A course names one person or several,
   each with their own %: every approved payment for that course — full, part or balance — pays each of them their % of
   what the student paid, on top of the plan, whoever raised it. Credited from approval on (backend
   functions/loyaltyCommission.ts); payments approved before a row existed: scripts/loyalty-commission-backfill.ts.
   Admins read it, a Super Admin changes it.
──────────────────────────────────────────────────────────────────────────── */

const ROLE = {
  cs: 'CS', cs_manager: 'CS Manager', junior_mentor: 'Junior Mentor', senior_mentor: 'Senior Mentor', subjunior_mentor: 'Sub-junior Mentor',
  chief_mentor: 'Chief', super_admin: 'Super Admin', admin: 'Admin', broker_admin: 'Broker Admin', academic_head: 'Academic Head', finance_admin: 'Finance Admin',
};
const roleName = (r) => ROLE[r] || String(r || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai' }) : '');
const EXAMPLE_AED = 12000;
const emptyForm = () => ({ id: null, course: '', recipient_id: '', percentage: '', active: true });

export default function LoyaltyCommissionCard() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ['loyalty-commission'],
    queryFn: async () => (await base44.functions.invoke('getLoyaltyCommissionRules', {})).data,
  });
  const rules = data?.rules ?? [];
  const canEdit = !!data?.can_edit;
  // Any % above 0 (2026-12-09: "remove this validation"), up to the server's cap (100) so 80 typed for 0.80 can't slip through.
  const maxPct = data?.max_pct ?? 100;
  const people = useMemo(() => (data?.people ?? []).map((p) => ({ value: p.id, label: `${p.name} · ${roleName(p.role)}${p.team ? ` · ${p.team}` : ''}` })), [data]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['loyalty-commission'] });
  const save = useMutation({
    mutationFn: (body) => base44.functions.invoke('saveLoyaltyCommissionRule', body),
    onSuccess: (_r, body) => { refresh(); toast.success(body.id ? 'Loyalty row saved' : 'Loyalty row added'); setForm(null); },
    onError: (e) => toast.error(e?.message || 'Save failed'),
  });
  const remove = useMutation({
    mutationFn: (id) => base44.functions.invoke('deleteLoyaltyCommissionRule', { id }),
    onSuccess: () => { refresh(); toast.success('Loyalty row removed'); },
    onError: (e) => toast.error(e?.message || 'Remove failed'),
  });

  const pct = parseFloat(form?.percentage);
  const pctOk = Number.isFinite(pct) && pct > 0 && pct <= maxPct;
  const ready = form && form.course && form.recipient_id && pctOk;
  const submit = () => ready && save.mutate({ id: form.id || undefined, course: form.course, recipient_id: form.recipient_id, percentage: pct, active: !!form.active });
  const toggle = (r) => save.mutate({ id: r.id, course: r.course, recipient_id: r.recipient_id, percentage: r.percentage, active: !r.active });

  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><Gem className="h-4 w-4 text-fuchsia-600" /> Loyalty commission</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-500">
              A course's own people: on every approved payment for the course — full, part or balance — each gets their % of what the student paid,
              on top of the plan, whoever raised it. Shown as <strong>Loyalty</strong> on their commission and paid with their bonus month.
            </p>
          </div>
          {canEdit && (
            <Button onClick={() => setForm(emptyForm())} className="shrink-0 bg-fuchsia-600 hover:bg-fuchsia-700"><Plus className="mr-1 h-4 w-4" /> Add</Button>
          )}
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-gray-50">
                <TableHead>Course</TableHead>
                <TableHead>Gets it</TableHead>
                <TableHead className="text-right">%</TableHead>
                <TableHead className="text-right">Credited so far</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last changed</TableHead>
                {canEdit && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={7} className="py-8 text-center text-gray-400"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></TableCell></TableRow>
              ) : error ? (
                <TableRow><TableCell colSpan={7} className="py-8 text-center text-red-600">{error.message || 'Could not load loyalty commission'}</TableCell></TableRow>
              ) : rules.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="py-8 text-center text-gray-400">No loyalty commission yet.{canEdit ? ' Add a course and who gets it.' : ''}</TableCell></TableRow>
              ) : rules.map((r) => (
                <TableRow key={r.id} className={r.active ? 'hover:bg-gray-50' : 'bg-gray-50/60 text-gray-500'}>
                  <TableCell className="font-medium">{r.course}</TableCell>
                  <TableCell>{r.recipient_name}<span className="ml-1 text-xs text-gray-400">{roleName(r.recipient_role)}</span></TableCell>
                  <TableCell className="text-right font-semibold text-fuchsia-700">{r.percentage}%</TableCell>
                  <TableCell className="text-right">
                    {r.credits ? <>{localFromUsd(r.credited_usd, { decimals: true })}<div className="text-[11px] text-gray-400">{r.credits} payment{r.credits === 1 ? '' : 's'}</div></> : <span className="text-gray-400">—</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className={r.active ? 'border-green-200 bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}>{r.active ? 'Active' : 'Off'}</Badge>
                  </TableCell>
                  <TableCell className="text-xs text-gray-500">{r.updated_by_name}{r.updated_date ? ` · ${day(r.updated_date)}` : ''}</TableCell>
                  {canEdit && (
                    <TableCell className="whitespace-nowrap text-right">
                      <Switch checked={r.active} disabled={save.isPending} onCheckedChange={() => toggle(r)} className="mr-2 align-middle" title={r.active ? 'Switch off' : 'Switch on'} />
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-blue-600" title="Edit"
                        onClick={() => setForm({ id: r.id, course: r.course, recipient_id: r.recipient_id, percentage: String(r.percentage), active: r.active })}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-red-600" title="Remove" disabled={remove.isPending}
                        onClick={() => { if (window.confirm(`Remove ${r.recipient_name}'s ${r.percentage}% on ${r.course}? What it credited already stays.`)) remove.mutate(r.id); }}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>

      <Dialog open={!!form} onOpenChange={(o) => { if (!o) setForm(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{form?.id ? 'Change loyalty commission' : 'Add loyalty commission'}</DialogTitle></DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>Course</Label>
                <Select value={form.course} onValueChange={(v) => setForm((f) => ({ ...f, course: v }))}>
                  <SelectTrigger><SelectValue placeholder="Pick a course" /></SelectTrigger>
                  <SelectContent>{(data?.courses ?? []).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Who gets it</Label>
                <SearchableSelect value={form.recipient_id} onValueChange={(v) => setForm((f) => ({ ...f, recipient_id: v }))} options={people}
                  placeholder="Pick a person" searchPlaceholder="Name, role or team…" />
              </div>
              <div className="space-y-1.5">
                <Label>% of what the student pays</Label>
                <Input type="number" inputMode="decimal" min="0" max={maxPct} step="any" value={form.percentage}
                  onChange={(e) => setForm((f) => ({ ...f, percentage: e.target.value }))} placeholder="e.g. 1" />
                <p className={`text-xs ${form.percentage !== '' && !pctOk ? 'text-red-600' : 'text-gray-500'}`}>
                  {form.percentage !== '' && !pctOk
                    ? (pct > maxPct ? `At most ${maxPct}%.` : 'Above 0%.')
                    : pctOk ? `On a payment of ${localFromAed(EXAMPLE_AED)}: ${localFromAed(EXAMPLE_AED * pct / 100, { decimals: true })} — any currency is turned into USD, the % taken, and paid in AED.` : 'Any % above 0 — e.g. 0.08 or 1.'}
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={!!form.active} onCheckedChange={(v) => setForm((f) => ({ ...f, active: v }))} /> Active — credited on payments approved from now
              </label>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button onClick={submit} disabled={!ready || save.isPending} className="bg-fuchsia-600 hover:bg-fuchsia-700">
              {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
