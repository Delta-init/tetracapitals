import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import { ArrowDown, ArrowUp, ArrowUpDown, Bookmark, CalendarDays, Check, ChevronDown, Filter, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Calendar } from '@/components/ui/calendar';
import { cn } from '@/lib/utils';

/* ────────────────────────────────────────────────────────────────────────────
   The Students page's filters (the user, 2026-12-07: "current filter is too complicated … excel like filter … date
   filter … don't touch filter … better way managing").

   One bar — search, the date filter, a Filters button, saved views — with quick views under it and every filter that
   is on as a chip to take off. The filters themselves live in a side panel, grouped, and the main ones on the table's
   column headers too, as a spreadsheet's are: tick any number of values, with how many students each has.

   A filter is a `def`: { key, label, group, value, set, options: [{ value, label }], multi }. A multi filter keeps its
   values in the address as one comma-separated value ("Alice,Anuja"); "all" (or nothing) is no filter.
──────────────────────────────────────────────────────────────────────────── */

export const listOf = (value) => (!value || value === 'all' ? [] : String(value).split(',').filter(Boolean));
export const valueOf = (list) => (list.length ? list.join(',') : 'all');
const labelOf = (def, v) => def.options?.find((o) => o.value === v)?.label ?? v;
export const isOn = (def) => (def.multi ? listOf(def.value).length > 0 : def.value && def.value !== 'all');

/** A list of values to tick, with a search box once it is long, and each value's count when known. */
export function MultiPick({ options, selected, onChange, counts, max = 'max-h-64' }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? options.filter((o) => String(o.label).toLowerCase().includes(needle)) : options;
  }, [options, q]);
  const toggle = (v) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  return (
    <div className="space-y-2">
      {options.length > 7 && (
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find" className="h-8 pl-7 text-sm" />
        </div>
      )}
      <div className={cn('space-y-0.5 overflow-y-auto pr-1', max)}>
        {shown.map((o) => {
          const on = selected.includes(o.value);
          const n = counts?.get?.(o.value);
          return (
            <button key={o.value} type="button" onClick={() => toggle(o.value)}
              className={cn('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50', on && 'bg-blue-50 text-blue-800')}>
              <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300')}>
                {on && <Check className="h-3 w-3" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {n !== undefined && <span className="text-xs tabular-nums text-slate-400">{n.toLocaleString()}</span>}
            </button>
          );
        })}
        {shown.length === 0 && <p className="px-2 py-3 text-center text-xs text-slate-400">Nothing matches</p>}
      </div>
      <div className="flex justify-between border-t pt-2 text-xs">
        <button type="button" className="text-blue-700 hover:underline" onClick={() => onChange([...new Set([...selected, ...shown.map((o) => o.value)])])}>Select all</button>
        <button type="button" className="text-slate-500 hover:underline" onClick={() => onChange([])}>Clear</button>
      </div>
    </div>
  );
}

