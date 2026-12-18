import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import SearchableSelect from '@/components/common/SearchableSelect';
import { toast } from 'sonner';
import { Edit } from 'lucide-react';

/* "Meeting By" on a funding request, changed after it was made — by a CS Manager or a Super Admin, on any
   request (backend/src/functions/fundingMeetingMentor.ts). The same mentors the request form offers. */

export const MEETING_BY_EDITORS = ['super_admin', 'cs_manager'];
export const canEditMeetingBy = (user) => MEETING_BY_EDITORS.includes(user?.app_role);

/** The "Meeting By" name, with a pencil for those who may change it. */
export function MeetingByCell({ transaction, user, onEdit }) {
  return (
    <div className="flex items-center gap-1">
      <span>{transaction.meeting_mentor_name || (transaction.meeting_mentor_none ? 'None' : '-')}</span>
      {canEditMeetingBy(user) && (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => { e.stopPropagation(); onEdit(transaction); }}
          className="h-6 w-6 p-0 text-gray-400 hover:text-gray-700"
          title="Change who took the meeting"
          aria-label="Change Meeting By"
        >
          <Edit className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

const NONE = '__none__';
const roleLabel = (r) => String(r || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

export default function MeetingByDialog({ transaction, onClose }) {
  const open = !!transaction;
  const [pick, setPick] = useState(NONE);
  const queryClient = useQueryClient();

  useEffect(() => { if (transaction) setPick(transaction.meeting_mentor_id || NONE); }, [transaction]);
  const credited = transaction?.status === 'APPROVED';

  const { data: allUsers = [] } = useQuery({
    queryKey: ['users-mentor-options'],
    queryFn: () => base44.entities.User.list(),
    staleTime: 5 * 60_000,
    enabled: open,
  });
  const options = useMemo(() => allUsers
    .filter(u => /mentor/.test(String(u.app_role || '')) && u.full_name && (u.status !== 'inactive' || u.id === transaction?.meeting_mentor_id))
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)))
    .map(u => ({ value: u.id, label: `${u.full_name} · ${roleLabel(u.app_role)}` })), [allUsers]);

  const save = useMutation({
    mutationFn: async () => (await base44.functions.invoke('setFundingMeetingMentor', {
      id: transaction.id, meetingMentorId: pick === NONE ? null : pick,
    })).data,
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      toast.success(r?.unchanged ? 'Nothing changed' : 'Meeting By updated');
      onClose();
    },
    onError: (err) => toast.error(err?.response?.data?.error?.message || err?.response?.data?.error || err?.message || 'Could not update Meeting By'),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Meeting By</DialogTitle>
        </DialogHeader>
        {transaction && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600">
              {transaction.student_name || 'Student'}{transaction.student_code ? ` · ${transaction.student_code}` : ''}
              {' · '}${Number(transaction.amount_usd || 0).toFixed(2)} {String(transaction.type || '').toLowerCase()}
            </p>
            <div className="space-y-2">
              <Label>Meeting Conducted By (Mentor)</Label>
              <SearchableSelect
                value={pick}
                onValueChange={setPick}
                options={options}
                placeholder="Select the mentor who took the meeting"
                searchPlaceholder="Search mentor by name or role…"
                noneLabel="— None (no mentor met the student) —"
                noneValue={NONE}
              />
              {credited && (
                <p className="text-xs text-amber-600">This request is approved — if its commission has been credited, the change is refused until the credits are reversed.</p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
              <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
