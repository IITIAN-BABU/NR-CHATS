import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { sendEmailVerification } from 'firebase/auth';
import {
  collection,
  doc,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Flag,
  Hash,
  Lock,
  LogOut,
  MailCheck,
  MessageSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlink,
  Users,
} from 'lucide-react';
import { useBackHandler } from '../hooks/useBackNavigation';
import { ADMIN_EMAIL, auth, db, isAdminEmail } from '../lib/firebaseConfig';
import { handleFirestoreError, OperationType } from '../lib/firestoreErrors';
import { formatJoinDate, formatNrNumber, getAvatarTone, getInitials } from '../lib/formatters';
import type { AbuseReport, ThemeMode, UserProfile } from '../types/chat';
import { BrandLogo } from './BrandLogo';
import { ThemeToggle } from './ViewportControls';

interface AdminDashboardProps {
  currentUser: UserProfile;
  emailVerified: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenChats: () => void;
  onRefreshAuth: () => Promise<void>;
  onSignOut: () => void;
}

type StatusFilter = 'all' | 'active' | 'blocked';
type AdminTab = 'users' | 'reports';

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  currentUser,
  emailVerified,
  theme,
  onToggleTheme,
  onOpenChats,
  onRefreshAuth,
  onSignOut,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [reports, setReports] = useState<AbuseReport[]>([]);
  const [claimedNumbersCount, setClaimedNumbersCount] = useState(0);
  const [chatThreadsCount, setChatThreadsCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    type: 'block' | 'unblock' | 'release';
    user: UserProfile;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifySending, setVerifySending] = useState(false);

  const { requestBack: requestReportsBack } = useBackHandler(
    'admin-reports',
    activeTab === 'reports',
    () => setActiveTab('users')
  );
  const { requestBack: requestConfirmBack } = useBackHandler(
    'admin-confirm',
    Boolean(confirmAction),
    () => setConfirmAction(null)
  );

  const handleHeaderBack = () => {
    if (activeTab === 'reports') {
      requestReportsBack();
    } else {
      onOpenChats();
    }
  };

  const loadAdminData = useCallback(
    async (isManual = false) => {
      if (!emailVerified) {
        setLoading(false);
        return;
      }
      if (isManual) setRefreshing(true);
      else setLoading(true);
      setNotice(null);

      try {
        const [usersSnap, numbersCountSnap, chatsCountSnap, reportsSnap] = await Promise.all([
          getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200))),
          getCountFromServer(collection(db, 'numbers')),
          getCountFromServer(collection(db, 'chats')),
          getDocs(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(150))),
        ]);

        setUsers(usersSnap.docs.map((d) => d.data() as UserProfile));
        setClaimedNumbersCount(numbersCountSnap.data().count);
        setChatThreadsCount(chatsCountSnap.data().count);
        setReports(reportsSnap.docs.map((d) => d.data() as AbuseReport));
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'users');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [emailVerified]
  );

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  const handleToggleBlock = async (target: UserProfile, nextBlocked: boolean) => {
    setBusyId(target.uid);
    setConfirmAction(null);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'users', target.uid), {
        isBlocked: nextBlocked,
        updatedAt: serverTimestamp(),
      });
      setUsers((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, isBlocked: nextBlocked } : u))
      );
      setNotice(`${target.displayName} has been ${nextBlocked ? 'blocked' : 'reactivated'}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${target.uid}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleReleaseNumber = async (target: UserProfile) => {
    if (!target.nrNumber) return;
    setBusyId(target.uid);
    setConfirmAction(null);
    setNotice(null);
    try {
      const releasedNum = target.nrNumber;
      const batch = writeBatch(db);
      batch.delete(doc(db, 'numbers', releasedNum));
      batch.update(doc(db, 'users', target.uid), {
        nrNumber: '',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      setUsers((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, nrNumber: '' } : u))
      );
      setClaimedNumbersCount((c) => Math.max(0, c - 1));
      setNotice(
        `Released Virtual ID ${formatNrNumber(releasedNum)} from ${target.displayName}.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `numbers/${target.nrNumber}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveReport = async (report: AbuseReport, nextStatus: 'open' | 'resolved') => {
    setBusyId(report.id);
    setNotice(null);
    try {
      await updateDoc(doc(db, 'reports', report.id), {
        status: nextStatus,
        resolvedAt: nextStatus === 'resolved' ? serverTimestamp() : null,
      });
      setReports((prev) =>
        prev.map((r) => (r.id === report.id ? { ...r, status: nextStatus } : r))
      );
      setNotice(
        nextStatus === 'resolved'
          ? 'Report marked as resolved.'
          : 'Report reopened for review.'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `reports/${report.id}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleSendAdminVerification = async () => {
    if (!auth.currentUser) return;
    setVerifySending(true);
    setNotice(null);
    try {
      await sendEmailVerification(auth.currentUser);
      setNotice(
        `Verification link sent to ${auth.currentUser.email}. Click it in your inbox, then click "I’ve Verified — Refresh".`
      );
    } catch {
      setNotice('Please wait a minute before requesting another verification email.');
    } finally {
      setVerifySending(false);
    }
  };

  const filteredUsers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === 'active' && u.isBlocked) return false;
      if (statusFilter === 'blocked' && !u.isBlocked) return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.nrNumber.includes(q.replace(/\s+/g, ''))
      );
    });
  }, [users, searchTerm, statusFilter]);

  const filteredReports = useMemo(() => {
    return reports.filter((r) => {
      if (reportFilter !== 'all' && r.status !== reportFilter) return false;
      return true;
    });
  }, [reports, reportFilter]);

  const openReportsCount = reports.filter((r) => r.status === 'open').length;

  return (
    <div className="min-h-screen w-full bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="sticky top-0 z-20 w-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleHeaderBack}
              aria-label={activeTab === 'reports' ? 'Back to Users' : 'Back to Chats'}
              title={activeTab === 'reports' ? 'Back to Users' : 'Back to Chats'}
              className="inline-flex h-9 w-9 -ml-1 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <BrandLogo size="sm" />
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700" aria-hidden="true">
              /
            </span>
            <span className="hidden sm:inline text-sm font-medium text-slate-600 dark:text-slate-300 truncate">
              {activeTab === 'reports' ? 'Admin Console · Reports' : 'Admin Console'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenChats}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Open Chats</span>
            </button>
            <ThemeToggle theme={theme} onToggle={onToggleTheme} />
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white transition-colors"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-5 sm:px-8 py-8 space-y-8">
        {!emailVerified ? (
          <div className="mx-auto max-w-lg rounded-2xl border border-amber-200 dark:border-amber-900/70 bg-white dark:bg-slate-900 p-8 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400">
              <MailCheck className="h-6 w-6" />
            </div>
            <h1 className="mt-4 font-display text-xl font-bold text-slate-900 dark:text-white">
              Verify your admin email address
            </h1>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Firestore security rules protect the Admin Console by requiring a verified email for{' '}
              <strong className="text-slate-900 dark:text-white">{ADMIN_EMAIL}</strong>. Confirm the
              verification link in your inbox to unlock user management and reports.
            </p>
            {notice && (
              <p className="mt-4 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {notice}
              </p>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleSendAdminVerification}
                disabled={verifySending}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors"
              >
                <MailCheck className="h-4 w-4" />
                <span>{verifySending ? 'Sending...' : 'Send Verification Email'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onRefreshAuth();
                  loadAdminData(true);
                }}
                className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <RefreshCw className="h-4 w-4" />
                <span>I’ve Verified — Refresh</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  System Overview
                </h1>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                  Manage registered accounts, 10-Digit NR Virtual IDs, and abuse reports. Private
                  chat messages remain strictly end-to-end encrypted and hidden from this panel.
                </p>
              </div>
              <button
                type="button"
                onClick={() => loadAdminData(true)}
                disabled={refreshing}
                className="inline-flex items-center gap-2 self-start sm:self-auto rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh Data</span>
              </button>
            </div>

            {notice && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            {/* 3 KPI Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                  <span className="text-xs font-medium">Total Registered Users</span>
                  <Users className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <p className="mt-3 font-display text-3xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                  {loading ? '—' : users.length.toLocaleString()}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {users.filter((u) => !u.isBlocked).length} active ·{' '}
                  {users.filter((u) => u.isBlocked).length} blocked
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                  <span className="text-xs font-medium">Claimed NR Virtual IDs</span>
                  <Hash className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <p className="mt-3 font-display text-3xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                  {loading ? '—' : claimedNumbersCount.toLocaleString()}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  App-only 10-digit IDs
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6">
                <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400">
                  <span className="text-xs font-medium">Active Chat Threads</span>
                  <Lock className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <p className="mt-3 font-display text-3xl font-bold tracking-tight tabular-nums text-slate-900 dark:text-white">
                  {loading ? '—' : chatThreadsCount.toLocaleString()}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {openReportsCount} open report{openReportsCount === 1 ? '' : 's'} pending
                </p>
              </div>
            </div>

            {/* Section Tabs: Users | Reports */}
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('users')}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                  activeTab === 'users'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                <span>Users · {users.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('reports')}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                  activeTab === 'reports'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                <span>Reports · {openReportsCount}</span>
              </button>
            </div>

            {activeTab === 'users' ? (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                    <input
                      type="search"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search name, email, or 10-Digit NR Virtual ID"
                      className="w-full rounded-xl bg-slate-100 dark:bg-slate-800/80 pl-10 pr-4 py-2 text-sm text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                    />
                  </div>

                  <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 p-1 self-start md:self-auto">
                    {(['all', 'active', 'blocked'] as StatusFilter[]).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setStatusFilter(f)}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                          statusFilter === f
                            ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-600 dark:text-slate-400">
                        <th className="px-5 py-3">User</th>
                        <th className="px-5 py-3">Email</th>
                        <th className="px-5 py-3">10-Digit NR Virtual ID</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Joined</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-sm">
                      {loading ? (
                        Array.from({ length: 4 }).map((_, i) => (
                          <tr key={i}>
                            <td colSpan={6} className="px-5 py-4">
                              <div className="h-5 w-full rounded bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
                            </td>
                          </tr>
                        ))
                      ) : filteredUsers.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400"
                          >
                            No users match your current search or filter.
                          </td>
                        </tr>
                      ) : (
                        filteredUsers.map((user) => {
                          const isSelf =
                            user.uid === currentUser.uid || isAdminEmail(user.email);
                          const isBusy = busyId === user.uid;
                          return (
                            <tr
                              key={user.uid}
                              className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                            >
                              <td className="px-5 py-3.5 whitespace-nowrap">
                                <div className="flex items-center gap-3">
                                  <div
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold ${getAvatarTone(
                                      user.uid
                                    )}`}
                                  >
                                    {getInitials(user.displayName)}
                                  </div>
                                  <span className="font-medium text-slate-900 dark:text-white">
                                    {user.displayName}
                                  </span>
                                </div>
                              </td>
                              <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                {user.email}
                              </td>
                              <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                {user.nrNumber ? formatNrNumber(user.nrNumber) : 'Unclaimed'}
                              </td>
                              <td className="px-5 py-3.5 whitespace-nowrap">
                                {user.isBlocked ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-600 dark:text-rose-400">
                                    <Ban className="h-3.5 w-3.5" />
                                    Blocked
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Active
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                {formatJoinDate(user.createdAt)}
                              </td>
                              <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  {user.nrNumber && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        setConfirmAction({ type: 'release', user })
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
                                    >
                                      <Unlink className="h-3 w-3" />
                                      <span>Release</span>
                                    </button>
                                  )}
                                  {!isSelf ? (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        setConfirmAction({
                                          type: user.isBlocked ? 'unblock' : 'block',
                                          user,
                                        })
                                      }
                                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                                        user.isBlocked
                                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                          : 'bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-950'
                                      }`}
                                    >
                                      <ShieldCheck className="h-3 w-3" />
                                      <span>{user.isBlocked ? 'Unblock' : 'Block'}</span>
                                    </button>
                                  ) : (
                                    <span className="text-xs text-slate-400 px-2">Admin</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : (
              <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Abuse Reports
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Metadata only — private encrypted messages are never included in reports.
                    </p>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 p-1 self-start sm:self-auto">
                    {(['all', 'open', 'resolved'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setReportFilter(f)}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                          reportFilter === f
                            ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-600 dark:text-slate-400">
                        <th className="px-5 py-3">Reported User</th>
                        <th className="px-5 py-3">Reporter Virtual ID</th>
                        <th className="px-5 py-3">Reason & Note</th>
                        <th className="px-5 py-3">Status</th>
                        <th className="px-5 py-3">Date</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-sm">
                      {filteredReports.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400"
                          >
                            No reports in this view.
                          </td>
                        </tr>
                      ) : (
                        filteredReports.map((report) => {
                          const targetUser = users.find((u) => u.uid === report.reportedUid);
                          const alreadyBlocked = Boolean(targetUser?.isBlocked);
                          const isBusy = busyId === report.id || busyId === report.reportedUid;
                          return (
                            <tr
                              key={report.id}
                              className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                            >
                              <td className="px-5 py-3.5 whitespace-nowrap">
                                <p className="font-medium text-slate-900 dark:text-white text-sm">
                                  {report.reportedName || targetUser?.displayName || 'NR User'}
                                </p>
                                <p className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                  {formatNrNumber(report.reportedNrNumber)}
                                </p>
                              </td>
                              <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                {formatNrNumber(report.reporterNrNumber)}
                              </td>
                              <td className="px-5 py-3.5 max-w-xs">
                                <p className="text-xs font-semibold text-slate-900 dark:text-white">
                                  {report.reason}
                                </p>
                                {report.note && (
                                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 break-words">
                                    {report.note}
                                  </p>
                                )}
                              </td>
                              <td className="px-5 py-3.5 whitespace-nowrap">
                                {report.status === 'resolved' ? (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Resolved
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                                    <Flag className="h-3.5 w-3.5" />
                                    Open
                                  </span>
                                )}
                              </td>
                              <td className="px-5 py-3.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                                {formatJoinDate(report.createdAt)}
                              </td>
                              <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleResolveReport(
                                        report,
                                        report.status === 'resolved' ? 'open' : 'resolved'
                                      )
                                    }
                                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                                  >
                                    {report.status === 'resolved' ? 'Reopen' : 'Mark Resolved'}
                                  </button>
                                  {targetUser && !isAdminEmail(targetUser.email) && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() =>
                                        setConfirmAction({
                                          type: alreadyBlocked ? 'unblock' : 'block',
                                          user: targetUser,
                                        })
                                      }
                                      className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                                        alreadyBlocked
                                          ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                          : 'bg-rose-600 text-white hover:bg-rose-700'
                                      }`}
                                    >
                                      {alreadyBlocked ? 'Unblock' : 'Block User'}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </>
        )}
      </main>

      {/* Confirmation Modal */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xl">
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              {confirmAction.type === 'release'
                ? 'Release NR Virtual ID?'
                : confirmAction.type === 'block'
                ? 'Block this user?'
                : 'Unblock this user?'}
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {confirmAction.type === 'release'
                ? `This will unassign Virtual ID ${formatNrNumber(
                    confirmAction.user.nrNumber
                  )} from ${confirmAction.user.displayName} so they must claim a new one.`
                : confirmAction.type === 'block'
                ? `${confirmAction.user.displayName} (${confirmAction.user.email}) will be signed out and blocked from sending messages until unblocked.`
                : `${confirmAction.user.displayName} will be able to sign in and send messages again.`}
            </p>
            <div className="mt-6 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={requestConfirmBack}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmAction.type === 'release') {
                    handleReleaseNumber(confirmAction.user);
                  } else {
                    handleToggleBlock(confirmAction.user, confirmAction.type === 'block');
                  }
                }}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors ${
                  confirmAction.type === 'unblock'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {confirmAction.type === 'release'
                  ? 'Release ID'
                  : confirmAction.type === 'block'
                  ? 'Block User'
                  : 'Unblock User'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