/** One choice of several, as buttons. */
function SinglePick({ def }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {[{ value: 'all', label: def.anyLabel || 'Any' }, ...def.options].map((o) => {
        const on = (def.value || 'all') === o.value;
        return (
          <button key={o.value} type="button" onClick={() => def.set(o.value)}
            className={cn('rounded-md border px-2.5 py-1 text-sm', on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 text-slate-700 hover:bg-slate-50')}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A column header with a spreadsheet-style filter on it. */
export function ColumnHead({ label, def, facet }) {
  if (!def) return label;
  const on = isOn(def);
  const counts = facet ? new Map(facet.map((f) => [f.key, f.count])) : null;
  // Values the server counted that the page has no label for (a CS no longer listed, say) still show.
  const options = facet && def.multi
    ? [...def.options, ...facet.filter((f) => !def.options.some((o) => o.value === f.key)).map((f) => ({ value: f.key, label: f.name || f.key }))]
    : def.options;
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`Filter ${label}`} onClick={(e) => e.stopPropagation()}
            className={cn('rounded p-0.5 hover:bg-slate-200', on ? 'text-blue-600' : 'text-slate-400')}>
            <Filter className="h-3.5 w-3.5" fill={on ? 'currentColor' : 'none'} />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-3" onClick={(e) => e.stopPropagation()}>
          <p className="mb-2 text-sm font-medium text-slate-800">{def.label}</p>
          {def.multi
            ? <MultiPick options={options} selected={listOf(def.value)} onChange={(l) => def.set(valueOf(l))} counts={counts} />
            : <SinglePick def={def} />}
        </PopoverContent>
      </Popover>
    </span>
  );
}

/** The side panel: every filter, grouped. */
export function FiltersPanel({ open, onOpenChange, defs, facets, onClearAll }) {
  const groups = useMemo(() => {
    const m = new Map();
    for (const d of defs) { if (!m.has(d.group)) m.set(d.group, []); m.get(d.group).push(d); }
    return [...m.entries()];
  }, [defs]);
  const on = defs.filter(isOn).length;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Filters</SheetTitle>
          <SheetDescription>{on ? `${on} on. ` : ''}The list changes as you pick.</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-6">
          {groups.map(([group, list]) => (
            <section key={group} className="space-y-4">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{group}</h4>
              {list.map((d) => (
                <div key={d.key} className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-slate-800">{d.label}</span>
                    {isOn(d) && <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => d.set('all')}>Clear</button>}
                  </div>
                  {d.multi
                    ? <div className="rounded-lg border p-2"><MultiPick options={d.options} selected={listOf(d.value)} onChange={(l) => d.set(valueOf(l))}
                        counts={facets?.[d.facet] ? new Map(facets[d.facet].map((f) => [f.key, f.count])) : null} max="max-h-48" /></div>
                    : <SinglePick def={d} />}
                  {d.extra}
                </div>
              ))}
            </section>
          ))}
        </div>
        <div className="sticky bottom-0 mt-6 flex justify-between border-t bg-white py-3">
          <Button variant="outline" onClick={onClearAll} disabled={!on}>Clear all</Button>
          <Button onClick={() => onOpenChange(false)}>Show students</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Every filter that is on, each to take off; and Clear all. */
export function ActiveChips({ defs, extra = [], onClearAll, total }) {
  const chips = [
    ...defs.filter(isOn).map((d) => ({
      key: d.key,
      text: `${d.label}: ${d.multi ? listOf(d.value).map((v) => labelOf(d, v)).join(', ') : labelOf(d, d.value)}`,
      clear: () => d.set('all'),
    })),
    ...extra,
  ];
  if (!chips.length) return total !== undefined ? <p className="text-sm text-slate-500">{total.toLocaleString()} students</p> : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <span key={c.key} className="inline-flex max-w-full items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700">
          <span className="truncate" title={c.text}>{c.text}</span>
          <button type="button" aria-label={`Remove ${c.text}`} onClick={c.clear} className="rounded hover:bg-slate-200"><X className="h-3 w-3" /></button>
        </span>
      ))}
      <button type="button" onClick={onClearAll} className="px-1 text-xs text-blue-700 hover:underline">Clear all</button>
      {total !== undefined && <span className="ml-auto text-sm text-slate-500">{total.toLocaleString()} students</span>}
    </div>
  );
}

/** One-click lists — each a set of filters; on when all of them are. */
export function QuickViews({ views }) {
  if (!views.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-slate-500">Quick:</span>
      {views.map((v) => (
        <button key={v.key} type="button" onClick={v.onClick}
          className={cn('rounded-md border px-2.5 py-1 text-xs', v.active ? 'border-blue-600 bg-blue-50 font-medium text-blue-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50')}>
          {v.label}{v.count !== undefined && v.count !== null && <span className="ml-1 tabular-nums text-slate-500">· {Number(v.count).toLocaleString()}</span>}
        </button>
      ))}
    </div>
  );
}

const DATE_FIELDS = [['added', 'Added'], ['assigned', 'Given to the CS'], ['onboarded', 'Onboarded'], ['called', 'Last call'], ['whatsapp', 'Last WhatsApp']];
export const DATE_PRESETS = [['all', 'Any time'], ['today', 'Today'], ['weekly', 'Last 7 days'], ['monthly', 'Last 30 days'], ['this_month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom…']];

/** The date filter: which date, then when. */
export function DateFilter({ field, onField, range, onRange, from, to, onFrom, onTo }) {
  const fieldLabel = DATE_FIELDS.find(([k]) => k === field)?.[1] ?? 'Added';
  const rangeLabel = range === 'custom' && from && to ? `${format(from, 'd MMM')} – ${format(to, 'd MMM yyyy')}` : DATE_PRESETS.find(([k]) => k === range)?.[1] ?? 'Any time';
  const active = range && range !== 'all';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn('justify-between gap-2 md:w-auto', active && 'border-blue-600 text-blue-700')}>
          <CalendarDays className="h-4 w-4" />
          <span className="truncate">{active ? `${fieldLabel} · ${rangeLabel}` : 'Date'}</span>
          <ChevronDown className="h-4 w-4 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[95vw] p-3">
        <p className="mb-1.5 text-xs font-medium text-slate-500">Which date</p>
        <div className="mb-3 flex flex-wrap gap-1.5">
          {DATE_FIELDS.map(([k, l]) => (
            <button key={k} type="button" onClick={() => onField(k)}
              className={cn('rounded-md border px-2.5 py-1 text-sm', field === k ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 hover:bg-slate-50')}>{l}</button>
          ))}
        </div>
        <p className="mb-1.5 text-xs font-medium text-slate-500">When</p>
        <div className="flex flex-wrap gap-1.5">
          {DATE_PRESETS.map(([k, l]) => (
            <button key={k} type="button" onClick={() => onRange(k)}
              className={cn('rounded-md border px-2.5 py-1 text-sm', (range || 'all') === k ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-200 hover:bg-slate-50')}>{l}</button>
          ))}
        </div>
        {range === 'custom' && (
          <div className="mt-3 flex flex-col gap-3 sm:flex-row">
            <div><p className="mb-1 text-xs text-slate-500">From</p><Calendar mode="single" selected={from} onSelect={onFrom} /></div>
            <div><p className="mb-1 text-xs text-slate-500">To</p><Calendar mode="single" selected={to} onSelect={onTo} /></div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The date range a preset means, from now — Dubai's calendar is the browser's here, as the rest of the page. */
export function presetRange(range, from, to) {
  const now = new Date();
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  if (range === 'today') return { from: startOfDay(now), to: now };
  if (range === 'weekly') { const f = new Date(now); f.setDate(f.getDate() - 7); return { from: f, to: now }; }
  if (range === 'monthly') { const f = new Date(now); f.setMonth(f.getMonth() - 1); return { from: f, to: now }; }
  if (range === 'this_month') return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: now };
  if (range === 'last_month') return { from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999) };
  if (range === 'custom' && from && to) { const t = new Date(to); t.setHours(23, 59, 59, 999); return { from: startOfDay(from), to: t }; }
  return null;
}

/* Saved views — this person's own, in this browser: a name and the address's filters. */
const VIEWS_KEY = 'students.savedViews.v1';
const readViews = () => { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || '[]'); } catch { return []; } };
const writeViews = (v) => { try { localStorage.setItem(VIEWS_KEY, JSON.stringify(v)); } catch { /* private window */ } };

export function SavedViews() {
  const navigate = useNavigate();
  const [views, setViews] = useState(readViews);
  const [name, setName] = useState('');
  const current = () => { const p = new URLSearchParams(window.location.search); p.delete('page'); return p.toString(); };
  const save = () => {
    const n = name.trim();
    if (!n) return;
    const next = [...views.filter((v) => v.name !== n), { name: n, qs: current() }];
    setViews(next); writeViews(next); setName('');
  };
  const remove = (n) => { const next = views.filter((v) => v.name !== n); setViews(next); writeViews(next); };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className="gap-2"><Bookmark className="h-4 w-4" />Saved views</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        {views.length === 0
          ? <p className="mb-3 text-sm text-slate-500">Save the filters you use often, and open them in one click.</p>
          : (
            <div className="mb-3 max-h-60 space-y-0.5 overflow-y-auto">
              {views.map((v) => (
                <div key={v.name} className="flex items-center gap-1">
                  <button type="button" className="min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50"
                    onClick={() => navigate({ search: v.qs ? `?${v.qs}` : '' }, { replace: true })}>{v.name}</button>
                  <button type="button" aria-label={`Delete ${v.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600" onClick={() => remove(v.name)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        <div className="flex gap-2 border-t pt-3">
          <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} placeholder="Name this view" className="h-8 text-sm" />
          <Button size="sm" onClick={save} disabled={!name.trim()}>Save</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The Filters button, with how many are on. */
export function FiltersButton({ count, onClick }) {
  return (
    <Button variant="outline" onClick={onClick} className={cn('gap-2', count > 0 && 'border-blue-600 text-blue-700')}>
      <SlidersHorizontal className="h-4 w-4" />Filters{count > 0 && <span className="rounded bg-blue-600 px-1.5 text-xs text-white">{count}</span>}
    </Button>
  );
}

/**
 * On a student row (2026-12-07: "nothing done means calls not happened yet, or classes not attended, or any meeting
 * not done"): what has not happened since their CS got them — an answered call (`last_call_at`), a WhatsApp sent
 * (`last_whatsapp_at`), a class attended (`lms_classes.last_attended_at`), a meeting done (`meeting_stage_at`) — and for
 * how long. Red when none of the four,
 * amber when some. Right once scripts/last-call-backfill.ts has run.
 */
export const missingOf = (s) => {
  if (!s?.assigned_at) return [];
  const before = (at) => !at || String(at) < String(s.assigned_at);
  return [['call', 'No call', s.last_call_at], ['whatsapp', 'No WhatsApp', s.last_whatsapp_at], ['class', 'No class', s.lms_classes?.last_attended_at], ['meeting', 'No meeting', s.meeting_stage_at]]
    .filter(([, , at]) => before(at)).map(([k, l]) => ({ key: k, label: l }));
};
export function TouchTag({ student, className = '' }) {
  const missing = missingOf(student);
  if (!missing.length) return null;
  const days = Math.max(0, Math.floor((Date.now() - Date.parse(student.assigned_at)) / 86_400_000));
  const all = missing.length === 4;
  return (
    <span title={`Since given to their CS ${days} day${days === 1 ? '' : 's'} ago`}
      className={cn('inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium',
        all ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-amber-200 bg-amber-50 text-amber-800', className)}>
      {all ? 'Nothing done' : missing.map((m) => m.label).join(' · ')} · {days} d
    </span>
  );
}

/* The list's order (2026-12-07: "sorting — every date, and nothing done"), kept in the address as ?sort=. */
export const SORTS = [
  ['added_desc', 'Newest added'], ['added_asc', 'Oldest added'],
  ['assigned_desc', 'Newest given to CS'], ['assigned_asc', 'Oldest given to CS'],
  ['onboarded_desc', 'Newest onboarded'], ['onboarded_asc', 'Oldest onboarded'],
  ['call_desc', 'Last call — most recent'], ['call_asc', 'Last call — longest ago (never first)'],
  ['whatsapp_desc', 'Last WhatsApp — most recent'], ['whatsapp_asc', 'Last WhatsApp — longest ago (never first)'],
  ['class_desc', 'Last class — most recent'], ['class_asc', 'Last class — longest ago (never first)'],
  ['meeting_desc', 'Last meeting — most recent'], ['meeting_asc', 'Last meeting — longest ago (never first)'],
  ['nothing_done', 'Nothing done — waiting longest first'],
  ['name_asc', 'Name A–Z'], ['name_desc', 'Name Z–A'], ['code_asc', 'Student code ↑'], ['code_desc', 'Student code ↓'],
];

export function SortMenu({ value, onChange }) {
  const label = SORTS.find(([k]) => k === value)?.[1] ?? 'Newest added';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn('gap-2', value && value !== 'added_desc' && 'border-blue-600 text-blue-700')}>
          <ArrowUpDown className="h-4 w-4" /><span className="truncate">Sort: {label}</span><ChevronDown className="h-4 w-4 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-1">
        {SORTS.map(([k, l]) => (
          <button key={k} type="button" onClick={() => onChange(k)}
            className={cn('flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-slate-50', (value || 'added_desc') === k && 'bg-blue-50 font-medium text-blue-800')}>
            {l}{(value || 'added_desc') === k && <Check className="h-3.5 w-3.5" />}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** A header that sorts the list by `field` (added, name, code): click for one way, again for the other. */
export function SortHead({ label, field, value, onChange, firstDir = 'asc' }) {
  const asc = value === `${field}_asc`, desc = value === `${field}_desc`;
  const next = asc ? `${field}_desc` : desc ? `${field}_asc` : `${field}_${firstDir}`;
  const Icon = asc ? ArrowUp : desc ? ArrowDown : ArrowUpDown;
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onChange(next); }} className={cn('inline-flex items-center gap-1 hover:text-slate-900', (asc || desc) && 'text-blue-700')}>
      {label}<Icon className={cn('h-3.5 w-3.5', !(asc || desc) && 'text-slate-400')} />
    </button>
  );
}
