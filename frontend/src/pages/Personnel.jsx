import React, { useState, useEffect } from 'react';
import { PageTitle } from '@/components/common/PageHeader';
import { base44 } from '@/api/base44Client';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Search, Edit, Users, Shield, LogIn, Plus, KeyRound, Power } from 'lucide-react';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import PersonnelForm from '../components/personnel/PersonnelForm';
import { canViewPersonnel, canEditPersonnel, filterPersonnelByRole } from '../components/utils/PersonnelAccessControl';
import { logAction } from '../components/utils/AuditLogger';
import { startImpersonation, isImpersonating } from '../components/utils/ImpersonationContext';
import { Paged, TablePagination } from '@/components/common/TablePagination';

export default function Personnel() {
  const [currentUser, setCurrentUser] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');

  const queryClient = useQueryClient();

  useEffect(() => {
    const fetchUser = async () => {
      const user = await base44.auth.me();
      setCurrentUser(user);
      
      if (!canViewPersonnel(user.app_role)) {
        toast.error('Access denied');
      }
    };
    fetchUser();
  }, []);

  const { data: allUsers = [], isLoading } = useQuery({
    queryKey: ['all-users'],
    queryFn: async () => {
      const response = await base44.functions.invoke('getAllUsers', {});
      return response.data?.users || [];
    },
    enabled: !!currentUser,
    retry: 2
  });

  const { data: commissionPlans = [] } = useQuery({
    queryKey: ['commission-plans'],
    queryFn: () => base44.entities.CommissionPlan.list('name'),
    enabled: !!currentUser,
  });
  const planName = (id) => commissionPlans.find(p => p.id === id)?.name || '-';

  const updateUserMutation = useMutation({
    mutationFn: async ({ userId, userData }) => {
      const response = await base44.functions.invoke('updateUser', { userId, userData });
      await logAction('update_user', 'User', userId, `Updated user: ${userData.full_name}`, null, userData);
      return response.data?.user;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['all-users'] });
      setShowForm(false);
      setEditingUser(null);
      toast.success('User updated successfully');
    },
    onError: () => {
      toast.error('Failed to update user');
    }
  });

  const [resetPasswordUser, setResetPasswordUser] = useState(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [resetPasswordShow, setResetPasswordShow] = useState(false);
  // A switched-off account: a new password alone never gets them in, so the reset switches it on too unless unticked.
  const [resetActivate, setResetActivate] = useState(true);

  const resetPasswordMutation = useMutation({
    mutationFn: async ({ userId, newPassword, userName, activate }) => {
      const r = await base44.functions.invoke('resetUserPassword', { userId, newPassword, activate });
      await logAction('reset_user_password', 'User', userId, `Reset password for ${userName}`, null, { user_id: userId });
      return r.data;
    },
    onSuccess: (data, vars) => {
      if (data?.switched_on) {
        toast.success(`Password reset and ${vars.userName} switched on. Share the new password with them securely.`);
        queryClient.invalidateQueries({ queryKey: ['all-users'] });
      } else if (data?.status === 'inactive') {
        toast.warning(`Password reset for ${vars.userName} — still switched off, so they can't sign in until switched on.`);
      } else {
        toast.success(`Password reset for ${vars.userName}. Share the new password with them securely.`);
      }
      setResetPasswordUser(null);
      setResetPasswordValue('');
      setResetPasswordShow(false);
    },
    onError: (e) => {
      toast.error(e?.response?.data?.error || e?.message || 'Failed to reset password');
    },
  });

  /*
   * On / Off — the same switch the Root portal has (backend setUserStatus). Off: they can't sign in, and a session
   * they have open stops at once. Super Admin and Admin, as password resets; nobody switches themselves off, and only
   * a Super Admin switches a Super Admin off. Switching off is asked first; switching on is not.
   */
  const canSwitch = ['super_admin', 'admin'].includes(currentUser?.app_role);
  const [switchOffUser, setSwitchOffUser] = useState(null);
  const statusMutation = useMutation({
    mutationFn: async ({ user, status }) => (await base44.functions.invoke('setUserStatus', { userId: user.id, status })).data,
    onSuccess: (_, { user, status }) => {
      queryClient.invalidateQueries({ queryKey: ['all-users'] });
      toast.success(`${user.full_name} switched ${status === 'active' ? 'on' : 'off'}`);
      setSwitchOffUser(null);
    },
    onError: (e) => toast.error(e?.response?.data?.error || e?.message || 'Could not switch it'),
  });
  const isOff = (u) => u?.status === 'inactive';
  /** Whether the switch would be refused for this row: yourself on, or a Super Admin on when you are not one. */
  const switchLocked = (u) => !isOff(u) && (u.id === currentUser?.id || (u.app_role === 'super_admin' && currentUser?.app_role !== 'super_admin'));

  const generateRandomPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let out = '';
    for (let i = 0; i < 12; i++) out += chars[Math.floor(Math.random() * chars.length)];
    setResetPasswordValue(out);
    setResetPasswordShow(true);
  };

  const confirmResetPassword = () => {
    if (!resetPasswordUser) return;
    if (!resetPasswordValue || resetPasswordValue.length < 8) {
      toast.error('Password must be at least 8 characters');
      return;
    }
    resetPasswordMutation.mutate({
      userId: resetPasswordUser.id,
      newPassword: resetPasswordValue,
      userName: resetPasswordUser.full_name,
      activate: canSwitch && isOff(resetPasswordUser) && resetActivate,
    });
  };

  const createUserMutation = useMutation({
    mutationFn: async (userData) => {
      const response = await base44.functions.invoke('createUser', userData);
      const created = response.data?.user;
      if (created) {
        await logAction('create_user', 'User', created.id, `Created user: ${userData.full_name} (${userData.app_role})`, null, { ...userData, password: '[redacted]' });
      }
      return created;
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['all-users'] });
      setShowForm(false);
      setEditingUser(null);
      toast.success(`Created ${created?.full_name || 'user'}. They can sign in now.`);
    },
    onError: (err) => {
      toast.error(err?.response?.data?.error || err?.message || 'Failed to create user');
    }
  });

  const handleEdit = (user) => {
    setEditingUser(user);
    setShowForm(true);
  };

  const handleSubmit = (formData) => {
    if (editingUser) {
      updateUserMutation.mutate({
        userId: editingUser.id,
        userData: formData
      });
    } else {
      createUserMutation.mutate(formData);
    }
  };

  // Personnel actions stay available here for all eligible roles, including
  // super_admin — /MasterAdmin is an additional surface for super_admin, not
  // a replacement.
  const canCreate = ['super_admin', 'admin'].includes(currentUser?.app_role);

  const handleClose = () => {
    setShowForm(false);
    setEditingUser(null);
  };

  const handleImpersonate = async (targetUser) => {
    await logAction('other', 'User', targetUser.id, 
      `Super admin started impersonating user: ${targetUser.full_name} (${targetUser.app_role})`, 
      null, { impersonated_user: targetUser.full_name, impersonated_role: targetUser.app_role });
    startImpersonation(targetUser, currentUser);
  };

  if (!currentUser || isLoading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto" />
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  if (!canViewPersonnel(currentUser.app_role)) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 rounded-lg p-6 text-center">
          <Shield className="h-12 w-12 text-red-600 mx-auto mb-3" />
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Access Denied</h2>
          <p className="text-gray-600">You don't have permission to view this page.</p>
        </div>
      </div>
    );
  }

  const baseAccessibleUsers = filterPersonnelByRole(currentUser, allUsers);

  const filteredUsers = baseAccessibleUsers.filter(user => {
   const userRole = String(user.app_role || user.data?.app_role || '').toLowerCase();
   const matchesSearch = 
     user.full_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
     user.email?.toLowerCase().includes(searchTerm.toLowerCase());
   const matchesRole = roleFilter === 'all' || userRole === roleFilter;
   return matchesSearch && matchesRole;
  });

  const getRoleBadgeColor = (role) => {
    const colors = {
      super_admin: 'bg-purple-100 text-purple-800',
      admin: 'bg-red-100 text-red-800',
      broker_admin: 'bg-orange-100 text-orange-800',
      broker_mt5_desk: 'bg-orange-100 text-orange-800',
      academic_head: 'bg-blue-100 text-blue-800',
      academic_admin: 'bg-cyan-100 text-cyan-800',
      senior_mentor: 'bg-green-100 text-green-800',
      junior_mentor: 'bg-yellow-100 text-yellow-800',
      finance_admin: 'bg-indigo-100 text-indigo-800',
      assistance: 'bg-pink-100 text-pink-800'
    };
    return colors[role] || 'bg-gray-100 text-gray-800';
  };

  const totalUsers = filteredUsers.length;
  const mentorCount = filteredUsers.filter(u => ['chief_mentor', 'senior_mentor', 'junior_mentor'].includes(u.app_role)).length;
  const adminCount = filteredUsers.filter(u => ['super_admin', 'admin', 'broker_admin'].includes(u.app_role)).length;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-blue-50/30 to-indigo-100/20 p-6">
      <div className="max-w-7xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <PageTitle eyebrow="People & Access">Personnel Directory</PageTitle>
            <p className="mt-2 max-w-3xl text-sm text-slate-500 sm:text-base">Manage users and roles</p>
          </div>
          {canCreate && (
            <Button
              onClick={() => { setEditingUser(null); setShowForm(true); }}
              className="bg-blue-600 hover:bg-blue-700"
            >
              <Plus className="h-4 w-4 mr-2" />
              Add User
            </Button>
          )}
        </div>

        {/* Stats */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white/80 backdrop-blur-sm rounded-xl shadow-lg border-none p-6 hover:shadow-xl transition-shadow">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold uppercase tracking-wider text-gray-700">Total Users</p>
                <p className="text-3xl font-bold text-gray-900 mt-1">{totalUsers}</p>
              </div>
              <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center">
                <Users className="h-6 w-6 text-blue-600" />
              </div>
            </div>
          </div>

          <div className="bg-white/80 backdrop-blur-sm rounded-xl shadow-lg border-none p-6 hover:shadow-xl transition-shadow">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold uppercase tracking-wider text-gray-700">Mentors</p>
                <p className="text-3xl font-bold text-gray-900 mt-1">{mentorCount}</p>
              </div>
              <div className="w-12 h-12 bg-green-100 rounded-lg flex items-center justify-center">
                <Users className="h-6 w-6 text-green-600" />
              </div>
            </div>
          </div>

          <div className="bg-white/80 backdrop-blur-sm rounded-xl shadow-lg border-none p-6 hover:shadow-xl transition-shadow">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold uppercase tracking-wider text-gray-700">Administrators</p>
                <p className="text-3xl font-bold text-gray-900 mt-1">{adminCount}</p>
              </div>
              <div className="w-12 h-12 bg-purple-100 rounded-lg flex items-center justify-center">
                <Shield className="h-6 w-6 text-purple-600" />
              </div>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="bg-white/80 backdrop-blur-sm rounded-xl shadow-lg border-none p-5">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-5 w-5" />
              <Input
                placeholder="Search by name or email..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10"
              />
            </div>
            <Select value={roleFilter} onValueChange={setRoleFilter}>
              <SelectTrigger className="w-full md:w-48">
                <SelectValue placeholder="Filter by role" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Roles</SelectItem>
                <SelectItem value="super_admin">Super Admin</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
                <SelectItem value="broker_admin">Broker Admin</SelectItem>
                <SelectItem value="broker_mt5_desk">Broker Admin + MT5 Desk</SelectItem>
                <SelectItem value="academic_head">Academic Head</SelectItem>
                <SelectItem value="academic_admin">Academic Admin</SelectItem>
                <SelectItem value="chief_mentor">Chief Mentor</SelectItem>
                <SelectItem value="senior_mentor">Senior Mentor</SelectItem>
                <SelectItem value="junior_mentor">Junior Mentor</SelectItem>
                <SelectItem value="finance_admin">Finance Admin</SelectItem>
                <SelectItem value="assistance">Assistance</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Users Table */}
        <div className="bg-white/80 backdrop-blur-sm rounded-xl shadow-lg border-none overflow-hidden">
          <Paged items={filteredUsers} resetKey={`${searchTerm}|${roleFilter}`}>{(pageUsers, bar) => (<>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Up Head</TableHead>
                <TableHead>Plan</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredUsers.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-8 text-gray-500">
                    No users found
                  </TableCell>
                </TableRow>
              ) : (
                pageUsers.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell className="font-medium">
                      {user.full_name}
                      {user.extension && <div className="text-xs font-normal text-gray-500">Ext {user.extension}</div>}
                    </TableCell>
                    <TableCell>{user.email}</TableCell>
                    <TableCell>
                      <Badge className={getRoleBadgeColor(user.app_role)}>
                        {user.app_role?.replace(/_/g, ' ')}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {canSwitch ? (
                        <div className="flex items-center gap-2">
                          <Switch
                            checked={!isOff(user)}
                            disabled={statusMutation.isPending || switchLocked(user)}
                            onCheckedChange={(on) => (on ? statusMutation.mutate({ user, status: 'active' }) : setSwitchOffUser(user))}
                            aria-label={`${user.full_name}: ${isOff(user) ? 'off' : 'on'}`}
                            title={switchLocked(user) ? (user.id === currentUser.id ? "You can't switch yourself off" : 'Only a Super Admin can switch a Super Admin off') : undefined}
                          />
                          <span className={`text-xs ${isOff(user) ? 'font-medium text-red-600' : 'text-gray-500'}`}>{isOff(user) ? 'Off' : 'On'}</span>
                        </div>
                      ) : isOff(user) ? (
                        <Badge className="bg-red-100 text-red-700">Off</Badge>
                      ) : (
                        <span className="text-xs text-gray-500">On</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {user.up_head_name || '-'}
                    </TableCell>
                    <TableCell className="text-sm text-gray-600">
                      {planName(user.commission_plan_id)}
                    </TableCell>
                    <TableCell>
                      {new Date(user.created_date).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        {(['super_admin', 'academic_head', 'broker_admin'].includes(currentUser.app_role) || (currentUser.app_role === 'cs_manager' && user.app_role === 'cs')) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleEdit(user)}
                            title="Edit user"
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                        )}
                        {/* View as: who the server lets do it (auth/middleware.ts — Super Admin and Admin), as anybody but
                            a Super Admin or themselves — broker admins included (the user, 2026-10-05). */}
                        {/* …and a CS Manager as any active CS (2026-10-13; the server checks it too) */}
                        {/* …and a Chief Mentor as any active member of their own team (2026-11-17; the list holds only those) */}
                        {(['super_admin', 'admin'].includes(currentUser.app_role) || (currentUser.app_role === 'cs_manager' && user.app_role === 'cs' && !isOff(user))
                          || (currentUser.app_role === 'chief_mentor' && !isOff(user))) && !isImpersonating() && user.app_role !== 'super_admin' && user.id !== currentUser.id && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleImpersonate(user)}
                            title={`View portal as ${user.full_name}`}
                            className="text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                          >
                            <LogIn className="h-4 w-4" />
                          </Button>
                        )}
                        {/* …and a CS Manager for a CS account (2026-12-10; the server checks it too) */}
                        {(['super_admin', 'admin'].includes(currentUser.app_role) || (currentUser.app_role === 'cs_manager' && user.app_role === 'cs')) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => { setResetPasswordUser(user); setResetPasswordValue(''); setResetPasswordShow(false); setResetActivate(true); }}
                            title={`Reset ${user.full_name}'s password`}
                            className="text-blue-600 hover:text-blue-700 hover:bg-blue-50"
                          >
                            <KeyRound className="h-4 w-4" />
                          </Button>
                        )}
                        </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          <TablePagination {...bar} />
          </>)}</Paged>
        </div>
      </div>

      {showForm && (
        <PersonnelForm
          user={editingUser}
          onSubmit={handleSubmit}
          onClose={handleClose}
          allUsers={allUsers}
          limited={currentUser?.app_role === 'cs_manager'}
          canEditEmail={['super_admin', 'admin', 'cs_manager'].includes(currentUser?.app_role)}
        />
      )}

      <Dialog open={!!resetPasswordUser} onOpenChange={(o) => !o && setResetPasswordUser(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-blue-600" />
              Reset Password
            </DialogTitle>
          </DialogHeader>
          {resetPasswordUser && (
            <div className="space-y-4">
              <div className="bg-gray-50 rounded p-3 text-sm space-y-1">
                <p><span className="text-gray-500">User:</span> <strong>{resetPasswordUser.full_name}</strong></p>
                <p><span className="text-gray-500">Email:</span> {resetPasswordUser.email}</p>
                <p><span className="text-gray-500">Role:</span> {resetPasswordUser.app_role?.replace(/_/g, ' ')}</p>
              </div>
              {isOff(resetPasswordUser) && (
                <div className="space-y-2 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  <p>This account is switched off — they can't sign in, whatever the password, until it's on.</p>
                  {canSwitch && (
                    <label className="flex items-center gap-2 font-medium">
                      <Checkbox checked={resetActivate} onCheckedChange={(v) => setResetActivate(v === true)} />
                      Switch it on too
                    </label>
                  )}
                </div>
              )}
              <div>
                <Label htmlFor="resetpw">New Password *</Label>
                <div className="flex gap-2 mt-1">
                  <Input
                    id="resetpw"
                    type={resetPasswordShow ? 'text' : 'password'}
                    value={resetPasswordValue}
                    onChange={(e) => setResetPasswordValue(e.target.value)}
                    placeholder="Min 8 characters"
                    minLength={8}
                    autoComplete="new-password"
                    autoFocus
                  />
                  <Button type="button" variant="outline" onClick={() => setResetPasswordShow(s => !s)}>
                    {resetPasswordShow ? 'Hide' : 'Show'}
                  </Button>
                  <Button type="button" variant="outline" onClick={generateRandomPassword}>
                    Generate
                  </Button>
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  {isOff(resetPasswordUser) && !resetActivate
                    ? "They can't sign in with it until the account is switched on."
                    : 'The user can sign in immediately with this password.'}{' '}
                  Share it with them through a secure channel — the system never emails it.
                </p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetPasswordUser(null)} disabled={resetPasswordMutation.isPending}>
              Cancel
            </Button>
            <Button
              className="bg-blue-600 hover:bg-blue-700"
              onClick={confirmResetPassword}
              disabled={resetPasswordMutation.isPending}
            >
              {resetPasswordMutation.isPending ? 'Resetting…' : 'Reset password'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!switchOffUser} onOpenChange={(o) => !o && !statusMutation.isPending && setSwitchOffUser(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Power className="h-5 w-5 text-red-600" />
              Switch off {switchOffUser?.full_name}?
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600">
            They're signed out at once and can't sign in until someone switches them back on — here or in the Root portal.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSwitchOffUser(null)} disabled={statusMutation.isPending}>
              Cancel
            </Button>
            <Button
              className="bg-red-600 hover:bg-red-700"
              onClick={() => statusMutation.mutate({ user: switchOffUser, status: 'inactive' })}
              disabled={statusMutation.isPending}
            >
              {statusMutation.isPending ? 'Switching off…' : 'Switch off'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}